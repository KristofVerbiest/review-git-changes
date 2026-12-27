import type { StoredReviewCommentThread } from '../core/reviewCommentState';
import type { ReviewTarget } from './reviewIdentity';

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

/** The review that was open last in a repository. */
export interface LastReview {
  readonly target: ReviewTarget;
  /** The last known active branch at that time. Older versions did not store it. */
  readonly activeBranch?: string;
}

interface StoredLastReview extends LastReview {
  readonly version: number;
}

interface StoredViewConfig {
  readonly version: number;
  readonly name: string;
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
  getLastReview(repositoryPath: string): LastReview | undefined {
    return this.read<StoredLastReview>(this.comments, getLastReviewKey(repositoryPath));
  }

  async saveLastReview(repositoryPath: string, { target, activeBranch }: LastReview): Promise<void> {
    const stored: StoredLastReview = { version: formatVersion, target, activeBranch };
    await this.comments.update(getLastReviewKey(repositoryPath), stored);
  }

  /** Returns the name of the view config that is used in a repository, or undefined for the default view. */
  getActiveViewConfig(repositoryPath: string): string | undefined {
    return this.read<StoredViewConfig>(this.comments, getViewConfigKey(repositoryPath))?.name;
  }

  async saveActiveViewConfig(repositoryPath: string, name: string | undefined): Promise<void> {
    const stored: StoredViewConfig | undefined = name === undefined
      ? undefined
      : { version: formatVersion, name };
    await this.comments.update(getViewConfigKey(repositoryPath), stored);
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
      throw new Error('Saved by a newer version. Update the extension.');
    }
    return stored;
  }
}

function getLastReviewKey(repositoryPath: string): string {
  return `last-review:${repositoryPath}`;
}

function getViewConfigKey(repositoryPath: string): string {
  return `view-config:${repositoryPath}`;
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
