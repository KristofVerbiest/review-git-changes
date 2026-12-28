import { mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  formatCommentFile,
  parseCommentFile,
  type CommentFile,
  type CommentThread,
} from '../core/commentFile';
import { extensionFolder, ignoreMissing } from './viewConfigFiles';

/**
 * The folder with a file for each comment thread. It is the only place where threads are stored.
 * It has a folder for each branch, so that an agent can be given only the comments of a branch.
 */
export const commentFolder = `${extensionFolder}/comments`;
export const commentExtension = '.md';

/** Makes Git ignore the folder that it is in, including itself. */
const ignoreFile = '.gitignore';
const ignoreText = '*\n';

interface LoadedComments {
  readonly threads: readonly CommentThread[];
  /** Files that are not understood, with their path in the repository. */
  readonly unreadable: readonly string[];
}

/** A file that was removed, exactly as it was. */
interface RemovedFile {
  readonly id: string;
  readonly content: Buffer;
}

/**
 * The comment threads of repositories. People and agents can change the files too, so a file is
 * read again just before it is changed. The ID of a thread is the path of its file in the folder
 * with comments, such as `feature-cart/cart.ts-17`. Files directly in that folder count too, because
 * version 0.5.5 and older created them there. The file says what the branch is, not the folder.
 */
export class CommentFiles {
  private readonly loaded = new Map<string, LoadedComments>();
  /** What each removal deleted, with the last one at the end. Only kept in memory. */
  private readonly removals = new Map<string, readonly (readonly RemovedFile[])[]>();
  /** Reads and writes are done one by one, so that an old result cannot replace a newer one. */
  private queue: Promise<unknown> = Promise.resolve();

  /** Returns all threads in a repository, as they were last loaded or changed. */
  getThreads(repositoryPath: string): readonly CommentThread[] {
    return this.loaded.get(repositoryPath)?.threads ?? [];
  }

  getUnreadable(repositoryPath: string): readonly string[] {
    return this.loaded.get(repositoryPath)?.unreadable ?? [];
  }

  /** Returns the threads that {@link undoRemove} puts back. */
  getLastRemoved(repositoryPath: string): readonly string[] {
    return this.removals.get(repositoryPath)?.at(-1)?.map(({ id }) => id) ?? [];
  }

  /** Reads the files again, and returns whether anything changed. */
  load(repositoryPath: string): Promise<boolean> {
    return this.enqueue(async () => {
      const previous = this.loaded.get(repositoryPath);
      const loaded = await readComments(repositoryPath);
      this.loaded.set(repositoryPath, loaded);
      return JSON.stringify(previous) !== JSON.stringify(loaded);
    });
  }

  /** Creates the file of a new thread. */
  add(repositoryPath: string, file: CommentFile): Promise<CommentThread> {
    return this.enqueue(async () => {
      const id = await createFile(repositoryPath, getNewId(file), formatCommentFile(file));
      const thread = { ...file, id };
      this.replace(repositoryPath, [id], [thread]);
      return thread;
    });
  }

  /** Changes what is in the file of a thread now. Rejects when that is gone or not understood. */
  update(
    repositoryPath: string,
    id: string,
    change: (thread: CommentThread) => CommentFile,
  ): Promise<CommentThread> {
    return this.enqueue(async () => {
      const filePath = getFilePath(repositoryPath, id);
      const text = await ignoreMissing(readFile(filePath, 'utf8'));
      if (text === undefined) {
        throw new Error('Comment not found');
      }
      const current = parseCommentFile(text);
      if (!current) {
        throw new Error(`Cannot read "${getCommentPath(id)}"`);
      }
      const thread = { ...change({ ...current, id }), id };
      await writeFile(filePath, formatCommentFile(thread));
      this.replace(repositoryPath, [id], [thread]);
      return thread;
    });
  }

