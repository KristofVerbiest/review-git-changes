import path from 'node:path';
import * as vscode from 'vscode';
import type { BranchBase } from './branchBase';
import { placeThreads, type PlacedThread } from './commentPlacement';
import { GitComparisonEngine, type FileChange } from './comparison';
import {
  decodeText,
  DiffContentSession,
  DiffContentStore,
  isDiffContentSupported,
  UnsupportedDiffContentError,
} from './diffContent';
import { getLineChangeCounts } from './lineChanges';
import { ReviewCommentController } from './reviewComments';
import type { ReviewCommentReport } from './reviewCommentTools';
import type { ReviewStorage } from './reviewStorage';
import {
  fetchRemoteBranch,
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
  getFileNodes,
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
  readonly warning?: ReviewSessionState['warning'];
}

type WebviewMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'mode'; readonly mode: ReviewMode }
  | {
    readonly type: 'selection';
    readonly targetBranch?: string;
    readonly commit?: string;
  }
  | { readonly type: 'changeBase' }
  | { readonly type: 'open'; readonly id: string }
  | { readonly type: 'openFile'; readonly id: string }
  | { readonly type: 'openDirectory'; readonly path: string }
  | { readonly type: 'check'; readonly id: string; readonly checked: boolean };

type SerializedTreeNode =
  | SerializedChangeNode
  | {
    /** Groups files that are not changed, but still have open comments. */
    readonly kind: 'comments';
    readonly id: string;
    readonly label: string;
    readonly children: readonly SerializedChangeNode[];
  };

