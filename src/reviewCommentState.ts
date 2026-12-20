export interface StoredReviewComment {
  readonly body: string;
  readonly author: string;
  readonly timestamp: number;
}

export interface StoredReviewCommentThread {
  readonly id: string;
  readonly path: string;
  readonly layer?: string;
  readonly side: 'before' | 'after';
  readonly startLine: number;
  readonly endLine: number;
  readonly resolved: boolean;
  readonly comments: readonly StoredReviewComment[];
}

export function getLastUserCommentIndex(
  comments: readonly StoredReviewComment[],
): number {
  for (let index = comments.length - 1; index >= 0; index--) {
    if (comments[index].author === 'You') {
      return index;
    }
  }
  return -1;
}

export function findStoredCommentIndex(
  comments: readonly StoredReviewComment[],
  author: string,
  timestamp: number | undefined,
  body: string,
): number | undefined {
  let matches = comments
    .map((comment, index) => ({ comment, index }))
    .filter(({ comment }) => comment.author === author);

  if (timestamp !== undefined) {
    const timestampMatches = matches.filter(({ comment }) => comment.timestamp === timestamp);
    if (timestampMatches.length === 1) {
      return timestampMatches[0].index;
    }
    if (timestampMatches.length > 1) {
      matches = timestampMatches;
    }
  }

  const bodyMatches = matches.filter(({ comment }) => comment.body === body);
  return bodyMatches.length === 1 ? bodyMatches[0].index : undefined;
}

export function appendReviewComment(
  thread: StoredReviewCommentThread,
  comment: StoredReviewComment,
): StoredReviewCommentThread {
  return {
    ...thread,
    resolved: false,
    comments: [...thread.comments, comment],
  };
}

export function removeReviewCommentThread(
  threads: readonly StoredReviewCommentThread[],
  threadId: string,
): StoredReviewCommentThread[] {
  const updatedThreads = threads.filter((thread) => thread.id !== threadId);
  if (updatedThreads.length === threads.length) {
    throw new Error('This comment discussion is no longer available.');
  }
  return updatedThreads;
}

export function getReviewCommentsStorageKey(reviewStorageKey: string): string {
  return `review-comments:${reviewStorageKey}`;
}

export function getUnresolvedReviewCommentCount(
  threads: readonly StoredReviewCommentThread[],
  filePath: string,
  layer?: string,
): number {
  return getReviewCommentCounts(threads, filePath, layer).unresolved;
}

export function getReviewCommentCounts(
  threads: readonly StoredReviewCommentThread[],
  filePath: string,
  layer?: string,
): { readonly unresolved: number; readonly resolved: number } {
  return threads.reduce(
    (counts, thread) => {
      if (thread.path !== filePath || thread.layer !== layer || thread.comments.length === 0) {
        return counts;
      }
      if (thread.resolved) {
        counts.resolved++;
      } else {
        counts.unresolved++;
      }
      return counts;
    },
    { unresolved: 0, resolved: 0 },
  );
}
