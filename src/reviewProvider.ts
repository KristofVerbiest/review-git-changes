import path from 'node:path';
import * as vscode from 'vscode';
import {
  GitComparisonEngine,
  type CommitSummary,
  type GitComparison,
} from './comparison';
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
import { getReviewStateStorageKey as getExternalReviewStateStorageKey } from './reviewState';
import { getWebviewHtml as getExternalWebviewHtml } from './webview';
import {
  allChangesNodeId,
  buildReviewTree,
  getDirectoryCheckState,
  getReviewFileKey,
  setReviewedFiles,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

export const viewId = 'reviewGitChanges.changes';
export const diffScheme = 'review-git-changes-diff';
const refreshDebounceMilliseconds = 300;

function getComparisonTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return `${comparison.targetBranch} vs ${comparison.baseBranch}`;
    case 'commit':
      return `Commit ${comparison.commit?.slice(0, 8)} vs first parent`;
    case 'uncommitted':
      return 'Local changes';
  }
}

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

type ReviewMode = 'local' | 'branch' | 'commit';

interface ViewControls {
  readonly type: 'controls';
  readonly mode: ReviewMode;
  readonly branches: readonly string[];
  readonly currentBranch?: string;
  readonly targetBranch?: string;
  readonly baseBranch?: string;
  readonly commits: readonly CommitSummary[];
  readonly selectedCommit?: string;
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

interface ReviewRequest {
  readonly mode: ReviewMode;
  readonly targetBranch?: string;
  readonly baseBranch?: string;
  readonly commit?: string;
}

interface ActiveReview extends ReviewRequest {
  readonly title: string;
}


export const diffContentStore = new DiffContentStore();
let diffSequence = 0;

export class ChangeReviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly comments: ReviewCommentController,
  ) {}

  private view: vscode.WebviewView | undefined;
  private repository: SelectedRepository | undefined;
  private engine: GitComparisonEngine | undefined;
  private mode: ReviewMode = 'local';
  private branches: string[] = [];
  private commits: CommitSummary[] = [];
  private currentBranch: string | undefined;
  private targetBranch: string | undefined;
  private baseBranch: string | undefined;
  private selectedCommit: string | undefined;
  private activeReview: ActiveReview | undefined;
  private readonly fileNodes = new Map<string, FileNode>();
  private reviewTree: readonly ReviewTreeNode[] = [];
  private checkedFileKeys = new Set<string>();
  private reviewStateStorageKey: string | undefined;
  private reviewStateWriteQueue: Promise<void> = Promise.resolve();
  private messageSubscription: vscode.Disposable | undefined;
  private repositorySubscription: vscode.Disposable | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private initialized = false;
  private reviewGeneration = 0;
  private treeNodes: readonly SerializedTreeNode[] = [];
  private statusMessage = '';

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.initialized = false;
    view.webview.options = { enableScripts: true };
    this.messageSubscription?.dispose();
    this.messageSubscription = view.webview.onDidReceiveMessage((message: WebviewMessage) => {
      void this.handleMessage(message).catch((error: unknown) => this.reportError(error));
    });
    view.webview.html = getExternalWebviewHtml(view.webview, this.context.extensionUri);
    view.onDidDispose(() => {
      this.view = undefined;
      this.initialized = false;
      this.messageSubscription?.dispose();
      this.messageSubscription = undefined;
    });
  }

  dispose(): void {
    this.messageSubscription?.dispose();
    this.repositorySubscription?.dispose();
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
  }

  private async handleMessage(message: WebviewMessage): Promise<void> {
    if (message.type === 'ready') {
      if (!this.initialized) {
        this.initialized = true;
        await this.initialize();
      } else {
        this.postControls();
        this.postNodes(this.treeNodes);
        this.postStatus(this.statusMessage);
      }
      return;
    }

    if (message.type === 'mode') {
      this.mode = message.mode;
      if (this.engine && this.repository) {
        await this.runSelectedReview();
      }
      return;
    }

    if (message.type === 'selection') {
      this.targetBranch = message.targetBranch ?? this.targetBranch;
      this.baseBranch = message.baseBranch ?? this.baseBranch;
      this.selectedCommit = message.commit ?? this.selectedCommit;
      if (this.engine && this.repository) {
        await this.runSelectedReview();
      }
      return;
    }

    if (message.type === 'open') {
      if (!this.engine || !this.repository) {
        throw new Error('The review is not ready yet.');
      }
      const node = this.fileNodes.get(message.id);
      if (!node) {
        throw new Error('That changed file is no longer in the active review.');
      }
      await this.openDiff(node);
      return;
    }

    if (message.type === 'openFile') {
      if (!this.repository) {
        throw new Error('The review is not ready yet.');
      }
      const node = this.fileNodes.get(message.id);
      if (!node) {
        throw new Error('That changed file is no longer in the active review.');
      }
      if (node.change.status === 'deleted') {
        return;
      }
      await vscode.commands.executeCommand(
        'vscode.open',
        vscode.Uri.file(path.join(this.repository.rootPath, node.path)),
      );
      return;
    }

    if (message.type === 'openDirectory') {
      if (!this.engine || !this.repository) {
        throw new Error('The review is not ready yet.');
      }
      const nodes = [...this.fileNodes.values()].filter(
        (node) => message.path === '' || node.path.startsWith(`${message.path}/`),
      );
      await this.openDirectoryDiff(nodes, message.path);
      return;
    }

    if (message.type === 'check') {
      const storageKey = this.reviewStateStorageKey;
      if (!storageKey) {
        throw new Error('The review is not ready yet.');
      }
      const checkedFileKeys = setReviewedFiles(
        this.reviewTree,
        message.id,
        this.checkedFileKeys,
        message.checked,
      );
      this.checkedFileKeys = checkedFileKeys;
      this.postReviewTree();
      await this.persistReviewState(storageKey, [...checkedFileKeys]);
    }
  }

  private async initialize(): Promise<void> {
    if (!vscode.workspace.workspaceFolders?.length) {
      this.postStatus('');
      return;
    }

    this.postStatus('Loading repository');
    const repository = await selectRepository();
    if (!repository) {
      this.postStatus(
        'Could not find a Git repository for this workspace. If it is visible in Source Control, reopen Review Git Changes after Git finishes detecting repositories.',
      );
      return;
    }

    this.repository = repository;
    this.engine = new GitComparisonEngine(repository.rootPath);
    await this.updateBranchAndCommitOptions(true);
    this.watchRepository();
    this.postControls();
    await this.runSelectedReview();
  }

  private async updateBranchAndCommitOptions(initial: boolean): Promise<void> {
    if (!this.engine || !this.repository) {
      return;
    }

    this.branches = await this.engine.listLocalBranches();
    this.currentBranch = this.repository.repository.state.HEAD?.name
      ?? await this.engine.getCurrentBranch();
    if (!this.currentBranch || !this.branches.includes(this.currentBranch)) {
      this.currentBranch = this.branches[0];
    }

    const preferredBase = this.branches.includes('develop')
      ? 'develop'
      : this.branches.includes('main')
        ? 'main'
        : this.branches.includes('master')
          ? 'master'
          : this.branches.find((branch) => branch !== this.currentBranch);
    if (initial || !this.branches.includes(this.targetBranch ?? '')) {
      this.targetBranch = this.currentBranch;
    }
    if (initial || !this.branches.includes(this.baseBranch ?? '')) {
      this.baseBranch = preferredBase;
    }

    this.commits = this.currentBranch
      ? await this.engine.listCommitsOnBranch(this.currentBranch)
      : await this.engine.listCommitsOnBranch();
    if (initial || !this.commits.some((commit) => commit.revision === this.selectedCommit)) {
      this.selectedCommit = this.commits[0]?.revision;
    }
  }

  private postControls(): void {
    this.post({
      type: 'controls',
      mode: this.mode,
      branches: this.branches,
      currentBranch: this.currentBranch,
      targetBranch: this.targetBranch,
      baseBranch: this.baseBranch,
      commits: this.commits,
      selectedCommit: this.selectedCommit,
    });
  }

  private async runSelectedReview(): Promise<void> {
    if (!this.engine || !this.repository) {
      return;
    }

    const generation = ++this.reviewGeneration;
    this.postControls();
    if (this.mode === 'branch' && (!this.targetBranch || !this.baseBranch)) {
      this.clearReviewState();
      this.postNodes([]);
      this.postStatus('Select two local branches to compare.');
      return;
    }
    if (this.mode === 'commit' && !this.selectedCommit) {
      this.clearReviewState();
      this.postNodes([]);
      this.postStatus('No commits are available on the current branch.');
      return;
    }

    this.postStatus('Loading changes');
    this.clearReviewState();
    this.postNodes([]);

    let comparison: GitComparison;
    try {
      switch (this.mode) {
        case 'local':
          comparison = await this.engine.getUncommittedChanges();
          break;
        case 'branch':
          comparison = await this.engine.compareBranches(
            this.targetBranch!,
            this.baseBranch!,
          );
          break;
        case 'commit':
          comparison = await this.engine.compareCommit(this.selectedCommit!);
          break;
      }
    } catch (error) {
      if (generation !== this.reviewGeneration) {
        return;
      }
      this.clearReviewState();
      this.postNodes([]);
      this.postStatus(error instanceof Error ? error.message : String(error));
      throw error;
    }

    if (generation !== this.reviewGeneration) {
      return;
    }

    this.activeReview = {
      mode: this.mode,
      targetBranch: this.targetBranch,
      baseBranch: this.baseBranch,
      commit: this.selectedCommit,
      title: getComparisonTitle(comparison),
    };
    this.reviewTree = buildReviewTree(comparison.files);
    this.reviewStateStorageKey = getExternalReviewStateStorageKey(
      this.repository.rootPath,
      comparison,
    );
    this.checkedFileKeys = new Set(
      this.context.globalState.get<string[]>(this.reviewStateStorageKey, []),
    );
    this.postReviewTree();
    this.postStatus(comparison.files.length === 0 ? 'No changes in this comparison.' : '');
  }

  private postReviewTree(): void {
    const children = this.serializeNodes(this.reviewTree);
    this.postNodes([{
      kind: 'directory',
      id: allChangesNodeId,
      label: 'All changes',
      path: '',
      ...getDirectoryCheckState(children),
      children,
    }]);
  }

  private clearReviewState(): void {
    this.activeReview = undefined;
    this.fileNodes.clear();
    this.reviewTree = [];
    this.checkedFileKeys = new Set();
    this.reviewStateStorageKey = undefined;
  }

  private async persistReviewState(
    storageKey: string,
    checkedFileKeys: string[],
  ): Promise<void> {
    const write = this.reviewStateWriteQueue.then(async () => {
      try {
        await this.context.globalState.update(storageKey, checkedFileKeys);
      } catch (error) {
        this.reportError(error);
      }
    });
    this.reviewStateWriteQueue = write;
    await write;
  }

  private serializeNodes(nodes: readonly ReviewTreeNode[]): SerializedTreeNode[] {
    return nodes.map((node): SerializedTreeNode => {
      if (node.kind === 'directory') {
        const children = this.serializeNodes(node.children);
        return {
          kind: 'directory',
          id: node.id,
          label: node.label,
          path: node.path,
          ...getDirectoryCheckState(children),
          children,
        };
      }

      this.fileNodes.set(node.id, node);
      const lineChanges = getLineChangeCounts(
        node.change.previousContent,
        node.change.currentContent,
      );
      const unsupported = !isDiffContentSupported(node.change.previousContent)
        || !isDiffContentSupported(node.change.currentContent);
      const reviewStorageKey = this.reviewStateStorageKey;
      const commentCounts = reviewStorageKey
        ? this.comments.getCommentCounts(
          reviewStorageKey,
          node.path,
          node.change.layer,
        )
        : { unresolved: 0, resolved: 0 };
      return {
        kind: 'file',
        id: node.id,
        label: node.label,
        path: node.path,
        checked: this.checkedFileKeys.has(getReviewFileKey(node)),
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

  private watchRepository(): void {
    if (!this.repository) {
      return;
    }
    this.repositorySubscription?.dispose();
    this.repositorySubscription = this.repository.repository.state.onDidChange(() => {
      if (this.refreshTimer) {
        clearTimeout(this.refreshTimer);
      }
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = undefined;
        void this.refreshAfterRepositoryChange().catch((error: unknown) => this.reportError(error));
      }, refreshDebounceMilliseconds);
    });
  }

  private async refreshAfterRepositoryChange(): Promise<void> {
    await this.updateBranchAndCommitOptions(false);
    if (this.mode === 'commit'
      && !this.commits.some((commit) => commit.revision === this.selectedCommit)) {
      this.selectedCommit = this.commits[0]?.revision;
    }
    
    // If we have an active review and the mode is not changing, perform a more efficient refresh
    if (this.activeReview && this.engine && this.repository) {
      try {
        await this.refreshReviewTree();
      } catch (error) {
        // Fall back to full refresh if incremental fails
        await this.runSelectedReview();
      }
    } else {
      await this.runSelectedReview();
    }
  }

  private async refreshReviewTree(): Promise<void> {
    if (!this.engine || !this.repository || !this.activeReview) {
      return;
    }

    // Get the current comparison without clearing state
    let comparison: GitComparison;
    try {
      switch (this.mode) {
        case 'local':
          comparison = await this.engine.getUncommittedChanges();
          break;
        case 'branch':
          if (!this.targetBranch || !this.baseBranch) {
            throw new Error('Branches not selected');
          }
          comparison = await this.engine.compareBranches(this.targetBranch, this.baseBranch);
          break;
        case 'commit':
          if (!this.selectedCommit) {
            throw new Error('Commit not selected');
          }
          comparison = await this.engine.compareCommit(this.selectedCommit);
          break;
        default:
          throw new Error(`Unknown mode: ${this.mode}`);
      }
    } catch (error) {
      // If we can't get the comparison, just re-use existing data
      return;
    }

    if (comparison.files.length === 0) {
      this.postStatus('No changes in this comparison.');
      return;
    }

    // Build new tree without clearing state - this avoids posting empty nodes that cause flashes
    const newTree = buildReviewTree(comparison.files);
    
    // Update the tree directly and post the updated tree (avoiding empty node posting)
    this.reviewTree = newTree;
    this.postReviewTree();
  }

  private async openDiff(node: FileNode): Promise<void> {
    if (!this.activeReview || !this.reviewStateStorageKey) {
      throw new Error('Select a review to open a change diff.');
    }
    const reviewStorageKey = this.reviewStateStorageKey;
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
        `${node.path}${layer} â€” ${this.activeReview.title}`,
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
    if (!this.activeReview || !this.repository || !this.reviewStateStorageKey) {
      throw new Error('Select a review before opening directory changes.');
    }
    const reviewStorageKey = this.reviewStateStorageKey;
    const directoryLabel = directoryPath || 'All changes';
    if (nodes.length === 0) {
      this.postStatus(`No changed files in "${directoryLabel}".`);
      return;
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
        `${directoryLabel} â€” ${this.activeReview.title}`,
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
    if (this.activeReview) {
      this.postReviewTree();
    }
  }

  async getReviewComments(
    includeResolved = false,
  ): Promise<{ readonly comparison: string; readonly threads: readonly StoredReviewCommentThread[] }> {
    if (!this.activeReview) {
      await this.initialize();
    }
    if (!this.activeReview || !this.reviewStateStorageKey) {
      throw new Error('Open Review Git Changes and load a comparison before asking the agent to read comments.');
    }

    return {
      comparison: this.activeReview.title,
      threads: this.comments.getThreads(this.reviewStateStorageKey, includeResolved),
    };
  }

  async replyToReviewComment(threadId: string, reply: string): Promise<void> {
    if (!this.activeReview) {
      await this.initialize();
    }
    if (!this.activeReview || !this.reviewStateStorageKey) {
      throw new Error('Open Review Git Changes and load a comparison before replying to comments.');
    }

    await this.comments.addAgentReply(this.reviewStateStorageKey, threadId, reply);
  }

  private post(message: ViewControls | ViewNodes | ViewStatus): void {
    void this.view?.webview.postMessage(message);
  }

  private postNodes(nodes: readonly SerializedTreeNode[]): void {
    this.treeNodes = nodes;
    this.post({ type: 'nodes', nodes });
  }

  private postStatus(message: string): void {
    this.statusMessage = message;
    this.post({ type: 'status', message });
  }

  private reportError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UnsupportedDiffContentError) {
      void vscode.window.showWarningMessage(message);
    } else {
      void vscode.window.showErrorMessage(`Review Git Changes: ${message}`);
    }
    this.postStatus(message);
  }
}
