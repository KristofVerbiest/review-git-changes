import * as vscode from 'vscode';
import {
  GitComparisonEngine,
  type GitComparison,
  type CommitSummary,
} from './comparison';
import { DiffContentStore, UnsupportedDiffContentError } from './diffContent';
import { findRepositoryRoot } from './repository';
import {
  buildReviewTree,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

const showRepositoryCommand = 'gitChangeReview.showRepository';
const startReviewCommand = 'gitChangeReview.startReview';
const openDiffCommand = 'gitChangeReview.openDiff';
const changesViewId = 'gitChangeReview.changes';
const diffScheme = 'git-change-review-diff';
const refreshDebounceMilliseconds = 300;

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly onDidChange: vscode.Event<void>;
  };
}

interface GitApi {
  getAPI(version: number): {
    readonly repositories: readonly GitRepository[];
  };
}

type ReviewRequest =
  | { readonly mode: 'branch'; readonly targetBranch: string; readonly baseBranch: string }
  | { readonly mode: 'commit'; readonly revision: string }
  | { readonly mode: 'uncommitted' };

interface ActiveReview {
  readonly repositoryRoot: string;
  readonly request: ReviewRequest;
  readonly title: string;
}

class ReviewTreeDataProvider implements vscode.TreeDataProvider<ReviewTreeNode> {
  private readonly changeEmitter = new vscode.EventEmitter<ReviewTreeNode | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private roots: ReviewTreeNode[] = [];

  setComparison(comparison: GitComparison): void {
    this.roots = buildReviewTree(comparison.files);
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(element: ReviewTreeNode): vscode.TreeItem {
    if (element.kind === 'directory') {
      const directory = new vscode.TreeItem(
        element.label,
        vscode.TreeItemCollapsibleState.Expanded,
      );
      directory.id = element.id;
      directory.contextValue = 'gitChangeReview.directory';
      directory.tooltip = element.path;
      return directory;
    }

    const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
    item.id = element.id;
    item.contextValue = 'gitChangeReview.file';
    item.description = fileDescription(element);
    item.tooltip = `${element.path} (${fileDescription(element)})`;
    item.command = {
      command: openDiffCommand,
      title: 'Open Change Diff',
      arguments: [element],
    };
    return item;
  }

  getChildren(element?: ReviewTreeNode): ReviewTreeNode[] {
    if (!element) {
      return [...this.roots];
    }
    return element.kind === 'directory' ? [...element.children] : [];
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

const diffContentStore = new DiffContentStore();
let activeReview: ActiveReview | undefined;
let repositoryChangeSubscription: vscode.Disposable | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let diffSequence = 0;

export function activate(context: vscode.ExtensionContext): void {
  const treeProvider = new ReviewTreeDataProvider();
  const treeView = vscode.window.createTreeView(changesViewId, {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });
  treeView.message = 'Start a review to list changed files.';
  const contentProvider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => diffContentStore.get(uri.toString()),
  };

  context.subscriptions.push(
    treeView,
    treeProvider,
    vscode.workspace.registerTextDocumentContentProvider(diffScheme, contentProvider),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diffContentStore.release(document.uri.toString());
    }),
    vscode.commands.registerCommand(showRepositoryCommand, () => {
      void reportCommandErrors(showCurrentRepository);
    }),
    vscode.commands.registerCommand(startReviewCommand, () => {
      void reportCommandErrors(() => startReview(treeProvider, treeView));
    }),
    {
      dispose: () => {
        repositoryChangeSubscription?.dispose();
        if (refreshTimer) {
          clearTimeout(refreshTimer);
        }
      },
    },
    vscode.commands.registerCommand(openDiffCommand, (node: FileNode) => {
      void reportCommandErrors(() => openDiff(node, activeReview));
    }),
  );
}

export function deactivate(): void {}

async function showCurrentRepository(): Promise<void> {
  const repository = await selectGitRepository();
  if (repository) {
    void vscode.window.showInformationMessage(`Git repository: ${repository.rootPath}`);
  }
}

async function startReview(
  treeProvider: ReviewTreeDataProvider,
  treeView: vscode.TreeView<ReviewTreeNode>,
): Promise<void> {
  const repository = await selectGitRepository();
  if (!repository) {
    return;
  }

  const engine = new GitComparisonEngine(repository.rootPath);
  const request = await selectReviewRequest(engine);
  if (!request) {
    return;
  }

  watchRepositoryChanges(repository.repository, treeProvider, treeView);
  await loadReview(repository.rootPath, request, treeProvider, treeView);
}

