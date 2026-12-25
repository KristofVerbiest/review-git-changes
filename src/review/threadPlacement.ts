import { locateAnchor, splitLines } from '../core/threadAnchor';
import type { FileChange } from '../git/comparison';
import { decodeText } from '../core/diffContent';
import type { FileContents } from '../git/fileContents';
import type { StoredReviewCommentThread } from '../core/reviewCommentState';

type LoadedFile = FileChange & FileContents;

/** Where a comment thread is shown now. This is never stored. */
export interface ThreadPlacement {
  readonly thread: StoredReviewCommentThread;
  readonly startLine: number;
  readonly endLine: number;
  /** True when the commented code no longer exists. */
  readonly outdated: boolean;
}

export function isThreadOnFile(
  thread: StoredReviewCommentThread,
  file: Pick<FileChange, 'path' | 'previousPath' | 'stagedPath' | 'status'>,
): boolean {
  return thread.path === file.path
    || (file.status === 'renamed'
      && (thread.path === file.previousPath || thread.path === file.stagedPath));
}

/**
 * Places threads in the files of a review. A file can be listed twice, with staged and
 * unstaged changes. A thread is placed in each one that has the commented code, or in
 * one of them as outdated when none does.
 */
export function placeThreads(
  threads: readonly StoredReviewCommentThread[],
  files: readonly LoadedFile[],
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
    const candidates = files
      .filter((file) => isThreadOnFile(thread, file))
      .map((file) => ({ file, placement: placeThread(thread, file, getLines) }));
    const current = candidates.filter(({ placement }) => !placement.outdated);
    const fallback = candidates.find(({ file }) => file.stagingState === thread.stagingState) ?? candidates[0];
    for (const { file, placement } of current.length > 0 || !fallback ? current : [fallback]) {
      placements.set(file, [...(placements.get(file) ?? []), placement]);
    }
  }
  return placements;
}

function placeThread(
  thread: StoredReviewCommentThread,
  file: LoadedFile,
  getLines: (content: Buffer | undefined) => readonly string[],
): ThreadPlacement {
  if (file.problem) {
    // The file cannot be read, so nothing is known about its code.
    return { thread, startLine: thread.startLine, endLine: thread.endLine, outdated: false };
  }
  const lines = getLines(thread.side === 'before' ? file.beforeContent : file.afterContent);
  if (!thread.anchor) {
    // Comments from before version 0.3.0 may only have line numbers.
    const lastLine = lines.length - 1;
    return {
      thread,
      startLine: Math.min(thread.startLine, lastLine),
      endLine: Math.min(thread.endLine, lastLine),
      outdated: false,
    };
  }
  const { startLine, endLine, found } = locateAnchor(thread.anchor, lines, thread.startLine);
  return { thread, startLine, endLine, outdated: !found };
}
