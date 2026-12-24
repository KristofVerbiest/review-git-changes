import type { StoredReviewCommentThread } from '../core/reviewCommentState';
import type { ReviewSource } from '../review/reviewSession';

/** The part of VS Code's Memento that is needed to store reviews. */
export interface KeyValueStore {
  keys(): readonly string[];
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

interface StoredComments {
  readonly version: number;
  readonly threads: readonly StoredReviewCommentThread[];
}

interface StoredReviewedFiles {
  readonly version: number;
  readonly files: readonly string[];
}

interface StoredBase {
  readonly version: number;
  readonly ref: string;
}

interface StoredSource {
  readonly version: number;
  readonly source: ReviewSource;
}

const formatVersion = 2;
const commentsPrefix = 'comments:';
/** Version 0.2.0 stored comments under these keys. They are no longer used, only deleted. */
const obsoleteCommentsPrefix = 'review-comments:';

/** Stores the comments and the reviewed files of each review. */
export class ReviewStorage {
  constructor(
    private readonly comments: KeyValueStore,
    private readonly reviewedFiles: KeyValueStore,
  ) {}

  getThreads(reviewKey: string): readonly StoredReviewCommentThread[] {
    return this.read<StoredComments>(this.comments, getCommentsKey(reviewKey))?.threads ?? [];
  }

  async saveThreads(
    reviewKey: string,
    threads: readonly StoredReviewCommentThread[],
  ): Promise<void> {
    const stored: StoredComments = { version: formatVersion, threads };
    await this.comments.update(getCommentsKey(reviewKey), stored);
  }

  async deleteThreads(reviewKey: string): Promise<void> {
    await this.comments.update(getCommentsKey(reviewKey), undefined);
  }

  /** Returns the comments of all reviews in this workspace, also of deleted branches. */
  getAllThreads(): readonly StoredReviewCommentThread[] {
    const threads = this.getAllCommentsKeys().flatMap((key) =>
      (key.startsWith(obsoleteCommentsPrefix)
        ? this.comments.get<readonly StoredReviewCommentThread[]>(key)
        : this.read<StoredComments>(this.comments, key)?.threads) ?? []);
    // Older versions kept the original of comments that they converted.
    return [...new Map(threads.map((thread) => [thread.id, thread])).values()];
  }

  async deleteAllThreads(): Promise<void> {
    for (const key of this.getAllCommentsKeys()) {
      await this.comments.update(key, undefined);
    }
  }

  getReviewedFiles(reviewKey: string): readonly string[] {
    return this.read<StoredReviewedFiles>(this.reviewedFiles, getReviewedKey(reviewKey))?.files
      ?? [];
  }

  async saveReviewedFiles(reviewKey: string, files: readonly string[]): Promise<void> {
    const stored: StoredReviewedFiles = { version: formatVersion, files };
    await this.reviewedFiles.update(getReviewedKey(reviewKey), stored);
  }

  /** Returns which review was open last in a repository. */
  getLastReview(repositoryPath: string): ReviewSource | undefined {
    return this.read<StoredSource>(this.comments, getLastReviewKey(repositoryPath))?.source;
  }

  async saveLastReview(repositoryPath: string, source: ReviewSource): Promise<void> {
    const stored: StoredSource = { version: formatVersion, source };
    await this.comments.update(getLastReviewKey(repositoryPath), stored);
  }

  /** Returns the full name of the branch that the user chose to compare with. */
  getChosenBase(reviewKey: string): string | undefined {
    return this.read<StoredBase>(this.comments, getBaseKey(reviewKey))?.ref;
  }

  async saveChosenBase(reviewKey: string, ref: string | undefined): Promise<void> {
    const stored: StoredBase | undefined = ref ? { version: formatVersion, ref } : undefined;
    await this.comments.update(getBaseKey(reviewKey), stored);
  }

  private getAllCommentsKeys(): string[] {
    return this.comments.keys().filter((key) =>
      key.startsWith(commentsPrefix) || key.startsWith(obsoleteCommentsPrefix));
  }

  private read<T extends { readonly version: number }>(
    store: KeyValueStore,
    key: string,
  ): T | undefined {
    const stored = store.get<T>(key);
    if (stored && stored.version !== formatVersion) {
      throw new Error('This review was saved by a newer version of Review Git Changes. Update the extension to open it.');
    }
    return stored;
  }
}

function getLastReviewKey(repositoryPath: string): string {
  return `last-review:${repositoryPath}`;
}

function getBaseKey(reviewKey: string): string {
  return `base:${reviewKey}`;
}

function getCommentsKey(reviewKey: string): string {
  return `${commentsPrefix}${reviewKey}`;
}

function getReviewedKey(reviewKey: string): string {
  return `reviewed:${reviewKey}`;
}
