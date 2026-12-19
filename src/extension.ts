import * as vscode from 'vscode';
import {
  ChangeReviewViewProvider,
  diffContentStore,
  diffScheme,
  viewId,
} from './reviewProvider';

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
