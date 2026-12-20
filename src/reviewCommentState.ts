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

export function getReviewCommentsStorageKey(reviewStorageKey: string): string {
  return `review-comments:${reviewStorageKey}`;
}

export function getUnresolvedReviewCommentCount(
  threads: readonly StoredReviewCommentThread[],
  filePath: string,
  layer?: string,
): number {
  return threads.filter((thread) =>
    thread.path === filePath
    && thread.layer === layer
    && !thread.resolved
    && thread.comments.length > 0,
  ).length;
}
