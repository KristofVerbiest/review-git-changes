import path from 'node:path';
import * as vscode from 'vscode';
import {
  getLastUserCommentIndex,
  type CommentThread,
  type WrittenComment,
} from '../core/commentFile';
import { createAnchor, isAnchorAt, moveLine, splitLines, type TextEdit } from '../core/threadAnchor';
import type { ThreadPlacement } from '../review/threadPlacement';
import {
  getCommentPath,
  getPathsForAgent,
  getThreadFolder,
  type CommentFiles,
} from '../storage/commentFiles';

/** Which stored thread is meant. An ID is only unique in its repository. */
interface ThreadReference {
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
  readonly branch?: string;
  readonly path: string;
  readonly side: 'before' | 'after';
  /** Returns the current text, including edits that are not saved yet. */
  getText(): string;
}

export class ReviewCommentController implements vscode.Disposable {
  constructor(
    private readonly files: CommentFiles,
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
  private readonly references = new WeakMap<vscode.CommentThread, ThreadReference>();
  /** The same thread can be shown in several documents. */
  private readonly threadsByReference = new Map<string, Set<vscode.CommentThread>>();
  /** The stored comments that each thread shows, to notice when they change. */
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
      const label = outdated ? getOutdatedLabel(stored) : undefined;
      if (existing) {
        // Its line was tracked while editing, which is more exact than searching the code.
        if (existing.range && isAnchorAt(stored.anchor, lines, existing.range.start.line)) {
          existing.label = undefined;
        } else {
          setLines(existing, startLine, endLine);
          existing.label = label;
        }
        if (this.shownComments.get(existing) !== JSON.stringify(stored.comments)) {
          this.showComments(existing, reference, stored.comments, true);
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
      this.registerThread(reference, thread);
      this.showComments(thread, reference, stored.comments);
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
      await this.updateThread(existing, ({ comments }) => [...comments, comment], true);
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
    const { repositoryPath, branch, side } = location;
    const thread = await this.files.add(repositoryPath, {
      path: location.path,
      branch,
      side,
      startLine: range.start.line,
      anchor: createAnchor(splitLines(location.getText()), range.start.line, range.end.line),
      comments: [comment],
    });
    const reference = { repositoryPath, id: thread.id };
    this.registerThread(reference, reply.thread);
    this.showComments(reply.thread, reference, thread.comments);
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
      return thread.comments.map((entry, entryIndex) =>
        entryIndex === index ? { ...entry, body } : entry);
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
      .forEach((thread) => this.showComments(thread, reference, stored.comments));
  }

  /** Copies the path of the file of a thread, to paste it in the chat with an agent. */
  async copyPath(thread: vscode.CommentThread): Promise<void> {
    const reference = this.references.get(thread);
    if (!reference) {
      throw new Error('Comment not found');
    }
    await copyRepositoryPaths(reference.repositoryPath, [getCommentPath(reference.id)]);
  }

  /** Copies where some threads are, but not those of others. Usually that is one folder. */
  async copyPaths(repositoryPath: string, threads: readonly CommentThread[]): Promise<void> {
    const all = this.files.getThreads(repositoryPath);
    await copyRepositoryPaths(repositoryPath, getPathsForAgent(threads, all));
  }

  /** Shows where the files of threads are, so that the user can look at them and delete them. */
  async showFiles(repositoryPath: string, threads: readonly CommentThread[]): Promise<void> {
    if (threads.length > 0) {
      const relativePath = getThreadFolder(threads[0].id);
      await revealPath(vscode.Uri.file(path.join(repositoryPath, relativePath)));
    }
  }

  /** Removes a thread, because the user is done with it. */
  async delete(thread: vscode.CommentThread): Promise<void> {
    const reference = this.references.get(thread);
    if (!reference) {
      throw new Error('Comment not found');
    }
    await this.remove(reference.repositoryPath, [reference.id]);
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

  /** Changes the comments that are in the file now, and shows them in every document. */
  private async updateThread(
    reference: ThreadReference,
    change: (thread: CommentThread) => readonly WrittenComment[],
    keepEditing = false,
  ): Promise<void> {
    const { comments } = await this.files.update(
      reference.repositoryPath,
      reference.id,
      (thread) => ({ ...thread, comments: change(thread) }),
    );
    this.getLiveThreads(reference)
      .forEach((thread) => this.showComments(thread, reference, comments, keepEditing));
    this.onDidChange();
  }

  /**
   * Shows the stored comments in a thread.
   *
   * @param keepEditing Whether to leave a comment alone that the user is editing.
   */
  private showComments(
    thread: vscode.CommentThread,
    reference: ThreadReference,
    comments: readonly WrittenComment[],
    keepEditing = false,
  ): void {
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
        author: { name: author },
        mode: vscode.CommentMode.Preview,
        contextValue: index === editableIndex ? 'editable' : undefined,
      };
      return shown;
    });
    thread.state = vscode.CommentThreadState.Unresolved;
    this.shownComments.set(thread, JSON.stringify(comments));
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

/** Shows a file or folder in the Explorer, or in the file manager when the Explorer cannot. */
async function revealPath(uri: vscode.Uri): Promise<void> {
  // The Explorer does nothing for what it does not list, and Git ignores the comments.
  const isListed = vscode.workspace.getWorkspaceFolder(uri) !== undefined
    && !vscode.workspace.getConfiguration('explorer', uri).get<boolean>('excludeGitIgnore');
  await vscode.commands.executeCommand(isListed ? 'revealInExplorer' : 'revealFileInOS', uri);
}

/** Copies paths in a repository, each on its own line, as an agent in the open folder needs them. */
async function copyRepositoryPaths(
  repositoryPath: string,
  relativePaths: readonly string[],
): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  // An agent looks for a relative path in the folder that is open.
  const isRepositoryOpen = folders.length === 1
    && path.relative(folders[0].uri.fsPath, repositoryPath) === '';
  await vscode.env.clipboard.writeText(
    relativePaths
      .map((relativePath) =>
        isRepositoryOpen ? relativePath : path.join(repositoryPath, relativePath))
      .join('\n'),
  );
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
