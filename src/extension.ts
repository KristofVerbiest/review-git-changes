import * as vscode from 'vscode';
import {
  ChangeReviewViewProvider,
  diffContentStore,
  diffScheme,
  viewId,
} from './reviewProvider';
import { ReviewCommentController } from './reviewComments';
import { registerReviewCommentTools } from './reviewCommentTools';
import { ReviewStorage } from './reviewStorage';

function registerCommentCommand<T>(
  command: string,
  action: (value: T) => Promise<void>,
): vscode.Disposable {
  return vscode.commands.registerCommand(command, async (value: T) => {
    try {
      await action(value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Review Git Changes: ${message}`);
      throw error;
    }
  });
}

export function activate(context: vscode.ExtensionContext): void {
  let provider: ChangeReviewViewProvider;
  const nativeCommentController = vscode.comments.createCommentController(
    'review-git-changes.comments',
    'Review Git Changes',
  );
  const storage = new ReviewStorage(context.workspaceState, context.globalState);
  const comments = new ReviewCommentController(
    storage,
    nativeCommentController,
    () => provider.refreshComments(),
  );
  provider = new ChangeReviewViewProvider(context, comments, storage);
  registerReviewCommentTools(context, provider);
  const contentProvider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => diffContentStore.get(uri.toString()),
  };

  context.subscriptions.push(
    provider,
    comments,
    vscode.window.registerWebviewViewProvider(viewId, provider),
    vscode.workspace.registerTextDocumentContentProvider(diffScheme, contentProvider),
    vscode.commands.registerCommand('reviewGitChanges.refresh', () => provider.refresh()),
    registerCommentCommand(
      'reviewGitChanges.createComment',
      (reply: vscode.CommentReply) => comments.addComment(reply),
    ),
    registerCommentCommand(
      'reviewGitChanges.replyComment',
      (reply: vscode.CommentReply) => comments.addComment(reply),
    ),
    registerCommentCommand(
      'reviewGitChanges.resolveComment',
      (thread: vscode.CommentThread) => comments.setResolved(thread, true),
    ),
    registerCommentCommand(
      'reviewGitChanges.reopenComment',
      (thread: vscode.CommentThread) => comments.setResolved(thread, false),
    ),
    registerCommentCommand(
      'reviewGitChanges.deleteDiscussion',
      async (thread: vscode.CommentThread) => {
        const confirmation = await vscode.window.showWarningMessage(
          'Delete this discussion and all its replies?',
          { modal: true },
          'Delete',
        );
        if (confirmation === 'Delete') {
          await comments.deleteDiscussion(thread);
        }
      },
    ),
    registerCommentCommand(
      'reviewGitChanges.editComment',
      async (comment: vscode.Comment) => comments.startEdit(comment),
    ),
    registerCommentCommand(
      'reviewGitChanges.saveCommentEdit',
      (comment: vscode.Comment) => comments.saveEdit(comment),
    ),
    registerCommentCommand(
      'reviewGitChanges.cancelCommentEdit',
      async (comment: vscode.Comment) => comments.cancelEdit(comment),
    ),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diffContentStore.release(document.uri.toString());
      comments.disposeDocument(document.uri);
    }),
  );
}

export function deactivate(): void {}
