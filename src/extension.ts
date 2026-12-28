import * as vscode from 'vscode';
import { ChangeReviewViewProvider, viewId } from './vscode/reviewProvider';
import { ReviewCommentController } from './vscode/reviewComments';
import { diffScheme, ReviewDocuments } from './vscode/reviewDocuments';
import { CommentFiles } from './storage/commentFiles';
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
  void storage.deleteOldComments();
  const commentFiles = new CommentFiles();
  const comments = new ReviewCommentController(
    commentFiles,
    nativeCommentController,
    () => provider.refreshComments(),
  );
  const documents = new ReviewDocuments(
    comments,
    commentFiles,
    (target) => provider.loadReview(target),
  );
  provider = new ChangeReviewViewProvider(context, comments, commentFiles, storage, documents);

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
      () => provider.deleteComments('repository'),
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
      'reviewGitChanges.copyCommentPath',
      (thread: vscode.CommentThread) => comments.copyPath(thread),
    ),
    registerCommentCommand(
      'reviewGitChanges.resolveComment',
      async (thread: vscode.CommentThread) => {
        const confirmation = await vscode.window.showWarningMessage(
          'Resolve this comment?',
          { modal: true, detail: 'This deletes the comment with its replies, and cannot be undone.' },
          'Resolve',
        );
        if (confirmation === 'Resolve') {
          await comments.resolve(thread);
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
