import path from 'node:path';
import * as vscode from 'vscode';
import {
  getLastUserCommentIndex,
  type CommentAuthor,
  type CommentFile,
  type CommentThread,
  type WrittenComment,
} from '../core/commentFile';
import { createAnchor, isAnchorAt, moveLine, splitLines, type TextEdit } from '../core/threadAnchor';
import type { ThreadPlacement } from '../review/threadPlacement';
import { commentFolder, getCommentPath, type CommentFiles } from '../storage/commentFiles';

/** Which stored thread is meant. An ID is only unique in its repository. */
export interface ThreadReference {
  readonly repositoryPath: string;
  readonly id: string;
}

/** A comment on the screen. VS Code passes the same object back when the user edits it. */
interface ShownComment extends vscode.Comment {
  readonly thread: ThreadReference;
  readonly index: number;
}

/** Where new comments in a document belong. */
export interface ReviewCommentLocation {
  readonly repositoryPath: string;
  readonly path: string;
  readonly side: 'before' | 'after';
  /** Returns the current text, including edits that are not saved yet. */
  getText(): string;
}

export class ReviewCommentController implements vscode.Disposable {
  constructor(
    private readonly files: CommentFiles,
    private readonly controller: vscode.CommentController,
    private readonly extensionUri: vscode.Uri,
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
  private readonly references = new WeakMap<vscode.CommentThread, ThreadReference>();
  /** The same thread can be shown in several documents. */
  private readonly threadsByReference = new Map<string, Set<vscode.CommentThread>>();
  /** What each thread shows of the stored one, to notice when that changes. */
  private readonly shownComments = new WeakMap<vscode.CommentThread, string>();

  /** Allows adding comments to a document. */
  attach(uri: vscode.Uri, location: ReviewCommentLocation): void {
    this.locations.set(uri.toString(), location);
  }

  /** Shows exactly these threads in a document. Threads that are already shown are moved. */
  showThreads(
    uri: vscode.Uri,
    placements: readonly ThreadPlacement[],
    lines: readonly string[],
  ): void {
    const location = this.locations.get(uri.toString());
    if (!location) {
      return;
    }
    const shown = new Map([...this.threadsByUri.get(uri.toString()) ?? []]
      .map((thread) => [this.references.get(thread)?.id, thread]));
    for (const { thread: stored, startLine, endLine, outdated } of placements) {
      const existing = shown.get(stored.id);
      shown.delete(stored.id);
      const reference = { repositoryPath: location.repositoryPath, id: stored.id };
      const label = getLabel(stored, outdated);
      if (existing) {
        // Its line was tracked while editing, which is more exact than searching the code.
        if (existing.range && isAnchorAt(stored.anchor, lines, existing.range.start.line)) {
          existing.label = getLabel(stored, false);
        } else {
          setLines(existing, startLine, endLine);
          existing.label = label;
        }
        if (this.shownComments.get(existing) !== getShownState(stored)) {
          this.showComments(existing, reference, stored, true);
        }
        continue;
      }
      const thread = this.controller.createCommentThread(
        uri,
        new vscode.Range(startLine, 0, endLine, 0),
        [],
      );
      thread.label = label;
      this.registerThread(reference, thread);
      this.showComments(thread, reference, stored);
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

  /** Adds a comment of the user: a new thread, or a reply in an existing one. */
  async addComment(reply: vscode.CommentReply): Promise<void> {
    const body = reply.text.trim();
    if (!body) {
      throw new Error('Comment is empty');
    }
    const comment: WrittenComment = { author: 'You', body };

    const existing = this.references.get(reply.thread);
    if (existing) {
      await this.updateThread(
        existing,
        (thread) => ({ ...thread, comments: [...thread.comments, comment] }),
        true,
      );
      return;
    }
    const location = this.locations.get(reply.thread.uri.toString());
    if (!location) {
      throw new Error('Diff is no longer available');
    }
    const { range } = reply.thread;
    if (!range) {
      throw new Error('Comment has no lines');
    }
    const { repositoryPath, side } = location;
    const thread = await this.files.add(repositoryPath, {
      path: location.path,
      side,
      startLine: range.start.line,
      anchor: createAnchor(splitLines(location.getText()), range.start.line, range.end.line),
      comments: [comment],
    });
    const reference = { repositoryPath, id: thread.id };
    this.registerThread(reference, reply.thread);
    this.showComments(reply.thread, reference, thread);
    this.onDidChange();
  }

  startEdit(comment: vscode.Comment): void {
    const { thread: reference, index } = getShownComment(comment);
    const stored = this.files.getThreads(reference.repositoryPath)
      .find(({ id }) => id === reference.id);
    if (!stored) {
      throw new Error('Comment not found');
    }
    checkEditable(stored, index);
    // Edit in the document where the user started.
    const editedThread = this.getLiveThreads(reference)
      .find((thread) => thread.comments.includes(comment));
    if (!editedThread) {
      throw new Error('Comment not found');
    }
    const editingComment: ShownComment = {
      ...getShownComment(comment),
      body: stored.comments[index].body,
      mode: vscode.CommentMode.Editing,
      contextValue: 'editing',
    };
    editedThread.comments = editedThread.comments
      .map((entry) => entry === comment ? editingComment : entry);
  }

  async saveEdit(comment: vscode.Comment): Promise<void> {
    const { thread: reference, index } = getShownComment(comment);
    const body = (typeof comment.body === 'string' ? comment.body : comment.body.value).trim();
    if (!body) {
      throw new Error('Comment is empty');
    }
    await this.updateThread(reference, (thread) => {
      checkEditable(thread, index);
      return {
        ...thread,
        comments: thread.comments.map((entry, entryIndex) =>
          entryIndex === index ? { ...entry, body } : entry),
      };
    });
  }

  cancelEdit(comment: vscode.Comment): void {
    const { thread: reference } = getShownComment(comment);
    const stored = this.files.getThreads(reference.repositoryPath)
      .find(({ id }) => id === reference.id);
    if (!stored) {
      throw new Error('Comment not found');
    }
    this.getLiveThreads(reference)
      .forEach((thread) => this.showComments(thread, reference, stored));
  }

  /** Returns which stored thread is shown in a thread on the screen. */
  getReference(thread: vscode.CommentThread): ThreadReference {
    const reference = this.references.get(thread);
    if (!reference) {
      throw new Error('Comment not found');
    }
    return reference;
  }

  /** Copies the path of the file of a thread, to paste it in the chat with an agent. */
  async copyPath({ repositoryPath, id }: ThreadReference): Promise<void> {
    await copyRepositoryPath(repositoryPath, getCommentPath(id));
  }

  /** Marks a thread as resolved, or as not resolved. Only the user decides that. */
  async setResolved(reference: ThreadReference, resolved: boolean): Promise<void> {
    await this.updateThread(
      reference,
      ({ resolved: _, ...thread }) => resolved ? { ...thread, resolved } : thread,
      true,
    );
  }

  /** Opens a thread in the documents that show it, also when the user closed it there. */
  expand(reference: ThreadReference): void {
    for (const thread of this.getLiveThreads(reference)) {
      // VS Code does not report that the user closed it, and ignores a value that stays the same.
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    }
  }

  /**
   * Copies the path of the folder with all comments. The slash shows that it is a folder. It can be
   * used to ask an agent for the first comments, so the folder is created when it is missing.
   */
  async copyFolderPath(repositoryPath: string): Promise<void> {
    await this.files.prepareFolder(repositoryPath);
    await copyRepositoryPath(repositoryPath, `${commentFolder}/`);
  }

  /** Removes a thread, because the user is done with it. */
  async delete(thread: vscode.CommentThread): Promise<void> {
    const { repositoryPath, id } = this.getReference(thread);
    await this.remove(repositoryPath, [id]);
  }

  /** Removes threads with their files. */
  async remove(repositoryPath: string, ids: readonly string[]): Promise<void> {
    try {
      await this.files.remove(repositoryPath, ids);
    } finally {
      // When this fails halfway, some threads are gone and others are not.
      const left = new Set(this.files.getThreads(repositoryPath).map(({ id }) => id));
      ids.filter((id) => !left.has(id))
        .flatMap((id) => this.getLiveThreads({ repositoryPath, id }))
        .forEach((thread) => this.disposeThread(thread));
      this.onDidChange();
    }
  }

  /** Puts back the threads that were removed last. */
  async undoRemove(repositoryPath: string): Promise<void> {
    try {
      await this.files.undoRemove(repositoryPath);
    } finally {
      this.onDidChange();
    }
  }

  /** Removed threads can then no longer be put back. */
  async forgetRemoved(repositoryPath: string): Promise<void> {
    await this.files.forgetRemoved(repositoryPath);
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

  /** Changes the thread that is in the file now, and shows it in every document. */
  private async updateThread(
    reference: ThreadReference,
    change: (thread: CommentThread) => CommentFile,
    keepEditing = false,
  ): Promise<void> {
    const stored = await this.files.update(reference.repositoryPath, reference.id, change);
    this.getLiveThreads(reference)
      .forEach((thread) => this.showComments(thread, reference, stored, keepEditing));
    this.onDidChange();
  }

  /**
   * Shows the stored comments in a thread, and whether it is resolved.
   *
   * @param keepEditing Whether to leave a comment alone that the user is editing.
   */
  private showComments(
    thread: vscode.CommentThread,
    reference: ThreadReference,
    stored: CommentThread,
    keepEditing = false,
  ): void {
    const { comments, resolved = false } = stored;
    const editing = keepEditing
      ? thread.comments.find(({ mode }) => mode === vscode.CommentMode.Editing)
      : undefined;
    const editableIndex = getLastUserCommentIndex(comments);
    thread.comments = comments.map(({ author, body }, index): vscode.Comment => {
      if (editing && index === editableIndex && getShownComment(editing).index === index) {
        return editing;
      }
      const shown: ShownComment = {
        thread: reference,
        index,
        // Agents write Markdown. The user sees exactly what they typed.
        body: author === 'Agent' ? new vscode.MarkdownString(body) : body,
        author: { name: author, iconPath: this.getAuthorIcon(author) },
        mode: vscode.CommentMode.Preview,
        contextValue: index === editableIndex ? 'editable' : undefined,
      };
      return shown;
    });
    const state = resolved
      ? vscode.CommentThreadState.Resolved
      : vscode.CommentThreadState.Unresolved;
    if (thread.state !== state) {
      // A resolved thread stays out of the way, but only closes when that changes.
      thread.collapsibleState = resolved
        ? vscode.CommentThreadCollapsibleState.Collapsed
        : vscode.CommentThreadCollapsibleState.Expanded;
    }
    thread.state = state;
    thread.contextValue = resolved ? 'resolved' : 'unresolved';
    this.shownComments.set(thread, getShownState(stored));
  }

  /** The view shows the same icons, see review.css. */
  private getAuthorIcon(author: CommentAuthor): vscode.Uri {
    return vscode.Uri.joinPath(this.extensionUri, 'media', `author-${author.toLowerCase()}.svg`);
  }

  private getLiveThreads(reference: ThreadReference): vscode.CommentThread[] {
    return [...this.threadsByReference.get(getReferenceKey(reference)) ?? []];
  }

  private registerThread(reference: ThreadReference, thread: vscode.CommentThread): void {
    this.references.set(thread, reference);
    addToSet(this.threadsByReference, getReferenceKey(reference), thread);
    addToSet(this.threadsByUri, thread.uri.toString(), thread);
  }

  private disposeThread(thread: vscode.CommentThread): void {
    const reference = this.references.get(thread);
    if (reference) {
      removeFromSet(this.threadsByReference, getReferenceKey(reference), thread);
    }
    removeFromSet(this.threadsByUri, thread.uri.toString(), thread);
    thread.dispose();
  }
}

/**
 * Copies a path in a repository, as an agent in the open folder needs it. It is inline code in
 * Markdown, so that it stands out from the text around it in a chat.
 */
async function copyRepositoryPath(repositoryPath: string, relativePath: string): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  // An agent looks for a relative path in the folder that is open.
  const isRepositoryOpen = folders.length === 1
    && path.relative(folders[0].uri.fsPath, repositoryPath) === '';
  const shownPath = isRepositoryOpen ? relativePath : path.join(repositoryPath, relativePath);
  await vscode.env.clipboard.writeText(`\`${shownPath}\``);
}

function getShownComment(comment: vscode.Comment): ShownComment {
  if (!('thread' in comment && 'index' in comment)) {
    throw new Error('Comment not found');
  }
  return comment as ShownComment;
}

/** An agent can have changed the file since the comment was shown. */
function checkEditable({ comments }: CommentThread, index: number): void {
  if (getLastUserCommentIndex(comments) !== index) {
    throw new Error('You can only edit your latest comment');
  }
}

function getReferenceKey({ repositoryPath, id }: ThreadReference): string {
  return JSON.stringify([repositoryPath, id]);
}

function setLines(thread: vscode.CommentThread, startLine: number, endLine: number): void {
  if (thread.range?.start.line !== startLine || thread.range.end.line !== endLine) {
    thread.range = new vscode.Range(startLine, 0, endLine, 0);
  }
}

function getShownState({ comments, resolved }: CommentThread): string {
  return JSON.stringify([comments, resolved]);
}

/** Without a label, VS Code names who wrote in the thread. */
function getLabel(thread: CommentThread, outdated: boolean): string | undefined {
  return [thread.title, outdated && getOutdatedLabel(thread)].filter(Boolean).join(' · ') || undefined;
}

function getOutdatedLabel({ anchor }: CommentThread): string {
  const lines = anchor.lines.map((line) => line.trim()).filter(Boolean);
  const original = lines.length > 1 ? `${lines[0]} …` : lines[0];
  return original ? `Outdated. Was: ${original}` : 'Outdated';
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
