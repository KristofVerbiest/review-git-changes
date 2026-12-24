import path from 'node:path';
import * as vscode from 'vscode';
import type { BranchBase } from '../git/branchBase';
import type { PlacedThread } from '../review/commentPlacement';
import { GitComparisonEngine, type FileChange } from '../git/comparison';
import { areContentsSupported } from '../core/diffContent';
import { getOldName, getRenameAction, hasEdits, splitRename } from '../git/renames';
import { ReviewCommentController } from './reviewComments';
import type { LoadedReview, ReviewDocuments } from './reviewDocuments';
import type { ReviewCommentReport } from './reviewCommentTools';
import type { ReviewStorage } from '../storage/reviewStorage';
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
  type ReviewSource,
} from '../review/reviewSession';
import { getWebviewHtml } from './webview';
import {
  allChangesNodeId,
  getDirectoryCheckState,
  getFileNodes,
  type FileNode,
  type ReviewTreeNode,
} from '../review/reviewTree';

export const viewId = 'reviewGitChanges.changes';
const refreshDebounceMilliseconds = 300;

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
  readonly loading: boolean;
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
  | { readonly type: 'moreCommits' }
  | { readonly type: 'open'; readonly id: string; readonly pinned: boolean }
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
    /** The old and the new path of a renamed file. */
    readonly rename?: ReturnType<typeof splitRename> & {
      readonly action: ReturnType<typeof getRenameAction>;
      /** The old name or folder, to show next to the file name. */
      readonly oldName: string;
      readonly edited: boolean;
      /** True when the rename is staged, but the edits are not. */
      readonly onlyEditsUnstaged: boolean;
    };
    readonly checked: boolean;
    readonly status: string;
    readonly layer?: string;
    /** True when the file is listed twice, with staged and with unstaged changes. */
    readonly showLayer: boolean;
    readonly addedLines?: number;
    readonly removedLines?: number;
    /** Says why no diff can be shown. */
    readonly warning?: string;
    /** False when there is no file to open, such as for a submodule. */
    readonly canOpenFile: boolean;
    readonly unresolvedComments: number;
    readonly resolvedComments: number;
  };

