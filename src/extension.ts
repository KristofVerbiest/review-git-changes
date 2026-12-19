import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  GitComparisonEngine,
  type CommitSummary,
  type GitComparison,
} from './comparison';
import {
  DiffContentStore,
  isDiffContentSupported,
  UnsupportedDiffContentError,
} from './diffContent';
import { getLineChangeCounts } from './lineChanges';
import { findRepositoryRoot } from './repository';
import {
  allChangesNodeId,
  buildReviewTree,
  getDirectoryCheckState,
  getReviewFileKey,
  setReviewedFiles,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

const viewId = 'reviewGitChanges.changes';
const diffScheme = 'review-git-changes-diff';
const refreshDebounceMilliseconds = 300;

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD?: { readonly name?: string };
    readonly onDidChange: vscode.Event<void>;
  };
}

interface GitApi {
  getAPI(version: number): {
    readonly repositories: readonly GitRepository[];
    readonly onDidOpenRepository: vscode.Event<GitRepository>;
    getRepository(uri: vscode.Uri): GitRepository | null;
  };
}

interface SelectedRepository {
  readonly repository: GitRepository;
  readonly rootPath: string;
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
    readonly indeterminate: boolean;
    readonly children: readonly SerializedTreeNode[];
  }
  | {
    readonly kind: 'file';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly checked: boolean;
    readonly indeterminate: boolean;
    readonly status: string;
    readonly layer?: string;
    readonly addedLines?: number;
    readonly removedLines?: number;
    readonly unsupported: boolean;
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

const diffContentStore = new DiffContentStore();
let diffSequence = 0;

class ChangeReviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  constructor(private readonly context: vscode.ExtensionContext) {}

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
    view.webview.html = getWebviewHtml(view.webview, this.context.extensionUri);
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

    this.postStatus('Loading repository…');
    const repository = await selectGitRepository();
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

    this.postStatus('Loading changes…');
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
    this.reviewStateStorageKey = getReviewStateStorageKey(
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
      return {
        kind: 'file',
        id: node.id,
        label: node.label,
        path: node.path,
        checked: this.checkedFileKeys.has(getReviewFileKey(node)),
        indeterminate: false,
        status: node.change.status,
        layer: node.change.layer,
        addedLines: lineChanges?.added,
        removedLines: lineChanges?.removed,
        unsupported,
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
    await this.runSelectedReview();
  }

  private async openDiff(node: FileNode): Promise<void> {
    if (!this.activeReview) {
      throw new Error('Select a review to open a change diff.');
    }
    if (
      !isDiffContentSupported(node.change.previousContent)
      || !isDiffContentSupported(node.change.currentContent)
    ) {
      return;
    }

    const sequence = ++diffSequence;
    const before = createDiffUri(sequence, 'before', node.path);
    const after = createDiffUri(sequence, 'after', node.path);
    try {
      diffContentStore.register(before.toString(), node.path, node.change.previousContent);
      diffContentStore.register(after.toString(), node.path, node.change.currentContent);
      const layer = node.change.layer ? ` (${node.change.layer})` : '';
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        `${node.path}${layer} — ${this.activeReview.title}`,
        { preview: false },
      );
    } catch (error) {
      diffContentStore.release(before.toString());
      diffContentStore.release(after.toString());
      throw error;
    }
  }

  private async openDirectoryDiff(nodes: readonly FileNode[], directoryPath: string): Promise<void> {
    if (!this.activeReview || !this.repository) {
      throw new Error('Select a review before opening directory changes.');
    }
    const directoryLabel = directoryPath || 'All changes';
    if (nodes.length === 0) {
      this.postStatus(`No changed files in "${directoryLabel}".`);
      return;
    }

    const entries: [vscode.Uri, vscode.Uri | undefined, vscode.Uri | undefined][] = [];
    const registeredUris: string[] = [];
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
        diffContentStore.register(before.toString(), node.path, node.change.previousContent);
        registeredUris.push(before.toString());
        diffContentStore.register(after.toString(), node.path, node.change.currentContent);
        registeredUris.push(after.toString());
        entries.push([after, before, after]);
      } catch (error) {
        diffContentStore.release(before.toString());
        diffContentStore.release(after.toString());
        for (const uri of [before.toString(), after.toString()]) {
          const index = registeredUris.indexOf(uri);
          if (index >= 0) {
            registeredUris.splice(index, 1);
          }
        }
        if (error instanceof UnsupportedDiffContentError) {
          continue;
        }
        for (const uri of registeredUris) {
          diffContentStore.release(uri);
        }
        throw error;
      }
    }

    if (entries.length === 0) {
      return;
    }

    try {
      await vscode.commands.executeCommand(
        'vscode.changes',
        `${directoryLabel} — ${this.activeReview.title}`,
        entries,
      );
    } catch (error) {
      for (const uri of registeredUris) {
        diffContentStore.release(uri);
      }
      throw error;
    }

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

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ChangeReviewViewProvider(context);
  const contentProvider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => diffContentStore.get(uri.toString()),
  };

  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider(viewId, provider),
    vscode.workspace.registerTextDocumentContentProvider(diffScheme, contentProvider),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diffContentStore.release(document.uri.toString());
    }),
  );
}

