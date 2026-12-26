import * as vscode from 'vscode';
import { ChangeReviewViewProvider, viewId } from './vscode/reviewProvider';
import { ReviewCommentController } from './vscode/reviewComments';
import { registerReviewCommentTools } from './vscode/reviewCommentTools';
import { diffScheme, ReviewDocuments } from './vscode/reviewDocuments';
import { ReviewStorage } from './storage/reviewStorage';

function registerCommentCommand<T>(
  command: string,
  action: (value: T) => Promise<void>,
): vscode.Disposable {
  return vscode.commands.registerCommand(command, async (value: T) => {
    try {
      await action(value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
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
  const documents = new ReviewDocuments(
    comments,
    storage,
    (target) => provider.loadReview(target),
  );
  provider = new ChangeReviewViewProvider(context, comments, storage, documents);
  registerReviewCommentTools(context, provider);

  context.subscriptions.push(
    provider,
    comments,
    documents,
    vscode.window.registerWebviewViewProvider(viewId, provider),
    vscode.workspace.registerFileSystemProvider(diffScheme, documents, { isReadonly: true }),
    vscode.commands.registerCommand('reviewGitChanges.refresh', () => provider.refresh()),
    vscode.commands.registerCommand(
      'reviewGitChanges.toggleViewConfigMenu',
      () => provider.toggleViewConfigMenu(),
    ),
    registerCommentCommand(
      'reviewGitChanges.deleteReviewComments',
      () => provider.deleteComments('review'),
    ),
    registerCommentCommand(
      'reviewGitChanges.deleteWorkspaceComments',
      () => provider.deleteComments('workspace'),
    ),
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
      'reviewGitChanges.deleteThread',
      async (thread: vscode.CommentThread) => {
        const confirmation = await vscode.window.showWarningMessage(
          'Delete this thread?',
          { modal: true },
          'Delete',
        );
        if (confirmation === 'Delete') {
          await comments.deleteThread(thread);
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
    vscode.workspace.onDidOpenTextDocument((document) => documents.documentOpened(document)),
    vscode.workspace.onDidChangeTextDocument((event) => documents.documentChanged(event)),
    vscode.workspace.onDidCloseTextDocument((document) => documents.documentClosed(document)),
  );
}

export function deactivate(): void {}
