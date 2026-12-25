import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { createAnchor, isAnchorAt, moveLine, splitLines, type TextEdit } from '../core/commentAnchor';
import type { PlacedThread } from '../review/commentPlacement';
import {
  appendReviewComment,
  findStoredCommentIndex,
  getLastUserCommentIndex,
  removeReviewCommentThread,
  type StoredReviewComment,
  type StoredReviewCommentThread,
} from '../core/reviewCommentState';
import type { ReviewStorage } from '../storage/reviewStorage';

interface ReviewCommentReference {
  readonly reviewKey: string;
  readonly threadId: string;
  readonly index: number;
}

export interface ReviewCommentLocation {
  readonly reviewKey: string;
  readonly path: string;
  readonly stagingState?: string;
  readonly side: 'before' | 'after';
  /** Returns the current text, including edits that are not saved yet. */
  getText(): string;
}

export class ReviewCommentController implements vscode.Disposable {
  constructor(
    private readonly storage: ReviewStorage,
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
  /** The same thread can be shown in several documents. */
  private readonly threadsById = new Map<string, Set<vscode.CommentThread>>();
  private readonly referencesByComment = new WeakMap<vscode.Comment, ReviewCommentReference>();
  private readonly savedBodiesByReference = new Map<string, string>();

  /** Allows adding comments to a document. */
  attach(uri: vscode.Uri, location: ReviewCommentLocation): void {
    this.locations.set(uri.toString(), location);
  }

  /** Shows exactly these threads in a document. Threads that are already shown are moved. */
  showThreads(
    uri: vscode.Uri,
    placedThreads: readonly PlacedThread[],
    lines: readonly string[],
  ): void {
    const location = this.locations.get(uri.toString());
    if (!location) {
      return;
    }
    const shown = new Map([...this.threadsByUri.get(uri.toString()) ?? []]
      .map((thread) => [this.idsByThread.get(thread), thread]));
    for (const { thread: stored, startLine, endLine, outdated } of placedThreads) {
      const existing = shown.get(stored.id);
      shown.delete(stored.id);
      const label = outdated ? getOutdatedLabel(stored) : undefined;
      if (existing) {
        // Its line was tracked while editing, which is more exact than searching the code.
        if (stored.anchor && existing.range
          && isAnchorAt(stored.anchor, lines, existing.range.start.line)) {
          existing.label = undefined;
        } else {
          setLines(existing, startLine, endLine);
          existing.label = label;
        }
        continue;
      }
      const thread = this.controller.createCommentThread(
        uri,
        new vscode.Range(startLine, 0, endLine, 0),
        [],
      );
      thread.label = label;
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      this.registerThread(stored.id, thread);
      this.showStoredThread(location.reviewKey, stored, thread);
    }
    shown.forEach((thread) => this.disposeThread(thread));
  }

  /** Moves the threads in a document along with edits. */
  moveThreads(uri: vscode.Uri, edits: readonly TextEdit[]): void {
    for (const thread of this.threadsByUri.get(uri.toString()) ?? []) {
      if (thread.range) {
        const startLine = moveLine(thread.range.start.line, edits);
        setLines(
          thread,
          startLine,
          Math.max(startLine, moveLine(thread.range.end.line, edits)),
        );
      }
    }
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

    const threads = this.storage.getThreads(location.reviewKey);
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
        stagingState: location.stagingState,
        side: location.side,
        startLine: range.start.line,
        endLine: range.end.line,
        anchor: createAnchor(splitLines(location.getText()), range.start.line, range.end.line),
        resolved: false,
        comments: [comment],
      };
    }
    const updatedThreads = existing
      ? threads.map((thread) => thread.id === id ? updatedThread : thread)
      : [...threads, updatedThread];
    await this.storage.saveThreads(location.reviewKey, updatedThreads);

