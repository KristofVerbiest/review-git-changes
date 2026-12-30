import type { CommentThread } from '../core/commentFile';

/** A line about comments, to show above the changed files. */
export interface CommentLine {
  readonly text: string;
  /** Says more when pointing at the line. */
  readonly details?: string;
}

/** Counts the comments. Returns undefined when there are none. */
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

/** Says that the comments may be about another review than the one that is shown. */
export function describeSwitch(): CommentLine {
  return {
    text: 'May be about another branch.',
    details: 'You switched to another branch while there were comments, so they may be out of context.',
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
