import path from 'node:path';
import * as vscode from 'vscode';
import { findRepositoryRoot } from './repository';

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
    { placeHolder: 'Select a workspace folder to inspect' },
  );
  return selection?.folder;
}