export function deactivate(): void {}

async function selectGitRepository(): Promise<SelectedRepository | undefined> {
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

  const api = gitExtension.exports.getAPI(1);
  if (api.repositories.length === 0) {
    await waitForGitRepository(api);
  }

  const activeDocument = vscode.window.activeTextEditor?.document.uri;
  const repository = (activeDocument ? api.getRepository(activeDocument) : null)
    ?? api.getRepository(workspaceFolder.uri);
  if (repository) {
    return { repository, rootPath: repository.rootUri.fsPath };
  }

  const repositories = api.repositories;
  const repositoryRoots = repositories.map((repository) => repository.rootUri.fsPath);
  const repositoryRoot = findRepositoryRoot(workspaceFolder.uri.fsPath, repositoryRoots);
  if (!repositoryRoot) {
    const workspaceRepositories = repositories.filter(
      (candidate) => vscode.workspace.getWorkspaceFolder(candidate.rootUri) === workspaceFolder,
    );
    const candidates = workspaceRepositories.length > 0 ? workspaceRepositories : repositories;
    if (candidates.length === 1) {
      const candidate = candidates[0];
      return { repository: candidate, rootPath: candidate.rootUri.fsPath };
    }
    if (candidates.length > 1) {
      const selection = await vscode.window.showQuickPick(
        candidates.map((candidate) => ({
          label: path.basename(candidate.rootUri.fsPath),
          description: candidate.rootUri.fsPath,
          repository: candidate,
        })),
        { placeHolder: 'Select a Git repository to review' },
      );
      if (!selection) {
        return undefined;
      }
      return { repository: selection.repository, rootPath: selection.repository.rootUri.fsPath };
    }
    return undefined;
  }
  const matchingRepository = repositories.find(
    (candidate) => path.relative(candidate.rootUri.fsPath, repositoryRoot) === ''
      && path.relative(repositoryRoot, candidate.rootUri.fsPath) === '',
  );
  if (!matchingRepository) {
    throw new Error(`The built-in Git extension no longer has repository "${repositoryRoot}" open.`);
  }
  return { repository: matchingRepository, rootPath: repositoryRoot };
}

function waitForGitRepository(
  api: ReturnType<GitApi['getAPI']>,
): Promise<void> {
  return new Promise((resolve) => {
    let subscription: vscode.Disposable | undefined;
    let settled = false;
    const timer = setTimeout(finish, 5000);

    function finish(): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      subscription?.dispose();
      resolve();
    }

    subscription = api.onDidOpenRepository(finish);
    if (api.repositories.length > 0) {
      finish();
    }
  });
}