  /**
   * Deletes the files of threads, and the folders when nothing is left in them. This can be undone
   * with {@link undoRemove}.
   */
  remove(repositoryPath: string, ids: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
      const removed: RemovedFile[] = [];
      try {
        for (const id of ids) {
          const filePath = getFilePath(repositoryPath, id);
          const content = await ignoreMissing(readFile(filePath));
          await rm(filePath, { force: true });
          this.replace(repositoryPath, [id], []);
          if (content) {
            removed.push({ id, content });
          }
        }
      } finally {
        // When one file cannot be deleted, the ones before it can still be put back.
        if (removed.length > 0) {
          const removals = this.removals.get(repositoryPath) ?? [];
          this.removals.set(repositoryPath, [...removals, removed]);
        }
      }
      await removeEmptyFolders(repositoryPath, ids);
    });
  }

  /**
   * Puts back the files that were removed last, as they were. A file gets another name when there
   * is a new one with its name. Does nothing when there is nothing to undo.
   */
  undoRemove(repositoryPath: string): Promise<void> {
    return this.enqueue(async () => {
      const removals = this.removals.get(repositoryPath) ?? [];
      const files = [...removals.at(-1) ?? []];
      try {
        while (files.length > 0) {
          await createFile(repositoryPath, files[0].id, files[0].content);
          files.shift();
        }
      } finally {
        // When a file cannot be written, it can be tried again.
        this.removals.set(
          repositoryPath,
          [...removals.slice(0, -1), ...files.length > 0 ? [files] : []],
        );
        this.loaded.set(repositoryPath, await readComments(repositoryPath));
      }
    });
  }

  /** Forgets everything that {@link undoRemove} could put back. */
  forgetRemoved(repositoryPath: string): Promise<void> {
    return this.enqueue(async () => {
      this.removals.delete(repositoryPath);
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private replace(
    repositoryPath: string,
    ids: readonly string[],
    threads: readonly CommentThread[],
  ): void {
    const others = this.getThreads(repositoryPath).filter(({ id }) => !ids.includes(id));
    this.loaded.set(repositoryPath, {
      threads: [...others, ...threads].sort((left, right) => compareNames(left.id, right.id)),
      unreadable: this.getUnreadable(repositoryPath),
    });
  }
}

/** Returns the path of the file of a thread in its repository, with forward slashes. */
export function getCommentPath(id: string): string {
  return `${commentFolder}/${id}${commentExtension}`;
}

/** Returns the path in the repository of the folder of a branch, or of the file if it is in none. */
export function getBranchPath(id: string): string {
  const folder = path.posix.dirname(id);
  return folder === '.' ? getCommentPath(id) : `${commentFolder}/${folder}`;
}

/**
 * Returns the paths in the repository to give to an agent for some threads. That is the folder of a
 * branch when all threads in it are included, and otherwise the file of each thread.
 */
export function getPathsForAgent(
  included: readonly CommentThread[],
  all: readonly CommentThread[],
): string[] {
  const includedIds = new Set(included.map(({ id }) => id));
  const partialFolders = new Set(
    all.filter(({ id }) => !includedIds.has(id)).map(({ id }) => path.posix.dirname(id)),
  );
  return [...new Set(included.map(({ id }) => {
    return partialFolders.has(path.posix.dirname(id)) ? getCommentPath(id) : getBranchPath(id);
  }))];
}

async function readComments(repositoryPath: string): Promise<LoadedComments> {
  const threads: CommentThread[] = [];
  const unreadable: string[] = [];
  const ids: string[] = [];
  const folders = [''];
  for (const folder of folders) {
    const folderPath = path.posix.join(commentFolder, folder);
    try {
      const entries = await ignoreMissing(
        readdir(path.join(repositoryPath, folderPath), { withFileTypes: true }),
      ) ?? [];
      for (const entry of entries) {
        if (entry.isDirectory()) {
          // There are no folders in the folder of a branch.
          folders.push(...folder ? [] : [entry.name]);
        } else if (entry.name.endsWith(commentExtension)) {
          ids.push(path.posix.join(folder, entry.name.slice(0, -commentExtension.length)));
        }
      }
    } catch {
      unreadable.push(folderPath);
    }
  }
  for (const id of ids.sort(compareNames)) {
    // A file that was deleted in the meantime is left out.
    const text = await ignoreMissing(readFile(getFilePath(repositoryPath, id), 'utf8'))
      .catch(() => '');
    const file = text === undefined ? undefined : parseCommentFile(text);
    if (file) {
      threads.push({ ...file, id });
    } else if (text !== undefined) {
      unreadable.push(getCommentPath(id));
    }
  }
  return { threads, unreadable };
}

/** Creates a comment file, and returns its ID: the given one, with a number when that is taken. */
async function createFile(
  repositoryPath: string,
  wantedId: string,
  content: string | Buffer,
): Promise<string> {
  await createFolder(repositoryPath);
  await mkdir(path.dirname(getFilePath(repositoryPath, wantedId)), { recursive: true });
  for (let number = 1; ; number++) {
    const id = number === 1 ? wantedId : `${wantedId}-${number}`;
    try {
      await writeFile(getFilePath(repositoryPath, id), content, { flag: 'wx' });
      return id;
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) {
        throw error;
      }
    }
  }
}

async function createFolder(repositoryPath: string): Promise<void> {
  const folder = path.join(repositoryPath, commentFolder);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(path.join(folder, ignoreFile), ignoreText, { flag: 'wx' });
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) {
      throw error;
    }
  }
}

/** Failing to clean up is not a problem: Git ignores the folder. */
async function removeEmptyFolders(repositoryPath: string, ids: readonly string[]): Promise<void> {
  for (const branchFolder of new Set(ids.map((id) => path.posix.dirname(id)))) {
    if (branchFolder !== '.') {
      // This fails when something is left in it, which is what should happen.
      await rmdir(path.join(repositoryPath, commentFolder, branchFolder)).catch(() => undefined);
    }
  }
  const folder = path.join(repositoryPath, commentFolder);
  const ignorePath = path.join(folder, ignoreFile);
  try {
    const isEmpty = (await readdir(folder)).every((name) => name === ignoreFile);
    if (isEmpty && await readFile(ignorePath, 'utf8') === ignoreText) {
      await rm(ignorePath);
      await rmdir(folder);
      // This fails when there are view configs, which is what should happen.
      await rmdir(path.dirname(folder));
    }
  } catch {
    // Nothing to do.
  }
}

/** Returns an ID that says what the comment is about, such as `feature-cart/cart.ts-17`. */
function getNewId({ branch, path: commentedPath, startLine }: CommentFile): string {
  const name = toFileName(path.posix.basename(commentedPath));
  return `${getBranchFolder(branch)}/${name}-${startLine + 1}`;
}

/**
 * Returns the folder for the comments on a branch. Different branches can get the same one, which
 * is not a problem because each file says what its branch is.
 */
function getBranchFolder(branch: string | undefined): string {
  if (branch === undefined) {
    return 'no-branch';
  }
  const name = toFileName(branch.replace(/^refs\/remotes\//, '')).replace(/\.+$/, '');
  // Windows does not allow these names.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `branch-${name}` : name;
}

/** Without spaces, a path is easy to paste in a chat or a terminal. */
function toFileName(text: string): string {
  return text.replace(/[\s<>:"/\\|?*\u0000-\u001f]+/g, '-').slice(0, 100);
}

function getFilePath(repositoryPath: string, id: string): string {
  return path.join(repositoryPath, getCommentPath(id));
}

function compareNames(left: string, right: string): number {
  return left.localeCompare(right, 'en', { numeric: true });
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}
