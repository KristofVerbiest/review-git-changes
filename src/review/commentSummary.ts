import type { CommentThread } from '../core/commentFile';
import { getBranchName } from '../git/branchBase';
import type { CommentBranches } from './threadPlacement';

/** A line about comments, to show above the changed files. */
export interface CommentLine {
  readonly text: string;
  /** Says more when pointing at the line. */
  readonly details?: string;
}

/** Which comments: those of the review that is shown, or all others in the repository. */
export type CommentScope = 'review' | 'others';

/**
 * Divides threads into those of a review and all others.
 *
 * @param shownIds The threads that are shown in the review. One of another branch can be shown too.
 */
export function divideThreads(
  threads: readonly CommentThread[],
  branches: CommentBranches,
  shownIds: ReadonlySet<string>,
): Record<CommentScope, readonly CommentThread[]> {
  const isInReview = ({ id, branch }: CommentThread): boolean =>
    branches.has(branch) || shownIds.has(id);
  return {
    review: threads.filter(isInReview),
    others: threads.filter((thread) => !isInReview(thread)),
  };
}

/** Counts the comments of a review. Returns undefined when there are none. */
export function describeReviewComments(threads: readonly CommentThread[]): CommentLine | undefined {
  if (threads.length === 0) {
    return undefined;
  }
  const answered = threads.filter(({ comments }) => comments.at(-1)?.author === 'Agent').length;
  const text = countComments(threads.length);
  return {
    text: answered > 0 ? `${text}, ${answered} answered` : text,
    details: 'Show in the Comments panel',
  };
}

/** Counts the comments that are not in the review. Returns undefined when there are none. */
export function describeOtherComments(threads: readonly CommentThread[]): CommentLine | undefined {
  if (threads.length === 0) {
    return undefined;
  }
  const counts = new Map<string, number>();
  for (const { branch } of threads) {
    const name = branch === undefined ? 'Without a branch' : getBranchName(branch);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return {
    text: `${countComments(threads.length)} on other branches`,
    details: [...[...counts].map(([name, count]) => `${name}: ${count}`), 'Show the files'].join('\n'),
  };
}

/** Says what can be undone. The IDs are those of the threads that were deleted last. */
export function describeDeleted(ids: readonly string[]): CommentLine | undefined {
  return ids.length === 0
    ? undefined
    : { text: `${countComments(ids.length)} deleted.`, details: ids.join('\n') };
}

function countComments(count: number): string {
  return count === 1 ? '1 comment' : `${count} comments`;
}
