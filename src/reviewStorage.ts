import { createAnchor, splitLines } from './commentAnchor';
import type { FileChange, GitComparison } from './comparison';
import { decodeText } from './diffContent';
import type { StoredReviewCommentThread } from './reviewCommentState';
import { getLegacyStorageKey } from './reviewState';
import { getReviewedFileKey } from './reviewTree';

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

const formatVersion = 2;
const legacyCommentsPrefix = 'review-comments:reviewed-files:';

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

  getReviewedFiles(reviewKey: string): readonly string[] {
    return this.read<StoredReviewedFiles>(this.reviewedFiles, getReviewedKey(reviewKey))?.files
      ?? [];
  }

  async saveReviewedFiles(reviewKey: string, files: readonly string[]): Promise<void> {
    const stored: StoredReviewedFiles = { version: formatVersion, files };
    await this.reviewedFiles.update(getReviewedKey(reviewKey), stored);
  }

  /**
   * Carries over what version 0.2.0 and older stored for this review. That format had
   * one entry per compared commit, so all known commits are tried. The old entries are
   * kept, so going back to an older version does not lose anything.
   */
  async migrate(
    repositoryPath: string,
    reviewKey: string,
    comparison: GitComparison,
    listRevisions: () => Promise<readonly string[]>,
  ): Promise<void> {
    await this.migrateReviewedFiles(repositoryPath, reviewKey, comparison);

    const oldKeys = new Set(
      this.comments.keys().filter((key) => key.startsWith(legacyCommentsPrefix)),
    );
    if (oldKeys.size === 0 || this.comments.get(getCommentsKey(reviewKey)) !== undefined) {
      return;
    }
    const revisions = comparison.mode === 'commit' ? [] : await listRevisions();
    const comparisons = [comparison, ...revisions.map((revision) => ({
      ...comparison,
      ...(comparison.mode === 'uncommitted'
        ? { baseRevision: revision }
        : { targetRevision: revision }),
    }))];
    const threads = new Map<string, StoredReviewCommentThread>();
    for (const candidate of comparisons) {
      const oldKey = `review-comments:${getLegacyStorageKey(repositoryPath, candidate)}`;
      if (oldKeys.has(oldKey)) {
        for (const thread of this.comments.get<StoredReviewCommentThread[]>(oldKey) ?? []) {
          threads.set(thread.id, addAnchor(thread, comparison.files));
        }
      }
    }
    if (threads.size > 0) {
      await this.saveThreads(reviewKey, [...threads.values()]);
    }
  }

  private async migrateReviewedFiles(
    repositoryPath: string,
    reviewKey: string,
    comparison: GitComparison,
  ): Promise<void> {
    // Local files may have changed since they were ticked, so those ticks are not kept.
    if (comparison.mode === 'uncommitted'
      || this.reviewedFiles.get(getReviewedKey(reviewKey)) !== undefined) {
      return;
    }
    const old = this.reviewedFiles.get<string[]>(getLegacyStorageKey(repositoryPath, comparison));
    if (!old?.length) {
      return;
    }
    const oldFiles = new Set(old);
    await this.saveReviewedFiles(
      reviewKey,
      comparison.files
        .filter((file) => oldFiles.has(JSON.stringify([file.path, 'revision'])))
        .map(getReviewedFileKey),
    );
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

function getCommentsKey(reviewKey: string): string {
  return `comments:${reviewKey}`;
}

function getReviewedKey(reviewKey: string): string {
  return `reviewed:${reviewKey}`;
}

function addAnchor(
  thread: StoredReviewCommentThread,
  files: readonly FileChange[],
): StoredReviewCommentThread {
  const file = files.find(({ path, layer }) => path === thread.path && layer === thread.layer);
  const text = file
    && decodeText(thread.side === 'before' ? file.previousContent : file.currentContent);
  const lines = text === undefined ? [] : splitLines(text);
  return thread.endLine < lines.length
    ? { ...thread, anchor: createAnchor(lines, thread.startLine, thread.endLine) }
    : thread;
}