export class ChangeReviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly comments: ReviewCommentController,
    private readonly storage: ReviewStorage,
    private readonly documents: ReviewDocuments,
  ) {}

  private view: vscode.WebviewView | undefined;
  private session: ReviewSession | undefined;
  private rootPath = '';
  private opening: Promise<void> | undefined;
  /** Shown while there is no session. */
  private openingMessage = '';
  private isOpening = false;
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
      case 'moreCommits':
        await session.loadMoreCommits();
        return;
      case 'open':
        await this.openDiff(session, message.id, message.pinned);
        return;
      case 'openFile': {
        const node = this.getFile(session, message.id);
        if (canOpenFile(node.change)) {
          await vscode.commands.executeCommand(
            'vscode.open',
            vscode.Uri.file(path.join(this.rootPath, node.path)),
          );
        }
        return;
      }
      case 'openDirectory':
        await this.openDirectoryDiff(session, message.path);
        return;
      case 'check':
        try {
          await session.setReviewed(message.id, message.checked);
        } catch (error) {
          // The checkbox already changed in the view, so draw it again.
          this.postedMessages.delete('nodes');
          this.postState();
          throw error;
        }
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

    this.setOpeningMessage('Loading repository', true);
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
      (reviewKey) => this.documents.findOpenChanges(reviewKey),
    );
    this.rootPath = selected.rootPath;
    this.session = session;
    this.watchRepository(selected, session);
    void session.select(this.storage.getLastReview(selected.rootPath) ?? {}).catch((error: unknown) => this.reportError(error));
  }

  private setOpeningMessage(message: string, isOpening = false): void {
    this.openingMessage = message;
    this.isOpening = isOpening;
    this.postState();
  }

  private serializeReview(review: Review): SerializedTreeNode[] {
    const placedThreads = this.documents.placeThreads(review);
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

  private serializeNodes(
    nodes: readonly ReviewTreeNode[],
    review: Review,
    placedThreads: ReadonlyMap<FileChange, readonly PlacedThread[]>,
  ): SerializedChangeNode[] {
    const fileCounts = new Map<string, number>();
    for (const node of nodes) {
      if (node.kind === 'file') {
        fileCounts.set(node.path, (fileCounts.get(node.path) ?? 0) + 1);
      }
    }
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

      const threads = (placedThreads.get(node.change) ?? [])
        .filter(({ thread }) => thread.comments.length > 0);
      const resolvedComments = threads.filter(({ thread }) => thread.resolved).length;
      const isMissing = node.change.status === 'unchanged'
        && node.change.current === undefined;
      return {
        kind: 'file',
        id: node.id,
        label: node.label,
        path: node.path,
        rename: node.change.status === 'renamed' && node.change.previousPath
          ? {
            ...splitRename(node.change.previousPath, node.path),
            action: getRenameAction(node.change.previousPath, node.path),
            oldName: getOldName(node.change.previousPath, node.path),
            edited: hasEdits(node.change),
            onlyEditsUnstaged: node.change.stagedPath === node.path,
          }
          : undefined,
        checked: review.reviewedFiles.has(node.id),
        status: isMissing ? 'deleted' : node.change.status,
        layer: node.change.layer,
        showLayer: fileCounts.get(node.path)! > 1,
        addedLines: node.change.lineChanges?.added,
        removedLines: node.change.lineChanges?.removed,
        warning: node.change.problem ?? (node.change.unsupported
          ? 'Binary or non-UTF-8 file; text diff is unavailable'
          : undefined),
        canOpenFile: canOpenFile(node.change),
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

  /** Finds files in the current review and loads their contents. */
  private async loadFiles(
    session: ReviewSession,
    find: () => FileNode[],
  ): Promise<{ readonly review: Review; readonly changes: readonly FileChange[] }> {
    for (;;) {
      const changes = find().map(({ change }) => change);
      const { review } = session.state;
      if (!review) {
        throw new Error('Select a review to open a change diff.');
      }
      await session.loadContents(review, changes);
      // Start again if the review was refreshed in the meantime.
      const current = session.state.review;
      if (current?.contents === review.contents) {
        return { review: current, changes };
      }
    }
  }

  /** Opens a diff in the preview tab, or in a tab of its own when pinned. */
  private async openDiff(session: ReviewSession, id: string, pinned: boolean): Promise<void> {
    const { review, changes: [change] } = await this.loadFiles(
      session,
      () => [this.getFile(session, id)],
    );
    if (change.problem || change.unsupported) {
      return;
    }
    const contents = review.contents.get(change);
    if (!contents) {
      throw new Error(`Cannot read "${change.path}".`);
    }
    if (!areContentsSupported(contents)) {
      throw new Error(`"${change.path}" is not UTF-8 text, so its diff cannot be shown.`);
    }
    const { before, after } = this.documents.addDiff(review, change, this.rootPath);
    this.documents.refresh(review);
    const name = path.posix.basename(change.path);
    const options: vscode.TextDocumentShowOptions = { preview: !pinned };
    if (change.status === 'unchanged') {
      await vscode.commands.executeCommand('vscode.open', after, options, `${name} (comments)`);
    } else {
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        `${name} (${change.layer ?? review.shortTitle})`,
        options,
      );
    }
    if (this.documents.placeThreads(review).has(change)) {
      await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
    }
  }

  private async openDirectoryDiff(session: ReviewSession, directoryPath: string): Promise<void> {
    const directoryLabel = path.posix.basename(directoryPath) || 'All changes';
    const { review, changes: allChanges } = await this.loadFiles(session, () =>
      session.getFiles(directoryPath).filter(({ change }) => !change.unsupported));
    if (session.getFiles(directoryPath).length === 0) {
      throw new Error(`No changed files in "${directoryLabel}".`);
    }

    const changes = allChanges.filter((change) => {
      const contents = review.contents.get(change);
      return contents && areContentsSupported(contents);
    });
    if (changes.length === 0) {
      return;
    }

    const entries = changes.map((change): [vscode.Uri, vscode.Uri, vscode.Uri] => {
      const { before, after } = this.documents.addDiff(review, change, this.rootPath);
      return [after, before, after];
    });
    this.documents.refresh(review);
    await vscode.commands.executeCommand(
      'vscode.changes',
      `${directoryLabel}: ${review.shortTitle}`,
      entries,
    );
    const placedThreads = this.documents.placeThreads(review);
    if (changes.some((change) => placedThreads.has(change))) {
      await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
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

  /** Loads the review of a diff that VS Code restored. It can be another one than in the view. */
  async loadReview(source: ReviewSource): Promise<LoadedReview> {
    await this.openSession();
    await this.session?.settled();
    const { session, rootPath } = this;
    if (!session) {
      throw new Error(this.openingMessage || 'No Git repository is open.');
    }
    if (isSameSource(session.state.review?.source, source)) {
      return toLoadedReview(session, rootPath);
    }

    const other = new ReviewSession(
      rootPath,
      new GitComparisonEngine(rootPath),
      this.storage,
      async () => undefined,
      () => undefined,
    );
    try {
      await other.select(source);
      if (!other.state.review) {
        throw new Error(other.state.message);
      }
      return toLoadedReview(other, rootPath);
    } finally {
      other.dispose();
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
    const placedThreads = this.documents.placeThreads(review);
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
    if (state?.review) {
      this.documents.refresh(state.review);
      const { source } = state.review;
      if (!isSameSource(this.storage.getLastReview(this.rootPath), source)) {
        void this.storage.saveLastReview(this.rootPath, source);
      }
    }
    this.post({ type: 'nodes', nodes: state?.review ? this.serializeReview(state.review) : [] });
    this.post({
      type: 'status',
      message: state ? state.message : this.openingMessage,
      loading: state ? state.loading ?? false : this.isOpening,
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
    const shownMessage = this.session ? this.session.state.message : this.openingMessage;
    if (this.view?.visible && message === shownMessage) {
      return;
    }
    void vscode.window.showErrorMessage(`Review Git Changes: ${message}`);
  }
}

function toLoadedReview(session: ReviewSession, rootPath: string): LoadedReview {
  const review = session.state.review!;
  return { review, rootPath, loadContents: (change) => session.loadContents(review, [change]) };
}

function canOpenFile({ status, isRepository }: FileChange): boolean {
  return status !== 'deleted' && !isRepository;
}

function isSameSource(first: ReviewSource | undefined, second: ReviewSource): boolean {
  return first?.mode === second.mode
    && first.targetBranch === second.targetBranch
    && first.selectedCommit === second.selectedCommit;
}

/** Shows a progress bar in the view while the task runs. */
async function showProgress(task: () => Promise<void>): Promise<void> {
  await vscode.window.withProgress({ location: { viewId } }, task);
}
