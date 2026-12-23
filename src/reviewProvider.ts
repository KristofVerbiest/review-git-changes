import path from 'node:path';
import * as vscode from 'vscode';
import { GitComparisonEngine } from './comparison';
import {
  DiffContentSession,
  DiffContentStore,
  isDiffContentSupported,
  UnsupportedDiffContentError,
} from './diffContent';
import { getLineChangeCounts } from './lineChanges';
import { ReviewCommentController } from './reviewComments';
import type { StoredReviewCommentThread } from './reviewCommentState';
import {
  selectGitRepository as selectRepository,
  type SelectedRepository,
} from './vscodeRepository';
import {
  ReviewSession,
  type Review,
  type ReviewMode,
  type ReviewSelection,
  type ReviewSessionState,
} from './reviewSession';
import { getWebviewHtml } from './webview';
import {
  allChangesNodeId,
  getDirectoryCheckState,
  getReviewFileKey,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

export const viewId = 'reviewGitChanges.changes';
export const diffScheme = 'review-git-changes-diff';
const refreshDebounceMilliseconds = 300;

function createDiffUri(
  sequence: number,
  side: 'before' | 'after',
  filePath: string,
): vscode.Uri {
  return vscode.Uri.from({
    scheme: diffScheme,
    path: `/${sequence}/${side}/${filePath}`,
  });
}

interface ViewControls extends ReviewSelection {
  readonly type: 'controls';
}

interface ViewNodes {
  readonly type: 'nodes';
  readonly nodes: readonly SerializedTreeNode[];
}

interface ViewStatus {
  readonly type: 'status';
  readonly message: string;
}

type WebviewMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'mode'; readonly mode: ReviewMode }
  | {
    readonly type: 'selection';
    readonly targetBranch?: string;
    readonly baseBranch?: string;
    readonly commit?: string;
  }
  | { readonly type: 'open'; readonly id: string }
  | { readonly type: 'openFile'; readonly id: string }
  | { readonly type: 'openDirectory'; readonly path: string }
  | { readonly type: 'check'; readonly id: string; readonly checked: boolean };

type SerializedTreeNode =
  | {
    readonly kind: 'directory';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly checked: boolean;
    readonly children: readonly SerializedTreeNode[];
  }
  | {
    readonly kind: 'file';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly checked: boolean;
    readonly status: string;
    readonly layer?: string;
    readonly addedLines?: number;
    readonly removedLines?: number;
    readonly unsupported: boolean;
    readonly unresolvedComments: number;
    readonly resolvedComments: number;
  };

export const diffContentStore = new DiffContentStore();
let diffSequence = 0;

