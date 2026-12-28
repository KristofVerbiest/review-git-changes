import { getEndLine, type CommentThread } from '../core/commentFile';
import { locateAnchor, splitLines } from '../core/threadAnchor';
import type { FileChange } from '../git/comparison';
import { decodeText } from '../core/diffContent';
import type { FileContents } from '../git/fileContents';

type LoadedFile = FileChange & FileContents & {
  /** True when nothing is known about the code of the file. */
  readonly isUnknown?: boolean;
};

/** The branches whose comments belong to a review. Undefined stands for comments without a branch. */
export type CommentBranches = ReadonlySet<string | undefined>;

/** Where a comment thread is shown now. This is never stored. */
export interface ThreadPlacement {
  readonly thread: CommentThread;
  readonly startLine: number;
  readonly endLine: number;
  /** True when the commented code no longer exists. */
  readonly outdated: boolean;
}

export function isThreadOnFile(
  thread: CommentThread,
  file: Pick<FileChange, 'path' | 'previousPath' | 'stagedPath' | 'status'>,
): boolean {
  return thread.path === file.path
    || (file.status === 'renamed'
      && (thread.path === file.previousPath || thread.path === file.stagedPath));
}

/**
 * Places threads in the files of a review. A file can be listed twice, with staged and
 * unstaged changes. A thread is placed in each one that has the commented code. When none does,
 * it is placed in one of them as outdated, but only if it belongs to the branch of the review.
 */
export function placeThreads(
  threads: readonly CommentThread[],
  files: readonly LoadedFile[],
  branches: CommentBranches,
): Map<FileChange, ThreadPlacement[]> {
  const linesByContent = new Map<Buffer | undefined, readonly string[]>();
  const getLines = (content: Buffer | undefined): readonly string[] => {
    let lines = linesByContent.get(content);
    if (!lines) {
      lines = splitLines(decodeText(content) ?? '');
      linesByContent.set(content, lines);
    }
    return lines;
  };

  const placements = new Map<FileChange, ThreadPlacement[]>();
  for (const thread of threads) {
    const isOwn = branches.has(thread.branch);
    const candidates = files
      .filter((file) => isThreadOnFile(thread, file) && (isOwn || !isUnknown(file)))
      .map((file) => ({ file, placement: placeThread(thread, file, getLines) }));
    let shown = candidates.filter(({ placement }) => !placement.outdated);
    if (shown.length === 0 && isOwn && candidates.length > 0) {
      // The staged version is the older one.
      shown = [candidates.find(({ file }) => file.stagingState !== 'staged') ?? candidates[0]];
    }
    for (const { file, placement } of shown) {
      placements.set(file, [...(placements.get(file) ?? []), placement]);
    }
  }
  return placements;
}

function placeThread(
  thread: CommentThread,
  file: LoadedFile,
  getLines: (content: Buffer | undefined) => readonly string[],
): ThreadPlacement {
  if (isUnknown(file)) {
    return { thread, startLine: thread.startLine, endLine: getEndLine(thread), outdated: false };
  }
  const lines = getLines(thread.side === 'before' ? file.beforeContent : file.afterContent);
  const { startLine, endLine, found } = locateAnchor(thread.anchor, lines, thread.startLine);
  return { thread, startLine, endLine, outdated: !found };
}

function isUnknown(file: LoadedFile): boolean {
  return file.problem !== undefined || file.isUnknown === true;
}