async function selectReviewRequest(engine: GitComparisonEngine): Promise<ReviewRequest | undefined> {
  const mode = await vscode.window.showQuickPick(
    [
      { label: 'Branch changes', description: 'Compare two local branches', value: 'branch' },
      { label: 'Commit changes', description: 'Compare a commit with its first parent', value: 'commit' },
      { label: 'Uncommitted changes', description: 'Review staged, unstaged, and untracked files', value: 'uncommitted' },
    ],
    { placeHolder: 'Choose a review mode' },
  );

  if (!mode) {
    return undefined;
  }
  if (mode.value === 'uncommitted') {
    return { mode: 'uncommitted' };
  }
  if (mode.value === 'branch') {
    return selectBranchComparison(engine);
  }
  return selectCommit(engine);
}

async function selectBranchComparison(
  engine: GitComparisonEngine,
): Promise<ReviewRequest | undefined> {
  const branches = await engine.listLocalBranches();
  if (branches.length === 0) {
    void vscode.window.showInformationMessage('This repository has no local branches to compare.');
    return undefined;
  }

  const targetBranch = await pickBranch(branches, 'Select the branch to review');
  if (!targetBranch) {
    return undefined;
  }
  const baseBranch = await pickBranch(branches, 'Select the base branch');
  if (!baseBranch) {
    return undefined;
  }
  return { mode: 'branch', targetBranch, baseBranch };
}

async function pickBranch(branches: readonly string[], placeHolder: string): Promise<string | undefined> {
  const selection = await vscode.window.showQuickPick(
    branches.map((branch) => ({ label: branch })),
    { placeHolder, matchOnDescription: true },
  );
  return selection?.label;
}

async function selectCommit(engine: GitComparisonEngine): Promise<ReviewRequest | undefined> {
  const commits = await engine.listRecentCommits();
  const enterCommit: CommitPickerItem = {
    label: '$(edit) Enter a commit ID or ref…',
    description: 'For commits outside the recent history list',
    isManual: true,
  };
  const selected = await vscode.window.showQuickPick(
    [
      enterCommit,
      ...commits.map((commit) => commitQuickPickItem(commit)),
    ],
    { placeHolder: 'Select a recent commit or enter a commit ID or ref' },
  );

  if (!selected) {
    return undefined;
  }
  if ('isManual' in selected && selected.isManual) {
    const revision = await vscode.window.showInputBox({
      prompt: 'Enter a commit ID or ref to review against its first parent',
      ignoreFocusOut: true,
    });
    return revision ? { mode: 'commit', revision } : undefined;
  }

  const commit = 'revision' in selected ? selected.revision : undefined;
  return commit ? { mode: 'commit', revision: commit } : undefined;
}

interface CommitPickerItem extends vscode.QuickPickItem {
  readonly revision?: string;
  readonly isManual?: boolean;
}

function commitQuickPickItem(commit: CommitSummary): CommitPickerItem {
  return {
    label: commit.subject || '(no subject)',
    description: commit.revision,
    detail: commit.revision,
    revision: commit.revision,
  };
}

async function loadReview(
  repositoryRoot: string,
  request: ReviewRequest,
  treeProvider: ReviewTreeDataProvider,
  treeView: vscode.TreeView<ReviewTreeNode>,
): Promise<void> {
  activeReview = undefined;
  treeProvider.setComparison({ mode: request.mode, files: [] });
  treeView.message = 'Loading review…';

  const engine = new GitComparisonEngine(repositoryRoot);
  let comparison: GitComparison;
  try {
    comparison = await runComparison(engine, request);
  } catch (error) {
    treeView.title = 'Git Change Review';
    treeView.message = 'Review unavailable. Start a new review.';
    throw error;
  }
  const title = getComparisonTitle(comparison);
  activeReview = { repositoryRoot, request, title };
  treeProvider.setComparison(comparison);
  treeView.message = comparison.files.length === 0
    ? 'No changes in this comparison. Updates automatically when the repository changes.'
    : undefined;
  treeView.title = title;
}

