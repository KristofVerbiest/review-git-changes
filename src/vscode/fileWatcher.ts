import * as vscode from 'vscode';

/** Calls back when a file in a repository was saved, added or deleted, also when Git ignores it. */
export function watchFiles(
  repositoryPath: string,
  pattern: string,
  onDidChange: () => void,
): vscode.Disposable {
  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(repositoryPath), pattern),
  );
  watcher.onDidChange(onDidChange);
  watcher.onDidCreate(onDidChange);
  watcher.onDidDelete(onDidChange);
  return watcher;
}
