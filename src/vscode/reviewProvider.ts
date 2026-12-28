import path from 'node:path';
import * as vscode from 'vscode';
import { getBranchName } from '../git/branchBase';
import type { ThreadPlacement } from '../review/threadPlacement';
import { GitComparisonEngine, type FileChange } from '../git/comparison';
import { areContentsSupported } from '../core/diffContent';
import { getOldName, getRenameAction, hasEdits, splitRename } from '../git/renames';
import { ReviewCommentController } from './reviewComments';
import type { LoadedReview, ReviewDocuments } from './reviewDocuments';
import type { ReviewCommentsReport } from './reviewCommentTools';
import { getEndLine, type CommentThread } from '../core/commentFile';
import { commentExtension, commentFolder, type CommentFiles } from '../storage/commentFiles';
import type { ReviewTarget } from '../storage/reviewIdentity';
import type { ReviewStorage } from '../storage/reviewStorage';
import {
  fetchAllBranches,
  fetchRemoteBranch,
  selectGitRepository as selectRepository,
  type SelectedRepository,
} from './vscodeRepository';
import {
  ReviewSession,
  type Review,
  type ReviewSessionState,
} from '../review/reviewSession';
import { describeWorkspaceForAgent, getWorkspaceNotice } from '../review/workspaceDifference';
import { watchFiles } from './fileWatcher';
import { ViewConfigs, type LoadedViewConfigs } from './viewConfigs';
import { getWebviewHtml } from './webview';
import type {
  BranchPurpose,
  SerializedChangeNode,
  SerializedTreeNode,
  ViewMessage,
  WebviewMessage,
} from './webviewMessages';
import {
  allChangesNodeId,
  findFileNodes,
  findNode,
  getDirectoryCheckState,
  getFileNodes,
  type FileNode,
  type ReviewTreeNode,
} from '../review/reviewTree';

export const viewId = 'reviewGitChanges.changes';
const refreshDebounceMilliseconds = 300;
const allChangesLabel = 'All changes';

