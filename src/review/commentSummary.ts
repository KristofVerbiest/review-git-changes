import type { CommentThread } from '../core/commentFile';

/** A line about comments, to show above the changed files. */
export interface CommentLine {
  readonly text: string;
  /** Says more when pointing at the line. */
  readonly details?: string;
}

export interface CommentCount extends CommentLine {
  /** True when there are comments to go through, which are the ones that are not resolved. */
  readonly hasUnresolved: boolean;
}

/** Counts the comments, and those that the user marked as resolved. Says nothing without comments. */
export function describeReviewComments(threads: readonly CommentThread[]): CommentCount | undefined {
  if (threads.length === 0) {
    return undefined;
  }
  const resolved = threads.filter((thread) => thread.resolved).length;
  const text = countComments(threads.length);
  return {
    text: resolved > 0 ? `${text}, ${resolved} resolved` : text,
    hasUnresolved: resolved < threads.length,
  };
}

/** Says what to do with the path of the folder with comments, after copying it. */
export function describeCopiedPath(threads: readonly CommentThread[]): string {
  const example = threads.some(({ resolved }) => !resolved)
    ? 'Respond to these comments, and fix the issues'
    : 'Review my changes, and write your comments in this folder';
  return `Path copied. Paste it in the chat with your AI agent, and say what to do. For example: "${example}".`;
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
