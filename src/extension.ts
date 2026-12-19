import * as vscode from 'vscode';
import { findRepositoryRoot } from './repository';

const commandId = 'gitChangeReview.showRepository';

interface GitRepository {
  readonly rootUri: vscode.Uri;
}

interface GitApi {
  getAPI(version: number): {
    readonly repositories: readonly GitRepository[];
  };
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(commandId, showCurrentRepository),
  );
}

export function deactivate(): void {}

async function showCurrentRepository(): Promise<void> {
  try {
    const workspaceFolder = await selectWorkspaceFolder();
    if (!workspaceFolder) {
      return;
    }

    const gitExtension = vscode.extensions.getExtension<GitApi>('vscode.git');
    if (!gitExtension) {
      void vscode.window.showErrorMessage('The built-in Git extension is not available.');
      return;
    }

    if (!gitExtension.isActive) {
      await gitExtension.activate();
    }

    const gitApi = gitExtension.exports.getAPI(1);
    const repositoryRoots = gitApi.repositories.map((repository) => repository.rootUri.fsPath);
    const repositoryRoot = findRepositoryRoot(workspaceFolder.uri.fsPath, repositoryRoots);

    if (!repositoryRoot) {
      void vscode.window.showInformationMessage(
        `No Git repository found for "${workspaceFolder.name}".`,
      );
      return;
    }

    void vscode.window.showInformationMessage(`Git repository: ${repositoryRoot}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Unable to detect the Git repository: ${message}`);
  }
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