async function selectWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders?.length) {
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

function getWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = createNonce();
  const codiconsCssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css'),
  );
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}' ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${codiconsCssUri}">
  <style nonce="${nonce}">
    body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); padding: 0 8px; }
    select { box-sizing: border-box; width: 100%; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border); padding: 4px; }
    #mode, #commit { margin-top: 6px; }
    #branch-controls { display: flex; gap: 6px; margin-top: 6px; }
    #branch-controls[hidden], #commit-controls[hidden] { display: none; }
    #branch-controls select { flex: 1; min-width: 0; }
    #status { margin: 6px 0; color: var(--vscode-descriptionForeground); white-space: pre-wrap; }
    ul { box-sizing: border-box; width: 100%; list-style: none; margin: 0; padding-left: 16px; }
    #tree { margin: 8px -8px 0; }
    li, details { box-sizing: border-box; width: 100%; }
    details > summary { box-sizing: border-box; display: flex; align-items: center; width: 100%; cursor: pointer; list-style: none; }
    details > summary::-webkit-details-marker { display: none; }
    details > summary.selected, .file-row.selected { position: relative; z-index: 0; background: transparent; color: var(--vscode-foreground); outline: none; }
    details > summary.selected::after, .file-row.selected::after { content: ""; position: absolute; z-index: -1; top: 0; right: 0; bottom: 0; left: calc(-1 * var(--row-indent)); border-radius: 2px; background: var(--vscode-list-hoverBackground); box-shadow: inset 0 0 0 1px var(--vscode-focusBorder); pointer-events: none; }
    details > summary::before { content: ""; flex: 0 0 6px; height: 6px; margin: 0 8px 0 4px; border-right: 1.5px solid var(--vscode-icon-foreground, var(--vscode-foreground)); border-bottom: 1.5px solid var(--vscode-icon-foreground, var(--vscode-foreground)); transform: rotate(-45deg); }
    details[open] > summary::before { transform: rotate(45deg); }
    .directory-row { display: flex; align-items: flex-start; width: 100%; }
    .directory-details { flex: 1; min-width: 0; }
    .review-checkbox { position: relative; flex: 0 0 14px; width: 14px; height: 14px; margin: 3px 6px 0 0; cursor: pointer; }
    .review-checkbox input { position: absolute; z-index: 1; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
    .review-checkbox span { box-sizing: border-box; position: absolute; inset: 0; border: 1px solid var(--vscode-checkbox-border, var(--vscode-contrastBorder, var(--vscode-foreground))); border-radius: 2px; background: var(--vscode-checkbox-background, var(--vscode-input-background)); pointer-events: none; }
    .review-checkbox input:checked + span::after { content: ""; position: absolute; left: 3px; top: 0; width: 4px; height: 7px; border: solid var(--vscode-checkbox-foreground, var(--vscode-foreground)); border-width: 0 2px 2px 0; transform: rotate(45deg); }
    .review-checkbox input:indeterminate + span::after { content: ""; position: absolute; top: 5px; right: 2px; left: 2px; height: 2px; background: var(--vscode-checkbox-foreground, var(--vscode-foreground)); }
    .review-checkbox input:focus-visible + span { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    .directory-label { flex: 1; }
    .file-row { box-sizing: border-box; position: relative; display: flex; align-items: center; width: 100%; }
    .file { box-sizing: border-box; display: flex; flex: 1; align-items: center; gap: 8px; min-width: 0; width: 100%; text-align: left; color: var(--vscode-foreground); background: transparent; border: 0; padding: 3px 0; cursor: pointer; font: inherit; }
    .file:hover { background: var(--vscode-list-hoverBackground); }
    .open-file { display: none; flex: 0 0 24px; align-items: center; justify-content: center; height: 22px; padding: 2px; color: var(--vscode-icon-foreground, var(--vscode-foreground)); background: transparent; border: 0; border-radius: 3px; cursor: pointer; }
    .file-row:hover .open-file, .file-row.selected .open-file, .file-row:focus-within .open-file { display: inline-flex; }
    .open-file:hover { background: var(--vscode-toolbar-hoverBackground); }
    .open-file .codicon { font-size: 16px; }
    .file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .unsupported-warning { flex: 0 0 auto; color: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground)); cursor: help; }
    .detail { display: flex; align-items: center; gap: 8px; padding-left: 4px; color: var(--vscode-descriptionForeground); white-space: nowrap; }
    .layer-badge { min-width: 10px; text-align: center; font-size: 0.9em; font-weight: 600; cursor: help; }
    .status { min-width: 12px; margin-right: 8px; text-align: right; font-weight: 600; }
    .status[data-status="added"], .status[data-layer="untracked"] { color: var(--vscode-gitDecoration-addedResourceForeground, var(--vscode-foreground)); }
    .status[data-status="deleted"] { color: var(--vscode-gitDecoration-deletedResourceForeground, var(--vscode-foreground)); }
    .status[data-status="modified"] { color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--vscode-foreground)); }
    .status[data-status="renamed"] { color: var(--vscode-gitDecoration-renamedResourceForeground, var(--vscode-foreground)); }
    .line-counts { display: flex; gap: 6px; margin-left: auto; font-size: 0.9em; }
    .line-count { white-space: nowrap; }
    .line-count.added { color: var(--vscode-gitDecoration-addedResourceForeground, var(--vscode-foreground)); }
    .line-count.removed { color: var(--vscode-gitDecoration-deletedResourceForeground, var(--vscode-foreground)); }
  </style>