export class ChangeReviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly comments: ReviewCommentController,
  ) {}

  private view: vscode.WebviewView | undefined;
  private session: ReviewSession | undefined;
  private rootPath = '';
  private opening: Promise<void> | undefined;
  /** Shown while there is no session. */
  private openingMessage = '';
  private messageSubscription: vscode.Disposable | undefined;
  private repositorySubscription: vscode.Disposable | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last message of each type, to avoid redrawing the view without a change. */
  private readonly postedMessages = new Map<string, string>();

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.postedMessages.clear();
    // A newly created view selects the repository again.
    this.closeSession();
    view.webview.options = { enableScripts: true };
    this.messageSubscription?.dispose();
    this.messageSubscription = view.webview.onDidReceiveMessage((message: WebviewMessage) => {
      void this.handleMessage(message).catch((error: unknown) => this.reportError(error));
    });
    view.webview.html = getWebviewHtml(view.webview, this.context.extensionUri);
    view.onDidDispose(() => {
      if (this.view !== view) {
        return;
      }
      this.view = undefined;
      this.messageSubscription?.dispose();
      this.messageSubscription = undefined;
    });
  }

  dispose(): void {
    this.messageSubscription?.dispose();
    this.closeSession();
  }

  private closeSession(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.repositorySubscription?.dispose();
    this.repositorySubscription = undefined;
    this.session?.dispose();
    this.session = undefined;
  }

  private async handleMessage(message: WebviewMessage): Promise<void> {
    if (message.type === 'ready') {
      // The webview starts empty whenever it becomes visible again.
      this.postedMessages.clear();
      this.postState();
      await this.openSession();
      return;
    }

    const session = this.session;
    if (!session) {
      if (message.type === 'mode' || message.type === 'selection') {
        return;
      }
      throw new Error('The review is not ready yet.');
    }
    switch (message.type) {
      case 'mode':
        await session.select({ mode: message.mode });
        return;
      case 'selection': {
        const { selection } = session.state;
        await session.select({
          targetBranch: message.targetBranch || selection.targetBranch,
          baseBranch: message.baseBranch || selection.baseBranch,
          selectedCommit: message.commit || selection.selectedCommit,
        });
        return;
      }
      case 'open':
        await this.openDiff(this.getFile(session, message.id));
        return;
      case 'openFile': {
        const node = this.getFile(session, message.id);
        if (node.change.status !== 'deleted') {
          await vscode.commands.executeCommand(
            'vscode.open',
            vscode.Uri.file(path.join(this.rootPath, node.path)),
          );
        }
        return;
      }
      case 'openDirectory':
        await this.openDirectoryDiff(session.getFiles(message.path), message.path);
        return;
      case 'check':
        await session.setReviewed(message.id, message.checked);
    }
  }

  private getFile(session: ReviewSession, id: string): FileNode {
    const node = session.getFile(id);
    if (!node) {
      throw new Error('That changed file is no longer in the active review.');
    }
    return node;
  }

  /** Finds the repository and starts its first review. Does nothing if that is done. */
  private async openSession(): Promise<void> {
    if (this.session) {
      return;
    }
    this.opening ??= this.openRepository().finally(() => {
      this.opening = undefined;
    });
    await this.opening;
  }

  private async openRepository(): Promise<void> {
    if (!vscode.workspace.workspaceFolders?.length) {
      this.setOpeningMessage('');
      return;
    }

    this.setOpeningMessage('Loading repository');
    let selected: SelectedRepository | undefined;
    try {
      selected = await selectRepository();
    } catch (error) {
      this.setOpeningMessage(error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (!selected) {
      this.setOpeningMessage(
        'Could not find a Git repository for this workspace. If it is visible in Source Control, reopen Review Git Changes after Git finishes detecting repositories.',
      );
      return;
    }

    const session = new ReviewSession(
      selected.rootPath,
      new GitComparisonEngine(selected.rootPath),
      {
        load: (storageKey) => this.context.globalState.get<string[]>(storageKey, []),
        save: async (storageKey, reviewedFileKeys) => {
          await this.context.globalState.update(storageKey, reviewedFileKeys);
        },
      },
      () => this.postState(),
    );
    this.rootPath = selected.rootPath;
    this.session = session;
    this.watchRepository(selected, session);
    void session.select({}).catch((error: unknown) => this.reportError(error));
  }

  private setOpeningMessage(message: string): void {
    this.openingMessage = message;
    this.postState();
  }

  private serializeReview(review: Review): SerializedTreeNode[] {
    const children = this.serializeNodes(review.tree, review);
    if (children.length === 0) {
      return [];
    }
    return [{
      kind: 'directory',
      id: allChangesNodeId,
      label: 'All changes',
      path: '',
      ...getDirectoryCheckState(children),
      children,
    }];
  }

  private serializeNodes(
    nodes: readonly ReviewTreeNode[],
    review: Review,
  ): SerializedTreeNode[] {
    return nodes.map((node): SerializedTreeNode => {
      if (node.kind === 'directory') {
        const children = this.serializeNodes(node.children, review);
        return {
          kind: 'directory',
          id: node.id,
          label: node.label,
          path: node.path,
          ...getDirectoryCheckState(children),
          children,
        };
      }

      const lineChanges = getLineChangeCounts(
        node.change.previousContent,
        node.change.currentContent,
      );
      const unsupported = !isDiffContentSupported(node.change.previousContent)
        || !isDiffContentSupported(node.change.currentContent);
      const commentCounts = this.comments.getCommentCounts(
        review.storageKey,
        node.path,
        node.change.layer,
      );
      return {
        kind: 'file',
        id: node.id,
        label: node.label,
        path: node.path,
        checked: review.reviewedFileKeys.has(getReviewFileKey(node)),
        status: node.change.status,
        layer: node.change.layer,
        addedLines: lineChanges?.added,
        removedLines: lineChanges?.removed,
        unsupported,
        unresolvedComments: commentCounts.unresolved,
        resolvedComments: commentCounts.resolved,
      };
    });
  }

  private watchRepository({ repository }: SelectedRepository, session: ReviewSession): void {
    this.repositorySubscription?.dispose();
    this.repositorySubscription = repository.state.onDidChange(() => {
      if (this.refreshTimer) {
        clearTimeout(this.refreshTimer);
      }
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = undefined;
        void session.refresh();
      }, refreshDebounceMilliseconds);
    });
  }

  private async openDiff(node: FileNode): Promise<void> {
    const review = this.session?.state.review;
    if (!review) {
      throw new Error('Select a review to open a change diff.');
    }
    const reviewStorageKey = review.storageKey;
    if (
      !isDiffContentSupported(node.change.previousContent)
      || !isDiffContentSupported(node.change.currentContent)
    ) {
      return;
    }

    const sequence = ++diffSequence;
    const before = createDiffUri(sequence, 'before', node.path);
    const after = createDiffUri(sequence, 'after', node.path);
    const session = new DiffContentSession(diffContentStore);
    try {
      session.register(before.toString(), node.path, node.change.previousContent);
      session.register(after.toString(), node.path, node.change.currentContent);
      this.comments.attach(before, {
        reviewStorageKey,
        path: node.path,
        layer: node.change.layer,
        side: 'before',
      });
      this.comments.attach(after, {
        reviewStorageKey,
        path: node.path,
        layer: node.change.layer,
        side: 'after',
      });
      const layer = node.change.layer ? ` (${node.change.layer})` : '';
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        `${node.path}${layer} ${review.title}`,
        { preview: false },
      );
      if (this.comments.getThreads(reviewStorageKey, true).some((thread) =>
        thread.path === node.path && thread.layer === node.change.layer,
      )) {
        await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
      }
    } catch (error) {
      this.comments.disposeDocument(before);
      this.comments.disposeDocument(after);
      session.releaseAll();
      throw error;
    }
  }

  private async openDirectoryDiff(nodes: readonly FileNode[], directoryPath: string): Promise<void> {
    const review = this.session?.state.review;
    if (!review) {
      throw new Error('Select a review before opening directory changes.');
    }
    const reviewStorageKey = review.storageKey;
    const directoryLabel = directoryPath || 'All changes';
    if (nodes.length === 0) {
      throw new Error(`No changed files in "${directoryLabel}".`);
    }

    const entries: [vscode.Uri, vscode.Uri | undefined, vscode.Uri | undefined][] = [];
    const session = new DiffContentSession(diffContentStore);
    const commentUris: vscode.Uri[] = [];
    for (const node of nodes) {
      if (
        !isDiffContentSupported(node.change.previousContent)
        || !isDiffContentSupported(node.change.currentContent)
      ) {
        continue;
      }

      const sequence = ++diffSequence;
      const before = createDiffUri(sequence, 'before', node.path);
      const after = createDiffUri(sequence, 'after', node.path);
      try {
        session.register(before.toString(), node.path, node.change.previousContent);
        session.register(after.toString(), node.path, node.change.currentContent);
        this.comments.attach(before, {
          reviewStorageKey,
          path: node.path,
          layer: node.change.layer,
          side: 'before',
        });
        this.comments.attach(after, {
          reviewStorageKey,
          path: node.path,
          layer: node.change.layer,
          side: 'after',
        });
        commentUris.push(before, after);
        entries.push([after, before, after]);
      } catch (error) {
        if (error instanceof UnsupportedDiffContentError) {
          continue;
        }
        commentUris.forEach((uri) => this.comments.disposeDocument(uri));
        session.releaseAll();
        throw error;
      }
    }

    if (entries.length === 0) {
      return;
    }

    try {
      await vscode.commands.executeCommand(
        'vscode.changes',
        `${directoryLabel} ${review.title}`,
        entries,
      );
      if (nodes.some((node) => this.comments.getThreads(reviewStorageKey, true).some((thread) =>
        thread.path === node.path && thread.layer === node.change.layer,
      ))) {
        await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
      }
    } catch (error) {
      commentUris.forEach((uri) => this.comments.disposeDocument(uri));
      session.releaseAll();
      throw error;
    }
  }

  refreshComments(): void {
    this.postState();
  }

  async getReviewComments(
    includeResolved = false,
  ): Promise<{ readonly comparison: string; readonly threads: readonly StoredReviewCommentThread[] }> {
    const review = await this.getLoadedReview();
    return {
      comparison: review.title,
      threads: this.comments.getThreads(review.storageKey, includeResolved),
    };
  }

  async replyToReviewComment(threadId: string, reply: string): Promise<void> {
    const review = await this.getLoadedReview();
    await this.comments.addAgentReply(review.storageKey, threadId, reply);
  }

  private async getLoadedReview(): Promise<Review> {
    await this.openSession();
    await this.session?.settled();
    const review = this.session?.state.review;
    if (!review) {
      const reason = this.session?.state.message || this.openingMessage;
      throw new Error(
        `No comparison is loaded in Review Git Changes.${reason ? ` ${reason}` : ''}`,
      );
    }
    return review;
  }

  private postState(): void {
    const state: ReviewSessionState | undefined = this.session?.state;
    if (state) {
      this.post({ type: 'controls', ...state.selection });
    }
    this.post({ type: 'nodes', nodes: state?.review ? this.serializeReview(state.review) : [] });
    this.post({ type: 'status', message: state ? state.message : this.openingMessage });
  }

  private post(message: ViewControls | ViewNodes | ViewStatus): void {
    const serialized = JSON.stringify(message);
    if (!this.view || this.postedMessages.get(message.type) === serialized) {
      return;
    }
    this.postedMessages.set(message.type, serialized);
    void this.view.webview.postMessage(message);
  }

  private reportError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UnsupportedDiffContentError) {
      void vscode.window.showWarningMessage(message);
    } else {
      void vscode.window.showErrorMessage(`Review Git Changes: ${message}`);
    }
  }
}