type SerializedChangeNode =
  | {
    readonly kind: 'directory';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly checked: boolean;
    readonly children: readonly SerializedChangeNode[];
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
    private readonly storage: ReviewStorage,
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
          selectedCommit: message.commit || selection.selectedCommit,
        });
        return;
      }
      case 'changeBase':
        await this.changeBase(session);
        return;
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

  /** Lets the user pick what the selected branch is compared with. */
  private async changeBase(session: ReviewSession): Promise<void> {
    const { targetBranch, base } = session.state.selection;
    if (!targetBranch) {
      return;
    }
    const items: (vscode.QuickPickItem & { readonly base?: BranchBase })[] = [
      { label: 'Determine automatically', description: 'The closest main branch' },
      ...(await session.listBases(targetBranch)).map((candidate) => ({
        label: candidate.name,
        description: candidate.ref === base?.ref ? 'Current' : undefined,
        base: candidate,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `Compare ${targetBranch} with`,
    });
    if (picked && session === this.session) {
      await session.chooseBase(targetBranch, picked.base);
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
      this.storage,
      (ref, silent) => showProgress(() => fetchRemoteBranch(selected, ref, silent)),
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
    const placedThreads = this.placeThreads(review);
    const nodes: SerializedTreeNode[] = [];
    const children = this.serializeNodes(review.tree, review, placedThreads);
    if (children.length > 0) {
      nodes.push({
        kind: 'directory',
        id: allChangesNodeId,
        label: 'All changes',
        path: '',
        ...getDirectoryCheckState(children),
        children,
      });
    }
    const commentedFiles = review.commentedFiles.filter(({ change }) =>
      placedThreads.get(change)?.some(({ thread }) => !thread.resolved));
    if (commentedFiles.length > 0) {
      nodes.push({
        kind: 'comments',
        id: 'comments:other-files',
        label: 'Open comments in other files',
        children: this.serializeNodes(commentedFiles, review, placedThreads),
      });
    }
    return nodes;
  }

  private placeThreads(review: Review): Map<FileChange, PlacedThread[]> {
    const files = [...getFileNodes(review.tree), ...review.commentedFiles];
    return placeThreads(
      this.storage.getThreads(review.key),
      files.map(({ change }) => change),
    );
  }

  private serializeNodes(
    nodes: readonly ReviewTreeNode[],
    review: Review,
    placedThreads: ReadonlyMap<FileChange, readonly PlacedThread[]>,
  ): SerializedChangeNode[] {
    return nodes.map((node): SerializedChangeNode => {
      if (node.kind === 'directory') {
        const children = this.serializeNodes(node.children, review, placedThreads);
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
      const threads = (placedThreads.get(node.change) ?? [])
        .filter(({ thread }) => thread.comments.length > 0);
      const resolvedComments = threads.filter(({ thread }) => thread.resolved).length;
      const isMissing = node.change.status === 'unchanged'
        && node.change.currentContent === undefined;
      return {
        kind: 'file',
        id: node.id,
        label: node.label,
        path: node.path,
        checked: review.reviewedFileKeys.has(node.reviewedKey),
        status: isMissing ? 'deleted' : node.change.status,
        layer: node.change.layer,
        addedLines: lineChanges?.added,
        removedLines: lineChanges?.removed,
        unsupported,
        unresolvedComments: threads.length - resolvedComments,
        resolvedComments,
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
    const threads = this.placeThreads(review).get(node.change) ?? [];
    const documents = new ReviewDocuments(this.comments, review.key);
    try {
      if (!isDiffContentSupported(node.change.previousContent)
        || !isDiffContentSupported(node.change.currentContent)) {
        return;
      }
      if (node.change.status === 'unchanged') {
        const uri = documents.add(node, 'after', threads);
        await vscode.commands.executeCommand(
          'vscode.open',
          uri,
          { preview: false },
          `${node.path} (comments)`,
        );
      } else {
        const { before, after } = documents.addDiff(node, threads);
        const layer = node.change.layer ? ` (${node.change.layer})` : '';
        await vscode.commands.executeCommand(
          'vscode.diff',
          before,
          after,
          `${node.path}${layer} ${review.title}`,
          { preview: false },
        );
      }
      if (threads.length > 0) {
        await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
      }
    } catch (error) {
      documents.release();
      throw error;
    }
  }

  private async openDirectoryDiff(nodes: readonly FileNode[], directoryPath: string): Promise<void> {
    const review = this.session?.state.review;
    if (!review) {
      throw new Error('Select a review before opening directory changes.');
    }
    const directoryLabel = directoryPath || 'All changes';
    if (nodes.length === 0) {
      throw new Error(`No changed files in "${directoryLabel}".`);
    }

    const supportedNodes = nodes.filter(({ change }) =>
      isDiffContentSupported(change.previousContent)
      && isDiffContentSupported(change.currentContent));
    if (supportedNodes.length === 0) {
      return;
    }

    const placedThreads = this.placeThreads(review);
    const documents = new ReviewDocuments(this.comments, review.key);
    try {
      const entries = supportedNodes.map((node): [vscode.Uri, vscode.Uri, vscode.Uri] => {
        const { before, after } = documents.addDiff(node, placedThreads.get(node.change) ?? []);
        return [after, before, after];
      });
      await vscode.commands.executeCommand(
        'vscode.changes',
        `${directoryLabel} ${review.title}`,
        entries,
      );
      if (supportedNodes.some((node) => placedThreads.has(node.change))) {
        await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
      }
    } catch (error) {
      documents.release();
      throw error;
    }
  }

  /** Reloads the review because the user asks for it. */
  async refresh(): Promise<void> {
    try {
      await showProgress(async () => {
        if (this.session) {
          await this.session.update();
        } else {
          await this.openSession();
        }
      });
    } catch (error) {
      this.reportError(error);
    }
  }

  refreshComments(): void {
    this.postState();
    void this.session?.commentsChanged();
  }

  async getReviewComments(
    includeResolved = false,
  ): Promise<{ readonly comparison: string; readonly threads: readonly ReviewCommentReport[] }> {
    const review = await this.getLoadedReview();
    const placedThreads = this.placeThreads(review);
    return {
      comparison: review.title,
      threads: this.storage.getThreads(review.key)
        .filter((thread) => includeResolved || !thread.resolved)
        .map(({ anchor, ...thread }) => {
          const placed = [...placedThreads.values()].flat()
            .find((candidate) => candidate.thread.id === thread.id);
          return {
            ...thread,
            startLine: placed?.startLine ?? thread.startLine,
            endLine: placed?.endLine ?? thread.endLine,
            code: anchor?.lines.join('\n'),
            outdated: placed?.outdated ?? false,
          };
        }),
    };
  }

  async replyToReviewComment(threadId: string, reply: string): Promise<void> {
    const review = await this.getLoadedReview();
    await this.comments.addAgentReply(review.key, threadId, reply);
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
    this.post({
      type: 'status',
      message: state ? state.message : this.openingMessage,
      warning: state?.warning,
    });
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

/** Shows a progress bar in the view while the task runs. */
async function showProgress(task: () => Promise<void>): Promise<void> {
  await vscode.window.withProgress({ location: { viewId } }, task);
}

/** The documents that are opened together, with their comments. */
class ReviewDocuments {
  private readonly contents = new DiffContentSession(diffContentStore);
  private readonly uris: vscode.Uri[] = [];

  constructor(
    private readonly comments: ReviewCommentController,
    private readonly reviewKey: string,
  ) {}

  addDiff(
    node: FileNode,
    threads: readonly PlacedThread[],
  ): { readonly before: vscode.Uri; readonly after: vscode.Uri } {
    const onSide = (side: 'before' | 'after'): PlacedThread[] =>
      threads.filter(({ thread }) => thread.side === side);
    return {
      before: this.add(node, 'before', onSide('before')),
      after: this.add(node, 'after', onSide('after')),
    };
  }

  add(node: FileNode, side: 'before' | 'after', threads: readonly PlacedThread[]): vscode.Uri {
    const { previousContent, currentContent, layer } = node.change;
    const content = side === 'before' ? previousContent : currentContent;
    const uri = createDiffUri(++diffSequence, side, node.path);
    this.uris.push(uri);
    this.contents.register(uri.toString(), node.path, content);
    this.comments.attach(
      uri,
      { reviewKey: this.reviewKey, path: node.path, layer, side, text: decodeText(content) ?? '' },
      threads,
    );
    return uri;
  }

  release(): void {
    this.uris.forEach((uri) => this.comments.disposeDocument(uri));
    this.contents.releaseAll();
  }
}