    this.registerThread(id, reply.thread);
    this.showStoredThread(location.reviewKey, updatedThread);
    this.onDidChange();
  }

  async addAgentReply(
    reviewKey: string,
    threadId: string,
    reply: string,
  ): Promise<StoredReviewComment> {
    const body = reply.trim();
    if (!body) {
      throw new Error('Review comment replies cannot be empty.');
    }

    const threads = this.storage.getThreads(reviewKey);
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
    await this.storage.saveThreads(
      reviewKey,
      threads.map((thread) => thread.id === threadId ? updatedThread : thread),
    );
    this.showStoredThread(reviewKey, updatedThread);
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
    const liveThreads = this.getLiveThreads(reference.threadId);
    if (liveThreads.length === 0) {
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
    // Edit in the document where the user started, if VS Code passed that same object.
    const editedThread = liveThreads.find((thread) => thread.comments.includes(comment))
      ?? liveThreads[0];
    editedThread.comments = editedThread.comments.map((entry, index) =>
      index === reference.index ? editingComment : entry,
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
    await this.updateStoredThread(reference.reviewKey, updatedThread);
    this.showStoredThread(reference.reviewKey, updatedThread);
    this.savedBodiesByReference.delete(this.getReferenceKey(reference));
    this.onDidChange();
  }

  cancelEdit(comment: vscode.Comment): void {
    const reference = this.getCommentReference(comment);
    if (!this.savedBodiesByReference.has(this.getReferenceKey(reference))) {
      throw new Error('This comment is not being edited.');
    }
    this.showStoredThread(reference.reviewKey, this.getStoredThread(reference));
    this.savedBodiesByReference.delete(this.getReferenceKey(reference));
  }

  async setResolved(thread: vscode.CommentThread, resolved: boolean): Promise<void> {
    const location = this.locations.get(thread.uri.toString());
    const id = this.idsByThread.get(thread);
    if (!location || !id) {
      throw new Error('This comment is no longer available.');
    }

    const stored = this.storage.getThreads(location.reviewKey).find((entry) => entry.id === id);
    if (!stored) {
      throw new Error('This comment is no longer available.');
    }
    const updatedThread = { ...stored, resolved };
    await this.updateStoredThread(location.reviewKey, updatedThread);
    this.showStoredThread(location.reviewKey, updatedThread);
    this.onDidChange();
  }

  async deleteDiscussion(thread: vscode.CommentThread): Promise<void> {
    const location = this.locations.get(thread.uri.toString());
    const id = this.idsByThread.get(thread);
    if (!location || !id) {
      throw new Error('This comment discussion is no longer available.');
    }

    await this.storage.saveThreads(
      location.reviewKey,
      removeReviewCommentThread(this.storage.getThreads(location.reviewKey), id),
    );
    this.getLiveThreads(id).forEach((liveThread) => this.disposeThread(liveThread));
    this.onDidChange();
  }

  /** Deletes all comments of one review, or of all reviews in this workspace. */
  async deleteAll(reviewKey?: string): Promise<void> {
    const threads = reviewKey === undefined
      ? this.storage.getAllThreads()
      : this.storage.getThreads(reviewKey);
    await (reviewKey === undefined
      ? this.storage.deleteAllThreads()
      : this.storage.deleteThreads(reviewKey));
    threads.flatMap(({ id }) => this.getLiveThreads(id))
      .forEach((liveThread) => this.disposeThread(liveThread));
    this.onDidChange();
  }

  disposeDocument(uri: vscode.Uri): void {
    const uriKey = uri.toString();
    [...this.threadsByUri.get(uriKey) ?? []].forEach((thread) => this.disposeThread(thread));
    this.locations.delete(uriKey);
  }

  dispose(): void {
    [...this.threadsByUri.values()]
      .flatMap((threads) => [...threads])
      .forEach((thread) => this.disposeThread(thread));
    this.locations.clear();
    this.controller.dispose();
  }

  private getCommentReference(comment: vscode.Comment): ReviewCommentReference {
    const reference = this.referencesByComment.get(comment);
    if (reference) {
      return reference;
    }

    const body = typeof comment.body === 'string' ? comment.body : comment.body.value;
    const timestamp = comment.timestamp?.getTime();
    const matches: ReviewCommentReference[] = [];
    for (const [threadId, liveThreads] of this.threadsById) {
      const [liveThread] = liveThreads;
      const location = this.locations.get(liveThread.uri.toString());
      if (!location) {
        continue;
      }
      const storedThread = this.storage.getThreads(location.reviewKey)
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
          reviewKey: location.reviewKey,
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
      reference.reviewKey,
      reference.threadId,
      reference.index,
    ]);
  }

  private getStoredThread(reference: ReviewCommentReference): StoredReviewCommentThread {
    const threads = this.storage.getThreads(reference.reviewKey);
    const thread = threads.find((entry) => entry.id === reference.threadId);
    if (!thread || !thread.comments[reference.index]) {
      throw new Error('This comment is no longer available.');
    }
    return thread;
  }

  private async updateStoredThread(
    reviewKey: string,
    updatedThread: StoredReviewCommentThread,
  ): Promise<void> {
    const threads = this.storage.getThreads(reviewKey);
    if (!threads.some((thread) => thread.id === updatedThread.id)) {
      throw new Error('This comment is no longer available.');
    }
    await this.storage.saveThreads(
      reviewKey,
      threads.map((thread) => thread.id === updatedThread.id ? updatedThread : thread),
    );
  }

  private toComments(
    reviewKey: string,
    thread: StoredReviewCommentThread,
  ): vscode.Comment[] {
    const lastUserCommentIndex = getLastUserCommentIndex(thread.comments);
    return thread.comments.map((storedComment, index) => {
      const comment = this.toComment(storedComment);
      if (index === lastUserCommentIndex) {
        comment.contextValue = 'editable';
      }
      this.referencesByComment.set(comment, {
        reviewKey,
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

  private getLiveThreads(id: string): vscode.CommentThread[] {
    return [...this.threadsById.get(id) ?? []];
  }

  /** Updates one live thread, or by default every document that shows the thread. */
  private showStoredThread(
    reviewKey: string,
    stored: StoredReviewCommentThread,
    ...liveThreads: vscode.CommentThread[]
  ): void {
    for (const thread of liveThreads.length > 0 ? liveThreads : this.getLiveThreads(stored.id)) {
      thread.comments = this.toComments(reviewKey, stored);
      thread.state = stored.resolved
        ? vscode.CommentThreadState.Resolved
        : vscode.CommentThreadState.Unresolved;
      thread.contextValue = stored.resolved ? 'resolved' : 'unresolved';
    }
  }

  private registerThread(id: string, thread: vscode.CommentThread): void {
    this.idsByThread.set(thread, id);
    addToSet(this.threadsById, id, thread);
    addToSet(this.threadsByUri, thread.uri.toString(), thread);
  }

  private disposeThread(thread: vscode.CommentThread): void {
    const id = this.idsByThread.get(thread);
    if (id) {
      removeFromSet(this.threadsById, id, thread);
    }
    removeFromSet(this.threadsByUri, thread.uri.toString(), thread);
    thread.dispose();
  }
}

function setLines(thread: vscode.CommentThread, startLine: number, endLine: number): void {
  if (thread.range?.start.line !== startLine || thread.range.end.line !== endLine) {
    thread.range = new vscode.Range(startLine, 0, endLine, 0);
  }
}

function getOutdatedLabel(thread: StoredReviewCommentThread): string {
  const lines = (thread.anchor?.lines ?? []).map((line) => line.trim()).filter(Boolean);
  const original = lines.length > 1 ? `${lines[0]} …` : lines[0];
  return `Outdated: this code has changed.${original ? ` Original: ${original}` : ''}`;
}

function addToSet<T>(sets: Map<string, Set<T>>, key: string, value: T): void {
  sets.set(key, (sets.get(key) ?? new Set<T>()).add(value));
}

function removeFromSet<T>(sets: Map<string, Set<T>>, key: string, value: T): void {
  const set = sets.get(key);
  set?.delete(value);
  if (set?.size === 0) {
    sets.delete(key);
  }
}
