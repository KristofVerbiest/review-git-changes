import * as vscode from 'vscode';
import type { StoredReviewCommentThread } from '../core/reviewCommentState';

/** A comment thread at its current place, as shown to agents. */
export interface ReviewCommentReport extends Omit<StoredReviewCommentThread, 'anchor'> {
  /** The lines as they were when the comment was added. */
  readonly code?: string;
  readonly outdated: boolean;
}

interface ReviewCommentToolHost {
  getReviewComments(
    includeResolved?: boolean,
  ): Promise<{ readonly comparison: string; readonly threads: readonly ReviewCommentReport[] }>;
  replyToReviewComment(threadId: string, reply: string): Promise<void>;
}

interface GetReviewCommentsInput {
  readonly includeResolved?: boolean;
}

interface ReplyToReviewCommentInput {
  readonly threadId: string;
  readonly reply: string;
}

class GetReviewCommentsTool implements vscode.LanguageModelTool<GetReviewCommentsInput> {
  constructor(private readonly host: ReviewCommentToolHost) {}

  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<GetReviewCommentsInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    const result = await this.host.getReviewComments(options.input.includeResolved);
    const formatted = {
      comparison: result.comparison,
      threads: result.threads.map(({ startLine, endLine, ...thread }) => ({
        ...thread,
        lineRange: { start: startLine + 1, end: endLine + 1 },
      })),
    };
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(formatted, null, 2)),
    ]);
  }

  async prepareInvocation(
    _options: vscode.LanguageModelToolInvocationPrepareOptions<GetReviewCommentsInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return { invocationMessage: 'Reading comments' };
  }
}

class ReplyToReviewCommentTool implements vscode.LanguageModelTool<ReplyToReviewCommentInput> {
  constructor(private readonly host: ReviewCommentToolHost) {}

  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<ReplyToReviewCommentInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    await this.host.replyToReviewComment(options.input.threadId, options.input.reply);
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(
        `Reply added to comment thread ${options.input.threadId}.`,
      ),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<ReplyToReviewCommentInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: 'Replying to a comment',
      confirmationMessages: {
        title: 'Post a reply to this comment?',
        message: new vscode.MarkdownString(
          `Reply to thread \`${options.input.threadId}\`?\n\n> ${options.input.reply.replace(/\n/g, '\n> ')}`,
        ),
      },
    };
  }
}

export function registerReviewCommentTools(
  context: vscode.ExtensionContext,
  host: ReviewCommentToolHost,
): void {
  context.subscriptions.push(
    vscode.lm.registerTool(
      'review-git-changes_get_review_comments',
      new GetReviewCommentsTool(host),
    ),
    vscode.lm.registerTool(
      'review-git-changes_reply_to_review_comment',
      new ReplyToReviewCommentTool(host),
    ),
  );
}
