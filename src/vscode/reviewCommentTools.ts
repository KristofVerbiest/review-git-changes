import * as vscode from 'vscode';
import type { WrittenComment } from '../core/commentFile';

/** A comment thread at its current place, as shown to agents. */
export interface ReviewCommentReport {
  readonly id: string;
  readonly path: string;
  readonly side: 'before' | 'after';
  readonly startLine: number;
  readonly endLine: number;
  /** The lines as they were when the comment was added. */
  readonly code: string;
  readonly outdated: boolean;
  readonly comments: readonly WrittenComment[];
}

export interface ReviewCommentsReport {
  readonly comparison: string;
  /** Says how the workspace differs from the reviewed code. Left out when it does not. */
  readonly workspace?: string;
  readonly threads: readonly ReviewCommentReport[];
}

interface ReviewCommentToolHost {
  getReviewComments(): Promise<ReviewCommentsReport>;
  replyToReviewComment(threadId: string, reply: string): Promise<void>;
}

interface ReplyToReviewCommentInput {
  readonly threadId: string;
  readonly reply: string;
}

class GetReviewCommentsTool implements vscode.LanguageModelTool<object> {
  constructor(private readonly host: ReviewCommentToolHost) {}

  async invoke(
    _options: vscode.LanguageModelToolInvocationOptions<object>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    const result = await this.host.getReviewComments();
    const formatted = {
      comparison: result.comparison,
      workspace: result.workspace,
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
    _options: vscode.LanguageModelToolInvocationPrepareOptions<object>,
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
        title: 'Post this reply?',
        message: new vscode.MarkdownString(
          `> ${options.input.reply.replace(/\n/g, '\n> ')}`,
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