function watchRepositoryChanges(
  repository: GitRepository,
  treeProvider: ReviewTreeDataProvider,
  treeView: vscode.TreeView<ReviewTreeNode>,
): void {
  repositoryChangeSubscription?.dispose();
  repositoryChangeSubscription = repository.state.onDidChange(() => {
    if (activeReview?.repositoryRoot !== repository.rootUri.fsPath) {
      return;
    }

    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      const review = activeReview;
      if (review?.repositoryRoot === repository.rootUri.fsPath) {
        void reportCommandErrors(() => loadReview(
          review.repositoryRoot,
          review.request,
          treeProvider,
          treeView,
        ));
      }
    }, refreshDebounceMilliseconds);
  });
}

async function runComparison(
  engine: GitComparisonEngine,
  request: ReviewRequest,
): Promise<GitComparison> {
  switch (request.mode) {
    case 'branch':
      return engine.compareBranches(request.targetBranch, request.baseBranch);
    case 'commit':
      return engine.compareCommit(request.revision);
    case 'uncommitted':
      return engine.getUncommittedChanges();
  }
}

async function openDiff(node: FileNode, review: ActiveReview | undefined): Promise<void> {
  if (!review) {
    throw new Error('Start a review before opening a change diff.');
  }

  const sequence = ++diffSequence;
  const before = createDiffUri(sequence, 'before', node.path);
  const after = createDiffUri(sequence, 'after', node.path);
  try {
    diffContentStore.register(before.toString(), node.path, node.change.previousContent);
    diffContentStore.register(after.toString(), node.path, node.change.currentContent);

    const layer = node.change.layer ? ` (${node.change.layer})` : '';
    const title = `${node.path}${layer} — ${review.title}`;
    await vscode.commands.executeCommand('vscode.diff', before, after, title, { preview: false });
  } catch (error) {
    diffContentStore.release(before.toString());
    diffContentStore.release(after.toString());
    throw error;
  }
}

function createDiffUri(sequence: number, side: 'before' | 'after', filePath: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: diffScheme,
    path: `/${sequence}/${side}/${filePath}`,
  });
}

function getComparisonTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return `${comparison.targetBranch} from merge base with ${comparison.baseBranch}`;
    case 'commit':
      return `Commit ${comparison.commit?.slice(0, 8)} vs first parent`;
    case 'uncommitted':
      return 'Uncommitted changes';
  }
}

function fileDescription(node: FileNode): string {
  return node.change.layer
    ? `${node.change.status} · ${node.change.layer}`
    : node.change.status;
}

function reportCommandErrors(command: () => Promise<void>): Promise<void> {
  return command().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UnsupportedDiffContentError) {
      void vscode.window.showWarningMessage(message);
      return;
    }
    void vscode.window.showErrorMessage(`Git Change Review: ${message}`);
  });
}

async function selectGitRepository(): Promise<
  { readonly repository: GitRepository; readonly rootPath: string } | undefined
> {
  const workspaceFolder = await selectWorkspaceFolder();
  if (!workspaceFolder) {
    return undefined;
  }

  const gitExtension = vscode.extensions.getExtension<GitApi>('vscode.git');
  if (!gitExtension) {
    throw new Error('The built-in Git extension is not available.');
  }
  if (!gitExtension.isActive) {
    await gitExtension.activate();
  }

  const repositories = gitExtension.exports.getAPI(1).repositories;
  const repositoryRoots = repositories.map((repository) => repository.rootUri.fsPath);
  const repositoryRoot = findRepositoryRoot(workspaceFolder.uri.fsPath, repositoryRoots);
  if (!repositoryRoot) {
    void vscode.window.showInformationMessage(
      `No Git repository found for "${workspaceFolder.name}".`,
    );
    return undefined;
  }
  const repository = repositories.find(
    (candidate) => candidate.rootUri.fsPath === repositoryRoot,
  );
  if (!repository) {
    throw new Error(`The built-in Git extension no longer has repository "${repositoryRoot}" open.`);
  }
  return { repository, rootPath: repositoryRoot };
}

async function selectWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders?.length) {
    void vscode.window.showInformationMessage('Open a folder to detect its Git repository.');
    return undefined;
  }

  const activeDocument = vscode.window.activeTextEditor?.document.uri;
  const activeFolder = activeDocument
    ? vscode.workspace.getWorkspaceFolder(activeDocument)
    : undefined;
  if (activeFolder) {
    return activeFolder;
  }
  if (workspaceFolders.length === 1) {
    return workspaceFolders[0];
  }

  const selection = await vscode.window.showQuickPick(
    workspaceFolders.map((folder) => ({
      label: folder.name,
      description: folder.uri.fsPath,
      folder,
    })),
    { placeHolder: 'Select a workspace folder to inspect' },
  );
  return selection?.folder;
}
