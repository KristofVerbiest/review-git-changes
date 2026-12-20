import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
  appendReviewComment,
  getUnresolvedReviewCommentCount,
  getReviewCommentsStorageKey,
  type StoredReviewComment,
  type StoredReviewCommentThread,
} from './reviewCommentState';

export interface ReviewCommentLocation {
  readonly reviewStorageKey: string;
  readonly path: string;
  readonly layer?: string;
  readonly side: 'before' | 'after';
}

export class ReviewCommentController implements vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly controller: vscode.CommentController,
    private readonly onDidChange: () => void,
  ) {
    controller.options = { prompt: 'Add a review comment' };
    controller.commentingRangeProvider = {
      provideCommentingRanges: (document) =>
        this.locations.has(document.uri.toString())
          ? [new vscode.Range(0, 0, document.lineCount - 1, 0)]
          : null,
    };
  }

  private readonly locations = new Map<string, ReviewCommentLocation>();
  private readonly threadsByUri = new Map<string, Set<vscode.CommentThread>>();
  private readonly idsByThread = new WeakMap<vscode.CommentThread, string>();
  private readonly threadsById = new Map<string, vscode.CommentThread>();

  attach(uri: vscode.Uri, location: ReviewCommentLocation): void {
    const uriKey = uri.toString();
    this.locations.set(uriKey, location);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(
      getReviewCommentsStorageKey(location.reviewStorageKey),
      [],
    );
    for (const stored of threads) {
      if (stored.path !== location.path
        || stored.layer !== location.layer
        || stored.side !== location.side) {
        continue;
      }

      const thread = this.controller.createCommentThread(
        uri,
        new vscode.Range(stored.startLine, 0, stored.endLine, 0),
        stored.comments.map((comment) => this.toComment(comment)),
      );
      thread.state = stored.resolved
        ? vscode.CommentThreadState.Resolved
        : vscode.CommentThreadState.Unresolved;
      thread.contextValue = stored.resolved ? 'resolved' : 'unresolved';
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      this.idsByThread.set(thread, stored.id);
      this.threadsById.set(stored.id, thread);
      this.addThread(uriKey, thread);
    }
  }

  getThreads(
    reviewStorageKey: string,
    includeResolved = false,
  ): readonly StoredReviewCommentThread[] {
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(
      getReviewCommentsStorageKey(reviewStorageKey),
      [],
    );
    return includeResolved ? threads : threads.filter((thread) => !thread.resolved);
  }

  async addComment(reply: vscode.CommentReply): Promise<void> {
    const text = reply.text.trim();
    if (!text) {
      throw new Error('Review comments cannot be empty.');
    }

    const location = this.locations.get(reply.thread.uri.toString());
    if (!location) {
      throw new Error('This review diff is no longer available for comments.');
    }

    const storageKey = getReviewCommentsStorageKey(location.reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    const existingId = this.idsByThread.get(reply.thread);
    const existing = existingId
      ? threads.find((thread) => thread.id === existingId)
      : undefined;
    const range = reply.thread.range;
    const id = existing?.id ?? randomUUID();
    const comment: StoredReviewComment = {
      body: text,
      author: 'You',
      timestamp: Date.now(),
    };
    let updatedThread: StoredReviewCommentThread;
    if (existing) {
      updatedThread = appendReviewComment(existing, comment);
    } else {
      if (!range) {
        throw new Error('The review comment has no line range.');
      }
      updatedThread = {
        id,
        path: location.path,
        layer: location.layer,
        side: location.side,
        startLine: range.start.line,
        endLine: range.end.line,
        resolved: false,
        comments: [comment],
      };
    }
    const updatedThreads = existing
      ? threads.map((thread) => thread.id === id ? updatedThread : thread)
      : [...threads, updatedThread];
    await this.context.workspaceState.update(storageKey, updatedThreads);

    this.idsByThread.set(reply.thread, id);
    this.threadsById.set(id, reply.thread);
    reply.thread.comments = updatedThread.comments.map((entry) => this.toComment(entry));
    reply.thread.state = vscode.CommentThreadState.Unresolved;
    reply.thread.contextValue = 'unresolved';
    this.addThread(reply.thread.uri.toString(), reply.thread);
    this.onDidChange();
  }

  async addAgentReply(
    reviewStorageKey: string,
    threadId: string,
    reply: string,
  ): Promise<StoredReviewComment> {
    const body = reply.trim();
    if (!body) {
      throw new Error('Review comment replies cannot be empty.');
    }

    const storageKey = getReviewCommentsStorageKey(reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    const existing = threads.find((thread) => thread.id === threadId);
    if (!existing) {
      throw new Error(`No review comment thread with ID "${threadId}" exists in the active comparison.`);
    }

    const comment: StoredReviewComment = {
      body,
      author: 'Coding Agent',
      timestamp: Date.now(),
    };
    const updatedThread = appendReviewComment(existing, comment);
    await this.context.workspaceState.update(
      storageKey,
      threads.map((thread) => thread.id === threadId ? updatedThread : thread),
    );

    const liveThread = this.threadsById.get(threadId);
    if (liveThread) {
      liveThread.comments = updatedThread.comments.map((entry) => this.toComment(entry));
      liveThread.state = vscode.CommentThreadState.Unresolved;
      liveThread.contextValue = 'unresolved';
    }
    this.onDidChange();
    return comment;
  }

  async setResolved(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
    const location = this.locations.get(thread.uri.toString());
    const id = this.idsByThread.get(thread);
    if (!location || !id) {
      throw new Error('This review comment is no longer available.');
    }

    const storageKey = getReviewCommentsStorageKey(location.reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    if (!threads.some((entry) => entry.id === id)) {
      throw new Error('This review comment is no longer available.');
    }
    await this.context.workspaceState.update(
      storageKey,
      threads.map((entry) => entry.id === id ? { ...entry, resolved } : entry),
    );
    thread.state = resolved
      ? vscode.CommentThreadState.Resolved
      : vscode.CommentThreadState.Unresolved;
    thread.contextValue = resolved ? 'resolved' : 'unresolved';
    this.onDidChange();
  }

  disposeDocument(uri: vscode.Uri): void {
    const uriKey = uri.toString();
    this.threadsByUri.get(uriKey)?.forEach((thread) => {
      const id = this.idsByThread.get(thread);
      if (id && this.threadsById.get(id) === thread) {
        this.threadsById.delete(id);
      }
      thread.dispose();
    });
    this.threadsByUri.delete(uriKey);
    this.locations.delete(uriKey);
  }

  dispose(): void {
    for (const uri of this.threadsByUri.keys()) {
      this.disposeDocument(vscode.Uri.parse(uri));
    }
    this.controller.dispose();
  }

  getUnresolvedCount(
    reviewStorageKey: string,
    path: string,
    layer?: string,
  ): number {
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(
      getReviewCommentsStorageKey(reviewStorageKey),
      [],
    );
    return getUnresolvedReviewCommentCount(threads, path, layer);
  }

  private toComment(comment: StoredReviewComment): vscode.Comment {
    return {
      body: comment.body,
      author: { name: comment.author },
      timestamp: new Date(comment.timestamp),
      mode: vscode.CommentMode.Preview,
    };
  }

  private addThread(uri: string, thread: vscode.CommentThread): void {
    let threads = this.threadsByUri.get(uri);
    if (!threads) {
      threads = new Set();
      this.threadsByUri.set(uri, threads);
    }
    threads.add(thread);
  }
}
