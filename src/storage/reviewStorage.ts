import type { ReviewTarget } from './reviewIdentity';

/** The part of VS Code's Memento that is needed to store reviews. */
export interface KeyValueStore {
  keys(): readonly string[];
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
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
/** Earlier versions stored comments under these keys. They are in files now, see `commentFiles.ts`. */
const oldCommentsPrefixes = ['comments:', 'review-comments:'];

/** Stores the choices of the user, and the reviewed files of each review. */
export class ReviewStorage {
  constructor(
    private readonly choices: KeyValueStore,
    private readonly reviewedFiles: KeyValueStore,
  ) {}

  /** Deletes the comments of earlier versions. */
  async deleteOldComments(): Promise<void> {
    for (const key of this.choices.keys()) {
      if (oldCommentsPrefixes.some((prefix) => key.startsWith(prefix))) {
        await this.choices.update(key, undefined);
      }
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
    return this.read<StoredLastReview>(this.choices, getLastReviewKey(repositoryPath));
  }

  async saveLastReview(repositoryPath: string, { target, activeBranch }: LastReview): Promise<void> {
    const stored: StoredLastReview = { version: formatVersion, target, activeBranch };
    await this.choices.update(getLastReviewKey(repositoryPath), stored);
  }

  /** Returns the name of the view config that is used in a repository, or undefined for the default view. */
  getActiveViewConfig(repositoryPath: string): string | undefined {
    return this.read<StoredViewConfig>(this.choices, getViewConfigKey(repositoryPath))?.name;
  }

  async saveActiveViewConfig(repositoryPath: string, name: string | undefined): Promise<void> {
    const stored: StoredViewConfig | undefined = name === undefined
      ? undefined
      : { version: formatVersion, name };
    await this.choices.update(getViewConfigKey(repositoryPath), stored);
  }

  /** Returns the full name of the branch that the user chose to compare with. */
  getChosenBase(reviewKey: string): string | undefined {
    return this.read<StoredBase>(this.choices, getBaseKey(reviewKey))?.ref;
  }

  async saveChosenBase(reviewKey: string, ref: string | undefined): Promise<void> {
    const stored: StoredBase | undefined = ref ? { version: formatVersion, ref } : undefined;
    await this.choices.update(getBaseKey(reviewKey), stored);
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

function getReviewedKey(reviewKey: string): string {
  return `reviewed:${reviewKey}`;
}
