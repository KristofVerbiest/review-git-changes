import { getEndLine, getTitle, type CommentThread } from '../core/commentFile';
import type { FileChange } from '../git/comparison';
import type { ThreadPlacement } from './threadPlacement';

/** A comment thread as a row in the view. */
export interface ThreadRow {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  /** The first commented line, counted from 1. */
  readonly line: number;
  readonly resolved: boolean;
  readonly outdated: boolean;
  /** True when an agent wrote last in a thread where the user wrote too. */
  readonly hasReply: boolean;
}

export interface ThreadList {
  /** The threads on files in the tree, from top to bottom. */
  readonly byFile: ReadonlyMap<FileChange, readonly ThreadPlacement[]>;
  /** All other threads, in the order of their files. */
  readonly others: readonly ThreadPlacement[];
}

/**
 * Decides at which file each thread is listed. Every thread is listed exactly once, so that the list
 * matches the count, also when its file has both staged and unstaged changes.
 *
 * @param files The files in the tree.
 */
export function listThreads(
  threads: readonly CommentThread[],
  placements: ReadonlyMap<FileChange, readonly ThreadPlacement[]>,
  files: readonly FileChange[],
): ThreadList {
  const placed = new Map<string, { change: FileChange; placement: ThreadPlacement }>();
  for (const [change, changePlacements] of placements) {
    for (const placement of changePlacements) {
      // The staged version is the older one.
      if (placed.get(placement.thread.id)?.change.stagingState !== 'unstaged') {
        placed.set(placement.thread.id, { change, placement });
      }
    }
  }

  const treeFiles = new Set(files);
  const byFile = new Map<FileChange, ThreadPlacement[]>();
  const others: ThreadPlacement[] = [];
  for (const thread of threads) {
    const { change, placement } = placed.get(thread.id) ?? {};
    if (change && placement && treeFiles.has(change)) {
      byFile.set(change, [...byFile.get(change) ?? [], placement]);
    } else {
      // Nothing is known about its file while that is loading, or without a review.
      others.push(placement
        ?? { thread, startLine: thread.startLine, endLine: getEndLine(thread), outdated: false });
    }
  }
  byFile.forEach((changePlacements) => changePlacements.sort(byLine));
  others.sort((left, right) =>
    left.thread.path.localeCompare(right.thread.path) || byLine(left, right));
  return { byFile, others };
}

export function toThreadRow({ thread, startLine, outdated }: ThreadPlacement): ThreadRow {
  const { comments } = thread;
  return {
    id: thread.id,
    title: getTitle(thread),
    path: thread.path,
    line: startLine + 1,
    resolved: thread.resolved === true,
    outdated,
    hasReply: comments.at(-1)?.author === 'Agent' && comments.some(({ author }) => author === 'You'),
  };
}

function byLine(left: ThreadPlacement, right: ThreadPlacement): number {
  return left.startLine - right.startLine;
}
