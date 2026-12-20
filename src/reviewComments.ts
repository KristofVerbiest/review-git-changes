import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
  appendReviewComment,
  findStoredCommentIndex,
  getReviewCommentCounts,
  getLastUserCommentIndex,
  getReviewCommentsStorageKey,
  removeReviewCommentThread,
  type StoredReviewComment,
  type StoredReviewCommentThread,
} from './reviewCommentState';

interface ReviewCommentReference {
  readonly reviewStorageKey: string;
  readonly threadId: string;
  readonly index: number;
}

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
    controller.options = { prompt: 'Add a comment' };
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
  private readonly referencesByComment = new WeakMap<vscode.Comment, ReviewCommentReference>();
  private readonly savedBodiesByReference = new Map<string, string>();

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
        this.toComments(location.reviewStorageKey, stored),
      );
      thread.state = stored.resolved
        ? vscode.CommentThreadState.Resolved
        : vscode.CommentThreadState.Unresolved;
      thread.contextValue = stored.resolved ? 'resolved' : 'unresolved';
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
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
        throw new Error('The comment has no line range.');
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
    reply.thread.comments = this.toComments(location.reviewStorageKey, updatedThread);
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
      throw new Error(`No comment thread with ID "${threadId}" exists in the active comparison.`);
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
      liveThread.comments = this.toComments(reviewStorageKey, updatedThread);
      liveThread.state = vscode.CommentThreadState.Unresolved;
      liveThread.contextValue = 'unresolved';
    }
    this.onDidChange();
    return comment;
  }

  startEdit(comment: vscode.Comment): void {
    const reference = this.getCommentReference(comment);
    const stored = this.getStoredThread(reference);
    if (getLastUserCommentIndex(stored.comments) !== reference.index) {
      throw new Error('Only the latest comment written by you in a thread can be edited.');
    }

    const savedBody = stored.comments[reference.index].body;
    const liveThread = this.threadsById.get(reference.threadId);
    if (!liveThread) {
      throw new Error('This comment is no longer available.');
    }

    this.savedBodiesByReference.set(this.getReferenceKey(reference), savedBody);
    const editingComment: vscode.Comment = {
      ...comment,
      body: savedBody,
      mode: vscode.CommentMode.Editing,
      contextValue: 'editing',
    };
    this.referencesByComment.set(editingComment, reference);
    liveThread.comments = liveThread.comments.map((entry) =>
      entry === comment ? editingComment : entry,
    );
  }

  async saveEdit(comment: vscode.Comment): Promise<void> {
    const reference = this.getCommentReference(comment);
    const body = typeof comment.body === 'string' ? comment.body.trim() : comment.body.value.trim();
    if (!body) {
      throw new Error('Review comments cannot be empty.');
    }

    const stored = this.getStoredThread(reference);
    if (getLastUserCommentIndex(stored.comments) !== reference.index) {
      throw new Error('Only the latest comment written by you in a thread can be edited.');
    }
    const updatedThread: StoredReviewCommentThread = {
      ...stored,
      comments: stored.comments.map((entry, index) =>
        index === reference.index ? { ...entry, body } : entry,
      ),
    };
    const liveThread = this.threadsById.get(reference.threadId);
    if (!liveThread) {
      throw new Error('This comment is no longer available.');
    }
    await this.updateStoredThread(reference.reviewStorageKey, updatedThread);
    liveThread.comments = this.toComments(reference.reviewStorageKey, updatedThread);
    this.savedBodiesByReference.delete(this.getReferenceKey(reference));
    this.onDidChange();
  }

  cancelEdit(comment: vscode.Comment): void {
    const reference = this.getCommentReference(comment);
    const savedBody = this.savedBodiesByReference.get(this.getReferenceKey(reference));
    const liveThread = this.threadsById.get(reference.threadId);
    if (savedBody === undefined || !liveThread) {
      throw new Error('This comment is not being edited.');
    }
    liveThread.comments = this.toComments(
      reference.reviewStorageKey,
      this.getStoredThread(reference),
    );
    this.savedBodiesByReference.delete(this.getReferenceKey(reference));
  }

  async setResolved(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
    const location = this.locations.get(thread.uri.toString());
    const id = this.idsByThread.get(thread);
    if (!location || !id) {
      throw new Error('This comment is no longer available.');
    }

    const storageKey = getReviewCommentsStorageKey(location.reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    if (!threads.some((entry) => entry.id === id)) {
      throw new Error('This comment is no longer available.');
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

  async deleteDiscussion(thread: vscode.CommentThread): Promise<void> {
    const uri = thread.uri.toString();
    const location = this.locations.get(uri);
    const id = this.idsByThread.get(thread);
    if (!location || !id) {
      throw new Error('This comment discussion is no longer available.');
    }

    const storageKey = getReviewCommentsStorageKey(location.reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    const updatedThreads = removeReviewCommentThread(threads, id);
    await this.context.workspaceState.update(storageKey, updatedThreads);

    if (this.threadsById.get(id) === thread) {
      this.threadsById.delete(id);
    }
    const uriThreads = this.threadsByUri.get(uri);
    uriThreads?.delete(thread);
    if (uriThreads?.size === 0) {
      this.threadsByUri.delete(uri);
    }
    thread.dispose();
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

  getCommentCounts(
    reviewStorageKey: string,
    path: string,
    layer?: string,
  ): { readonly unresolved: number; readonly resolved: number } {
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(
      getReviewCommentsStorageKey(reviewStorageKey),
      [],
    );
    return getReviewCommentCounts(threads, path, layer);
  }

  private getCommentReference(comment: vscode.Comment): ReviewCommentReference {
    const reference = this.referencesByComment.get(comment);
    if (reference) {
      return reference;
    }

    const body = typeof comment.body === 'string' ? comment.body : comment.body.value;
    const timestamp = comment.timestamp?.getTime();
    const matches: ReviewCommentReference[] = [];
    for (const [threadId, liveThread] of this.threadsById) {
      const location = this.locations.get(liveThread.uri.toString());
      if (!location) {
        continue;
      }
      const storedThread = this.context.workspaceState
        .get<StoredReviewCommentThread[]>(
          getReviewCommentsStorageKey(location.reviewStorageKey),
          [],
        )
        .find((thread) => thread.id === threadId);
      if (!storedThread) {
        continue;
      }
      const index = findStoredCommentIndex(
        storedThread.comments,
        comment.author.name,
        timestamp,
        body,
      );
      if (index !== undefined) {
        matches.push({
          reviewStorageKey: location.reviewStorageKey,
          threadId,
          index,
        });
      }
    }

    if (matches.length !== 1) {
      throw new Error('This comment is no longer available or could not be identified uniquely.');
    }
    this.referencesByComment.set(comment, matches[0]);
    return matches[0];
  }

  private getReferenceKey(reference: ReviewCommentReference): string {
    return JSON.stringify([
      reference.reviewStorageKey,
      reference.threadId,
      reference.index,
    ]);
  }

  private getStoredThread(reference: ReviewCommentReference): StoredReviewCommentThread {
    const storageKey = getReviewCommentsStorageKey(reference.reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    const thread = threads.find((entry) => entry.id === reference.threadId);
    if (!thread || !thread.comments[reference.index]) {
      throw new Error('This comment is no longer available.');
    }
    return thread;
  }

  private async updateStoredThread(
    reviewStorageKey: string,
    updatedThread: StoredReviewCommentThread,
  ): Promise<void> {
    const storageKey = getReviewCommentsStorageKey(reviewStorageKey);
    const threads = this.context.workspaceState.get<StoredReviewCommentThread[]>(storageKey, []);
    if (!threads.some((thread) => thread.id === updatedThread.id)) {
      throw new Error('This comment is no longer available.');
    }
    await this.context.workspaceState.update(
      storageKey,
      threads.map((thread) => thread.id === updatedThread.id ? updatedThread : thread),
    );
  }

  private toComments(
    reviewStorageKey: string,
    thread: StoredReviewCommentThread,
  ): vscode.Comment[] {
    const lastUserCommentIndex = getLastUserCommentIndex(thread.comments);
    return thread.comments.map((storedComment, index) => {
      const comment = this.toComment(storedComment);
      if (index === lastUserCommentIndex) {
        comment.contextValue = 'editable';
      }
      this.referencesByComment.set(comment, {
        reviewStorageKey,
        threadId: thread.id,
        index,
      });
      return comment;
    });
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
