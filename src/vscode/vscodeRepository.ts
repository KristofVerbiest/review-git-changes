import path from 'node:path';
import * as vscode from 'vscode';
import { findRepositoryRoot } from '../git/repository';

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD?: { readonly name?: string };
    readonly remotes: readonly { readonly name: string }[];
    readonly onDidChange: vscode.Event<void>;
  };
  fetch(options: {
    readonly remote?: string;
    readonly ref?: string;
    /** Fetches from all remotes. */
    readonly all?: boolean;
    /** Not in the public API. Versions that do not know it may ask to sign in. */
    readonly silent?: boolean;
  }): Promise<void>;
}

interface GitApi {
  getAPI(version: number): {
    readonly repositories: readonly GitRepository[];
    readonly onDidOpenRepository: vscode.Event<GitRepository>;
    getRepository(uri: vscode.Uri): GitRepository | null;
  };
}

export interface SelectedRepository {
  readonly repository: GitRepository;
  readonly rootPath: string;
}

export async function selectGitRepository(): Promise<SelectedRepository | undefined> {
  const workspaceFolder = await selectWorkspaceFolder();
  if (!workspaceFolder) {
    return undefined;
  }

  const gitExtension = vscode.extensions.getExtension<GitApi>('vscode.git');
  if (!gitExtension) {
    throw new Error('Git extension not available');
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
  const repositoryRoots = repositories.map((candidate) => candidate.rootUri.fsPath);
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
        { placeHolder: 'Select a repository' },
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
    throw new Error(`Repository "${repositoryRoot}" is no longer open`);
  }
  return { repository: matchingRepository, rootPath: repositoryRoot };
}

/**
 * Fetches one remote branch, such as `refs/remotes/origin/develop`. This goes through the
 * built-in Git extension, because that can sign in to the remote.
 */
export async function fetchRemoteBranch(
  { repository }: SelectedRepository,
  ref: string,
  silent: boolean,
): Promise<void> {
  const remote = repository.state.remotes
    .map(({ name }) => name)
    .filter((name) => ref.startsWith(`refs/remotes/${name}/`))
    .sort((left, right) => right.length - left.length)[0];
  if (!remote) {
    throw new Error(`No remote for "${ref}"`);
  }
  const branch = ref.slice(`refs/remotes/${remote}/`.length);
  await runFetch(repository, { remote, ref: `+refs/heads/${branch}:${ref}`, silent });
}

/** Fetches all branches of all remotes, to find out which ones there are. */
export async function fetchAllBranches(
  { repository }: SelectedRepository,
  silent: boolean,
): Promise<void> {
  await runFetch(repository, { all: true, silent });
}

async function runFetch(
  repository: GitRepository,
  options: Parameters<GitRepository['fetch']>[0],
): Promise<void> {
  try {
    await repository.fetch(options);
  } catch (error) {
    const { stderr } = error as { readonly stderr?: unknown };
    throw typeof stderr === 'string' && stderr.trim()
      ? new Error(stderr.trim(), { cause: error })
      : error;
  }
}

function waitForGitRepository(api: ReturnType<GitApi['getAPI']>): Promise<void> {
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
    { placeHolder: 'Select a folder' },
  );
  return selection?.folder;
}