</head>
<body>
  <select id="mode" aria-label="Review mode">
    <option value="local">Local changes</option>
    <option value="branch">Branch changes</option>
    <option value="commit">Commit changes</option>
  </select>
  <section id="branch-controls" hidden>
    <select id="target-branch" aria-label="Branch to review"></select>
    <select id="base-branch" aria-label="Compare with branch"></select>
  </section>
  <section id="commit-controls" hidden>
    <select id="commit" aria-label="Commit"></select>
  </section>
  <div id="status" role="status" aria-live="polite"></div>
  <div id="tree"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const mode = document.getElementById('mode');
    const branchControls = document.getElementById('branch-controls');
    const commitControls = document.getElementById('commit-controls');
    const targetBranch = document.getElementById('target-branch');
    const baseBranch = document.getElementById('base-branch');
    const commit = document.getElementById('commit');
    const status = document.getElementById('status');
    const tree = document.getElementById('tree');
    let selectedKey = vscode.getState()?.selectedKey;

    function updateVisibility() {
      branchControls.hidden = mode.value !== 'branch';
      commitControls.hidden = mode.value !== 'commit';
    }

    function setOptions(select, items, selected, getValue, getLabel) {
      const previous = select.value;
      select.replaceChildren();
      for (const item of items) {
        const option = document.createElement('option');
        option.value = getValue(item);
        option.textContent = getLabel(item);
        select.append(option);
      }
      select.value = items.some((item) => getValue(item) === selected) ? selected : previous;
      if (!select.value && items.length) select.selectedIndex = 0;
    }

    function selectRow(row) {
      tree.querySelectorAll('.selected').forEach((selected) => {
        selected.classList.remove('selected');
        selected.removeAttribute('aria-selected');
      });
      selectedKey = row.dataset.treeKey;
      row.classList.add('selected');
      row.setAttribute('aria-selected', 'true');
      vscode.setState({ selectedKey });
    }

    function renderNodes(nodes, parent, depth = 0) {
      const list = document.createElement('ul');
      for (const node of nodes) {
        const item = document.createElement('li');
        if (node.kind === 'directory') {
          const directoryRow = document.createElement('div');
          directoryRow.className = 'directory-row';
          directoryRow.append(createReviewCheckbox(node));
          const details = document.createElement('details');
          details.className = 'directory-details';
          details.open = true;
          const summary = document.createElement('summary');
          summary.dataset.treeKey = node.id;
          summary.style.setProperty('--row-indent', ((depth + 1) * 36) + 'px');
          summary.setAttribute('aria-selected', String(node.id === selectedKey));
          if (node.id === selectedKey) summary.classList.add('selected');
          const label = document.createElement('span');
          label.className = 'directory-label';
          label.textContent = node.label;
          label.dataset.path = node.path;
          label.title = 'Open all changed files in this folder';
          summary.append(label);
          details.append(summary);
          renderNodes(node.children, details, depth + 1);
          directoryRow.append(details);
          item.append(directoryRow);
        } else {
          const row = document.createElement('div');
          row.className = 'file-row';
          row.dataset.id = node.id;
          row.dataset.treeKey = node.id;
          row.dataset.unsupported = String(node.unsupported);
          row.style.setProperty('--row-indent', ((depth + 1) * 16 + depth * 20) + 'px');
          row.setAttribute('aria-selected', String(node.id === selectedKey));
          if (node.id === selectedKey) row.classList.add('selected');
          row.append(createReviewCheckbox(node));
          const button = document.createElement('button');
          button.className = 'file';
          button.type = 'button';
          button.title = node.path;
          const name = document.createElement('span');
          name.className = 'file-name';
          name.textContent = node.label;
          if (node.unsupported) {
            const warning = document.createElement('span');
            warning.className = 'unsupported-warning';
            warning.textContent = '⚠';
            warning.title = 'Binary or non-UTF-8 file "' + node.path + '"; text diff is unavailable';
            warning.setAttribute('aria-label', warning.title);
            button.append(name, warning);
          } else {
            button.append(name);
          }
          const detail = document.createElement('span');
          detail.className = 'detail';
          if (node.layer === 'staged') {
            const layer = document.createElement('span');
            layer.className = 'layer-badge';
            layer.textContent = 'S';
            layer.title = 'Staged';
            layer.setAttribute('aria-label', layer.title);
            detail.append(layer);
          }
          const status = document.createElement('span');
          status.className = 'status';
          status.dataset.status = node.status;
          if (node.layer) status.dataset.layer = node.layer;
          status.textContent = node.status === 'added'
            ? (node.layer === 'untracked' ? 'U' : 'A')
            : ({ deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', 'type-changed': 'T' }[node.status] ?? node.status.slice(0, 1).toUpperCase());
          status.title = node.status.charAt(0).toUpperCase() + node.status.slice(1)
            + (node.layer ? ' · ' + node.layer : '');
          status.setAttribute('aria-label', status.title);
          const counts = document.createElement('span');
          counts.className = 'line-counts';
          if (node.addedLines !== undefined && node.addedLines > 0) {
            const added = document.createElement('span');
            added.className = 'line-count added';
            added.textContent = '↑ ' + node.addedLines;
            added.title = node.addedLines + ' lines added';
            added.setAttribute('aria-label', added.title);
            counts.append(added);
          }
          if (node.removedLines !== undefined && node.removedLines > 0) {
            const removed = document.createElement('span');
            removed.className = 'line-count removed';
            removed.textContent = '↓ ' + node.removedLines;
            removed.title = node.removedLines + ' lines removed';
            removed.setAttribute('aria-label', removed.title);
            counts.append(removed);
          }
          detail.append(counts, status);
          row.append(button);
          if (node.status !== 'deleted') {
            const openFile = document.createElement('button');
            openFile.className = 'open-file';
            openFile.type = 'button';
            openFile.title = 'Open file';
            openFile.setAttribute('aria-label', 'Open ' + node.path);
            openFile.dataset.openFile = 'true';
            openFile.innerHTML = '<span class="codicon codicon-go-to-file" aria-hidden="true"></span>';
            row.append(openFile);
          }
          row.append(detail);
          item.append(row);
        }
        list.append(item);
      }
      parent.append(list);
    }

    function createReviewCheckbox(node) {
      const wrapper = document.createElement('label');
      wrapper.className = 'review-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.checkId = node.id;
      checkbox.checked = node.checked;
      checkbox.indeterminate = node.indeterminate;
      checkbox.title = node.checked ? 'Mark as not reviewed' : 'Mark as reviewed';
      checkbox.setAttribute(
        'aria-label',
        'Mark ' + node.kind + ' "' + node.label + '" as '
          + (node.checked ? 'not reviewed' : 'reviewed'),
      );
      wrapper.append(checkbox, document.createElement('span'));
      return wrapper;
    }

    function alignReviewCheckboxes() {
      const checkboxes = [...tree.querySelectorAll('.review-checkbox')]
        .filter((checkbox) => checkbox.getClientRects().length > 0);
      if (checkboxes.length === 0) return;

      const left = checkboxes[0].getBoundingClientRect().left;
      checkboxes.forEach((checkbox) => {
        checkbox.style.transform = 'translateX('
          + (left - checkbox.getBoundingClientRect().left) + 'px)';
      });
    }

    mode.addEventListener('change', () => {
      updateVisibility();
      vscode.postMessage({ type: 'mode', mode: mode.value });
    });
    targetBranch.addEventListener('change', sendSelection);
    baseBranch.addEventListener('change', sendSelection);
    commit.addEventListener('change', sendSelection);
    tree.addEventListener('click', (event) => {
      const checkbox = event.target.closest('.review-checkbox input[data-check-id]');
      if (checkbox) {
        event.stopPropagation();
        vscode.postMessage({
          type: 'check',
          id: checkbox.dataset.checkId,
          checked: checkbox.checked
        });
        return;
      }

      const fileRow = event.target.closest('.file-row[data-id]');
      const openFile = event.target.closest('button[data-open-file]');
      if (fileRow) selectRow(fileRow);
      const summary = event.target.closest('summary[data-tree-key]');
      if (summary) selectRow(summary);
      if (openFile && fileRow) {
        event.stopPropagation();
        vscode.postMessage({ type: 'openFile', id: fileRow.dataset.id });
      } else if (fileRow && event.target.closest('.file') && fileRow.dataset.unsupported !== 'true') {
        vscode.postMessage({ type: 'open', id: fileRow.dataset.id });
      }
      const label = event.target.closest('.directory-label');
      if (label) {
        event.preventDefault();
        const path = label.dataset.path;
        if (path !== undefined) vscode.postMessage({ type: 'openDirectory', path });
      }
    });
    tree.addEventListener('toggle', () => requestAnimationFrame(alignReviewCheckboxes), true);

    function sendSelection() {
      vscode.postMessage({
        type: 'selection',
        targetBranch: targetBranch.value,
        baseBranch: baseBranch.value,
        commit: commit.value
      });
    }

    window.addEventListener('message', (event) => {
      const message = event.data;
      if (message.type === 'controls') {
        mode.value = message.mode;
        updateVisibility();
        setOptions(targetBranch, message.branches, message.targetBranch, (value) => value, (value) => value);
        setOptions(baseBranch, message.branches, message.baseBranch, (value) => value, (value) => value);
        setOptions(commit, message.commits, message.selectedCommit, (value) => value.revision, (value) => value.subject + ' — ' + value.revision.slice(0, 8));
        commit.setAttribute('aria-label', message.currentBranch ? 'Commit on ' + message.currentBranch : 'Commit');
      } else if (message.type === 'nodes') {
        tree.replaceChildren();
        renderNodes(message.nodes, tree);
        alignReviewCheckboxes();
      } else if (message.type === 'status') {
        status.textContent = message.message;
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}

function getReviewStateStorageKey(
  repositoryPath: string,
  comparison: GitComparison,
): string {
  const resolvedRepositoryPath = path.resolve(repositoryPath);
  const repositoryIdentity = process.platform === 'win32'
    ? resolvedRepositoryPath.toLowerCase()
    : resolvedRepositoryPath;
  const comparisonIdentity = comparison.mode === 'uncommitted'
    ? JSON.stringify([
      comparison.mode,
      comparison.baseRevision ?? null,
      comparison.files.map((file) => JSON.stringify([
        file.path,
        file.previousPath ?? null,
        file.status,
        file.layer ?? null,
        getContentHash(file.previousContent),
        getContentHash(file.currentContent),
      ])).sort(),
    ])
    : JSON.stringify([
      comparison.mode,
      comparison.baseRevision ?? null,
      comparison.targetRevision ?? null,
      comparison.commit ?? null,
    ]);

  return `reviewed-files:${createHash('sha256')
    .update(JSON.stringify([repositoryIdentity, comparisonIdentity]))
    .digest('hex')}`;
}

function getContentHash(content: Buffer | undefined): string | null {
  return content
    ? createHash('sha256').update(content).digest('hex')
    : null;
}

function createNonce(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let index = 0; index < 32; index++) {
    nonce += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return nonce;
}