export class ChangeReviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly comments: ReviewCommentController,
    private readonly commentFiles: CommentFiles,
    private readonly storage: ReviewStorage,
    private readonly documents: ReviewDocuments,
  ) {
    this.viewConfigs = new ViewConfigs(storage);
  }

  private readonly viewConfigs: ViewConfigs;
  private loadedViewConfigs: LoadedViewConfigs = { names: [], groups: [] };
  /** Identifies the latest time that the view configs were read. Earlier results are ignored. */
  private viewConfigLoad = 0;
  private viewConfigSubscription: vscode.Disposable | undefined;
  private commentSubscription: vscode.Disposable | undefined;
  private view: vscode.WebviewView | undefined;
  private session: ReviewSession | undefined;
  private rootPath = '';
  private fetchAll: (silent: boolean) => Promise<void> = async () => undefined;
  /** Set while all branches are fetched, so that opening the list again does not fetch twice. */
  private fetchingAll: Promise<void> | undefined;
  private opening: Promise<void> | undefined;
  /** Shown while there is no session. */
  private openingMessage = '';
  private isOpening = false;
  private messageSubscription: vscode.Disposable | undefined;
  private repositorySubscription: vscode.Disposable | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last message of each type, to avoid redrawing the view without a change. */
  private readonly postedMessages = new Map<string, string>();
  /** Ends the progress bar for loading. Only set while it is shown. */
  private endLoading: (() => void) | undefined;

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
    this.viewConfigSubscription?.dispose();
    this.viewConfigSubscription = undefined;
    this.commentSubscription?.dispose();
    this.commentSubscription = undefined;
    this.session?.dispose();
    this.session = undefined;
    this.showLoading(false);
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
      if (message.type === 'mode' || message.type === 'target') {
        return;
      }
      throw new Error('Review is still loading');
    }
    switch (message.type) {
      case 'mode':
        await session.select({ mode: message.mode });
        return;
      case 'target':
        if (message.targetBranch) {
          await session.select({ targetBranch: message.targetBranch });
        }
        return;
      case 'listBranches':
        await this.showBranches(session, message.purpose, message.signIn);
        return;
      case 'chooseBase': {
        const { targetBranch } = session.state.target;
        if (targetBranch) {
          await session.chooseBase(targetBranch, message.ref);
        }
        return;
      }
      case 'useViewConfig':
        await this.viewConfigs.use(this.rootPath, message.name);
        await this.loadViewConfigs(session);
        return;
      case 'createViewConfig': {
        const name = await this.viewConfigs.create(this.rootPath);
        if (name !== undefined) {
          await this.loadViewConfigs(session);
          await this.viewConfigs.open(this.rootPath, name);
        }
        return;
      }
      case 'openViewConfig':
        await this.viewConfigs.open(this.rootPath, message.name);
        return;
      case 'open':
        await this.openDiff(session, message.id, message.pinned);
        return;
      case 'openFile': {
        const node = this.getFile(session, message.id);
        if (!canOpenFile(node.change)) {
          return;
        }
        if (isOtherBranch(session.state.review)) {
          await this.openReviewedFile(session, message.id);
        } else {
          await vscode.commands.executeCommand(
            'vscode.open',
            vscode.Uri.file(path.join(this.rootPath, node.path)),
          );
        }
        return;
      }
      case 'openDirectory':
        await this.openDirectoryDiff(session, message.id);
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

  /** Sends the known branches to the view, and sends them again after fetching. */
  private async showBranches(
    session: ReviewSession,
    purpose: BranchPurpose,
    signIn: boolean,
  ): Promise<void> {
    const show = async (fetching: boolean, error?: string): Promise<void> => {
      const branches = purpose === 'review'
        ? await session.listBranches()
        : await session.listBases(session.state.target.targetBranch ?? '');
      if (session === this.session) {
        this.post({ type: 'branchList', purpose, branches, fetching, error });
      }
    };
    await show(true);
    this.fetchingAll ??= this.fetchAll(!signIn).finally(() => {
      this.fetchingAll = undefined;
    });
    let fetchError: string | undefined;
    try {
      await this.fetchingAll;
    } catch (error) {
      fetchError = error instanceof Error ? error.message : String(error);
    }
    await show(false, fetchError);
  }

  private getFile(session: ReviewSession, id: string): FileNode {
    const node = session.getFile(id);
    if (!node) {
      throw new Error('File is no longer in the review');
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

    this.setOpeningMessage('', true);
    let selected: SelectedRepository | undefined;
    try {
      selected = await selectRepository();
    } catch (error) {
      this.setOpeningMessage(error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (!selected) {
      this.setOpeningMessage('No Git repository found or selected. Refresh to try again.');
      return;
    }

    const session = new ReviewSession(
      selected.rootPath,
      new GitComparisonEngine(selected.rootPath),
      this.storage,
      this.commentFiles,
      (ref, silent) => showProgress(() => fetchRemoteBranch(selected, ref, silent)),
      () => this.postState(),
      (reviewKey) => this.documents.findOpenChanges(reviewKey),
    );
    this.applyViewConfigs(session, await this.viewConfigs.load(selected.rootPath));
    await this.commentFiles.load(selected.rootPath);
    this.rootPath = selected.rootPath;
    this.fetchAll = (silent) => showProgress(() => fetchAllBranches(selected, silent));
    this.session = session;
    this.watchRepository(selected, session);
    this.viewConfigSubscription?.dispose();
    this.viewConfigSubscription = this.viewConfigs.watch(
      selected.rootPath,
      () => void this.loadViewConfigs(session),
    );
    this.commentSubscription?.dispose();
    this.commentSubscription = watchFiles(
      selected.rootPath,
      `${commentFolder}/*${commentExtension}`,
      () => void this.loadComments(),
    );
    void session.openLastReview().catch((error: unknown) => this.reportError(error));
  }

  private setOpeningMessage(message: string, isOpening = false): void {
    this.openingMessage = message;
    this.isOpening = isOpening;
    this.postState();
  }

  private serializeReview(review: Review): SerializedTreeNode[] {
    const placements = this.documents.placeThreads(review);
    const nodes: SerializedTreeNode[] = [];
    const children = this.serializeNodes(review.tree, review, placements);
    if (review.tree.some(({ kind }) => kind === 'group')) {
      // Groups are reviewed one by one, so there is no row for all changes.
      nodes.push(...children);
    } else if (children.length > 0) {
      nodes.push({
        kind: 'directory',
        id: allChangesNodeId,
        label: allChangesLabel,
        path: '',
        ...getDirectoryCheckState(children),
        children,
      });
    }
    const commentedFiles = review.commentedFiles.filter(({ change }) =>
      placements.has(change));
    if (commentedFiles.length > 0) {
      nodes.push({
        kind: 'comments',
        id: 'comments:other-files',
        label: 'Unchanged files with open comments',
        children: this.serializeNodes(commentedFiles, review, placements),
      });
    }
    return nodes;
  }

  private serializeNodes(
    nodes: readonly ReviewTreeNode[],
    review: Review,
    placements: ReadonlyMap<FileChange, readonly ThreadPlacement[]>,
  ): SerializedChangeNode[] {
    const fileCounts = new Map<string, number>();
    for (const node of nodes) {
      if (node.kind === 'file') {
        fileCounts.set(node.path, (fileCounts.get(node.path) ?? 0) + 1);
      }
    }
    return nodes.map((node): SerializedChangeNode => {
      if (node.kind === 'group') {
        const children = this.serializeNodes(node.children, review, placements);
        return {
          kind: 'group',
          id: node.id,
          label: node.label,
          collapsed: node.collapsed,
          // A file with staged and unstaged changes is listed twice, but is one file.
          fileCount: new Set(getFileNodes(node.children).map((file) => file.path)).size,
          ...getDirectoryCheckState(children),
          children,
        };
      }
      if (node.kind === 'directory') {
        const children = this.serializeNodes(node.children, review, placements);
        return {
          kind: 'directory',
          id: node.id,
          label: node.label,
          path: node.path,
          ...getDirectoryCheckState(children),
          children,
        };
      }

      const isMissing = node.change.status === 'unchanged'
        && node.change.after === undefined;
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
        stagingState: node.change.stagingState,
        showStagingState: fileCounts.get(node.path)! > 1,
        addedLines: node.change.lineChanges?.added,
        removedLines: node.change.lineChanges?.removed,
        warning: node.change.problem ?? (node.change.unsupported
          ? 'Not UTF-8 text, no diff'
          : undefined),
        canOpenFile: canOpenFile(node.change),
        commentCount: placements.get(node.change)?.length ?? 0,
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
        void this.loadViewConfigs(session);
        void this.loadComments();
        void session.refresh();
      }, refreshDebounceMilliseconds);
    });
  }

  /** Reads the view configs again, and uses the active one for the review that is shown. */
  private async loadViewConfigs(session: ReviewSession): Promise<void> {
    const load = ++this.viewConfigLoad;
    const loaded = await this.viewConfigs.load(this.rootPath);
    if (load === this.viewConfigLoad && session === this.session) {
      this.applyViewConfigs(session, loaded);
      this.postState();
    }
  }

  /** Reads the comment files again, and shows what people or agents changed in them. */
  private async loadComments(): Promise<void> {
    if (await this.commentFiles.load(this.rootPath)) {
      this.refreshComments();
    }
  }

  /** The icon is in the title bar, but VS Code can only show the menu inside the view. */
  async toggleViewConfigMenu(): Promise<void> {
    // The menu closes when the view loses the focus, so give it the focus first.
    await vscode.commands.executeCommand(`${viewId}.focus`);
    const message: ViewMessage = { type: 'toggleViewConfigMenu' };
    await this.view?.webview.postMessage(message);
  }

  private applyViewConfigs(session: ReviewSession, loaded: LoadedViewConfigs): void {
    this.loadedViewConfigs = loaded;
    session.setGroupRules(loaded.groups);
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
        throw new Error('No review selected');
      }
      await session.loadContents(review, changes);
      // Start again if the review was refreshed in the meantime.
      const current = session.state.review;
      if (current?.contents === review.contents) {
        return { review: current, changes };
      }
    }
  }

  /**
   * Opens a file as it is in the reviewed branch. The file on disk belongs to what is checked
   * out, so it can be different or missing.
   */
  private async openReviewedFile(session: ReviewSession, id: string): Promise<void> {
    const { review, changes: [change] } = await this.loadFiles(
      session,
      () => [this.getFile(session, id)],
    );
    this.checkText(review, change);
    const { after } = this.documents.addDiff(review, change, this.rootPath);
    this.documents.refresh(review);
    await vscode.commands.executeCommand(
      'vscode.open',
      after,
      {},
      `${path.posix.basename(change.path)} (${review.shortTitle})`,
    );
  }

  /** Throws when the content of a file cannot be shown as text. */
  private checkText(review: Review, change: FileChange): void {
    const contents = review.contents.get(change);
    if (!contents) {
      throw new Error(`Cannot read "${change.path}"`);
    }
    if (!areContentsSupported(contents)) {
      throw new Error(`"${change.path}" is not UTF-8 text`);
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
    this.checkText(review, change);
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
        `${name} (${change.stagingState ?? review.shortTitle})`,
        options,
      );
    }
    if (this.documents.placeThreads(review).has(change)) {
      await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
    }
  }

  private async openDirectoryDiff(session: ReviewSession, id: string): Promise<void> {
    const getTree = () => session.state.review?.tree ?? [];
    const directoryLabel = findNode(getTree(), id)?.label ?? allChangesLabel;
    const { review, changes: allChanges } = await this.loadFiles(session, () =>
      findFileNodes(getTree(), id).filter(({ change }) => !change.unsupported));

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
    const placements = this.documents.placeThreads(review);
    if (changes.some((change) => placements.has(change))) {
      await vscode.commands.executeCommand('editor.action.nextCommentThreadAction');
    }
  }

  /** Reloads the review because the user asks for it. */
  async refresh(): Promise<void> {
    try {
      await showProgress(async () => {
        if (this.session) {
          await this.loadViewConfigs(this.session);
          await this.loadComments();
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
  async loadReview(target: ReviewTarget): Promise<LoadedReview> {
    await this.openSession();
    await this.session?.settled();
    const { session, rootPath } = this;
    if (!session) {
      throw new Error(this.openingMessage || 'No Git repository open');
    }
    if (isSameTarget(session.state.review?.target, target)) {
      return toLoadedReview(session, rootPath);
    }

    const other = new ReviewSession(
      rootPath,
      new GitComparisonEngine(rootPath),
      this.storage,
      this.commentFiles,
      async () => undefined,
      () => undefined,
    );
    try {
      await other.select(target);
      if (!other.state.review) {
        throw new Error(other.state.message);
      }
      return toLoadedReview(other, rootPath);
    } finally {
      other.dispose();
    }
  }

  refreshComments(): void {
    this.documents.refreshComments();
    this.postState();
    void this.session?.commentsChanged();
  }

  /** Deletes the comments of the open review, or all comments in the repository. */
  async deleteComments(scope: 'review' | 'repository'): Promise<void> {
    const review = await this.getLoadedReview();
    const threads = scope === 'review'
      ? this.getThreads(review)
      : this.commentFiles.getThreads(review.repositoryPath);
    const place = `this ${scope}`;
    if (threads.length === 0) {
      void vscode.window.showInformationMessage(`No comments in ${place}`);
      return;
    }

    const count = threads.length === 1 ? '1 comment' : `${threads.length} comments`;
    const all = scope === 'repository' && threads.length > 1 ? 'all ' : '';
    const confirmation = await vscode.window.showWarningMessage(
      `Delete ${all}${count} in ${place}?`,
      { modal: true, detail: 'This cannot be undone.' },
      'Delete',
    );
    if (confirmation === 'Delete') {
      await this.comments.remove(review.repositoryPath, threads.map(({ id }) => id));
    }
  }

  async getReviewComments(): Promise<ReviewCommentsReport> {
    const review = await this.getLoadedReview();
    const placements = [...this.documents.placeThreads(review).values()].flat();
    return {
      comparison: review.title,
      workspace: describeWorkspaceForAgent(review.workspaceDifference),
      threads: this.getThreads(review).map((thread) => {
        const placement = placements.find((candidate) => candidate.thread.id === thread.id);
        return {
          id: thread.id,
          path: thread.path,
          side: thread.side,
          startLine: placement?.startLine ?? thread.startLine,
          endLine: placement?.endLine ?? getEndLine(thread),
          code: thread.anchor.lines.join('\n'),
          outdated: placement?.outdated ?? false,
          comments: thread.comments,
        };
      }),
    };
  }

  async replyToReviewComment(threadId: string, reply: string): Promise<void> {
    const review = await this.getLoadedReview();
    await this.comments.addAgentReply(review.repositoryPath, threadId, reply);
  }

  /** Returns the threads that belong to a review, and others that are shown in it. */
  private getThreads(review: Review): CommentThread[] {
    const shown = new Set([...this.documents.placeThreads(review).values()].flat()
      .map(({ thread }) => thread.id));
    return this.commentFiles.getThreads(review.repositoryPath)
      .filter(({ id, branch }) => review.commentBranches.has(branch) || shown.has(id));
  }

  private async getLoadedReview(): Promise<Review> {
    await this.openSession();
    await this.session?.settled();
    const review = this.session?.state.review;
    if (!review) {
      const reason = this.session?.state.message || this.openingMessage;
      throw new Error(reason ? `No review loaded. ${reason}` : 'No review loaded');
    }
    return review;
  }

  private postState(): void {
    const { names, active, isInvalid } = this.loadedViewConfigs;
    const state: ReviewSessionState | undefined = this.session?.state;
    if (state) {
      const { targetBranch } = state.target;
      const { activeBranch, base } = state.options;
      this.post({
        type: 'controls',
        ...state.target,
        targetBranchName: targetBranch && getBranchName(targetBranch),
        activeBranch,
        base,
      });
      this.post({ type: 'viewConfigs', names, active });
    }
    if (state?.review) {
      this.documents.refresh(state.review);
      const { target } = state.review;
      const { lastActiveBranch: activeBranch } = state.options;
      const last = this.storage.getLastReview(this.rootPath);
      if (!isSameTarget(last?.target, target) || last?.activeBranch !== activeBranch) {
        void this.storage.saveLastReview(this.rootPath, { target, activeBranch });
      }
    }
    this.post({ type: 'nodes', nodes: state?.review ? this.serializeReview(state.review) : [] });
    this.post({
      type: 'status',
      message: state ? state.message : this.openingMessage,
      warning: state?.warning ?? (state && this.getCommentWarning()),
      workspaceNotice: getWorkspaceNotice(state?.review?.workspaceDifference),
      invalidViewConfig: state && isInvalid ? active : undefined,
    });
    this.showLoading(state ? state.loading ?? false : this.isOpening);
  }

  private getCommentWarning(): ReviewSessionState['warning'] {
    const files = this.commentFiles.getUnreadable(this.rootPath);
    return files.length === 0 ? undefined : {
      text: files.length === 1 ? 'Could not read a comment' : `Could not read ${files.length} comments`,
      details: files.join('\n'),
    };
  }

  /** Shows the progress bar for as long as there is no review to show yet. */
  private showLoading(loading: boolean): void {
    if (!loading) {
      this.endLoading?.();
      this.endLoading = undefined;
    } else if (!this.endLoading) {
      const loaded = new Promise<void>((resolve) => { this.endLoading = resolve; });
      void showProgress(() => loaded);
    }
  }

  private post(message: ViewMessage): void {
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
    void vscode.window.showErrorMessage(message);
  }
}

function toLoadedReview(session: ReviewSession, rootPath: string): LoadedReview {
  const review = session.state.review!;
  return { review, rootPath, loadContents: (change) => session.loadContents(review, [change]) };
}

/** Whether the review is of a branch whose files are not the ones in the workspace. */
function isOtherBranch(review: Review | undefined): boolean {
  const difference = review?.workspaceDifference;
  return difference !== undefined && difference.kind !== 'uncommitted';
}

function canOpenFile({ status, isRepository }: FileChange): boolean {
  return status !== 'deleted' && !isRepository;
}

function isSameTarget(first: ReviewTarget | undefined, second: ReviewTarget): boolean {
  return first?.mode === second.mode
    && first.targetBranch === second.targetBranch;
}

/** Shows a progress bar in the view while the task runs. */
async function showProgress(task: () => Promise<void>): Promise<void> {
  await vscode.window.withProgress({ location: { viewId } }, task);
}
