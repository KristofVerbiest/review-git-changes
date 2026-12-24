import { createAnchor, splitLines } from '../core/commentAnchor';
import type { FileChange, GitComparison } from '../git/comparison';
import { decodeText } from '../core/diffContent';
import type { FileContents, ReadContents } from '../git/fileContents';
import { ComparisonError } from '../git/gitCommand';
import type { StoredReviewCommentThread } from '../core/reviewCommentState';
import type { ReviewSource } from '../review/reviewSession';
import { getBranchPairKey, getLegacyStorageKey } from './reviewState';
import { getReviewedFileKey } from '../review/reviewTree';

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

/** What is needed to find the older entries of a review. */
export interface ReviewHistory {
  /** The local branches of the repository. */
  readonly branches: readonly string[];
  /** Lists the commits that may have been reviewed, or compared with for local changes. */
  listRevisions(): Promise<readonly string[]>;
  /** Lists the commits that a branch may have been compared with. */
  listBaseRevisions(): Promise<readonly string[]>;
  readContents(files: readonly FileChange[]): Promise<ReadContents>;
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

  /**
   * Carries over what was stored for this review in older formats:
   * - One entry per pair of branches. The entries of all pairs are merged.
   * - One entry per compared commit (version 0.2.0 and older). All known commits are tried.
   *
   * The old entries are kept, so going back to an older version does not lose anything.
   */
  async migrate(
    repositoryPath: string,
    reviewKey: string,
    comparison: GitComparison,
    history: ReviewHistory,
  ): Promise<void> {
    const { mode, targetBranch } = comparison;
    const pairKeys = mode === 'branch' && targetBranch
      ? history.branches.map((branch) => getBranchPairKey(repositoryPath, targetBranch, branch))
      : [];
    await this.migrateReviewedFiles(repositoryPath, reviewKey, comparison, pairKeys, history);
    await this.migrateComments(repositoryPath, reviewKey, comparison, pairKeys, history);
  }

  private async migrateComments(
    repositoryPath: string,
    reviewKey: string,
    comparison: GitComparison,
    pairKeys: readonly string[],
    history: ReviewHistory,
  ): Promise<void> {
    if (this.comments.get(getCommentsKey(reviewKey)) !== undefined) {
      return;
    }
    const threads = new Map<string, StoredReviewCommentThread>();
    const storedPairKeys = pairKeys.filter((key) =>
      this.comments.get(getCommentsKey(key)) !== undefined);
    if (storedPairKeys.length > 0) {
      // These already include the comments of version 0.2.0, except the deleted ones.
      storedPairKeys.flatMap((key) => this.getThreads(key))
        .forEach((thread) => threads.set(thread.id, thread));
      await this.saveThreads(reviewKey, [...threads.values()]);
      return;
    }

    const oldKeys = new Set(
      this.comments.keys().filter((key) => key.startsWith(legacyCommentsPrefix)),
    );
    if (oldKeys.size === 0) {
      return;
    }
    for (const candidate of await listOldComparisons(comparison, history)) {
      const oldKey = `review-comments:${getLegacyStorageKey(repositoryPath, candidate)}`;
      if (oldKeys.has(oldKey)) {
        for (const thread of this.comments.get<StoredReviewCommentThread[]>(oldKey) ?? []) {
          threads.set(thread.id, thread);
        }
      }
    }
    const paths = new Set([...threads.values()].map((thread) => thread.path));
    const contents = await readAvailableContents(
      comparison.files.filter((file) => paths.has(file.path)),
      history,
    );
    threads.forEach((thread, id) => threads.set(id, addAnchor(thread, contents)));
    // Listing old comparisons of a branch is slow, so do that only once.
    if (threads.size > 0 || comparison.mode === 'branch') {
      await this.saveThreads(reviewKey, [...threads.values()]);
    }
  }

  private async migrateReviewedFiles(
    repositoryPath: string,
    reviewKey: string,
    comparison: GitComparison,
    pairKeys: readonly string[],
    history: ReviewHistory,
  ): Promise<void> {
    // Local files may have changed since they were ticked, so those ticks are not kept.
    if (comparison.mode === 'uncommitted'
      || this.reviewedFiles.get(getReviewedKey(reviewKey)) !== undefined) {
      return;
    }
    const pairFiles = new Set(pairKeys.flatMap((key) => this.getReviewedFiles(key)));
    if (pairFiles.size > 0) {
      await this.saveReviewedFiles(reviewKey, [...pairFiles]);
      return;
    }
    const old = this.reviewedFiles.get<string[]>(getLegacyStorageKey(repositoryPath, comparison));
    if (!old?.length) {
      return;
    }
    const oldFiles = new Set(old);
    const files = comparison.files
      .filter((file) => oldFiles.has(JSON.stringify([file.path, 'revision'])));
    const contents = await readAvailableContents(files, history);
    await this.saveReviewedFiles(
      reviewKey,
      [...contents].map(([file, content]) => getReviewedFileKey(file, content)),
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

/** Lists the comparisons that version 0.2.0 may have stored comments for. */
async function listOldComparisons(
  comparison: GitComparison,
  history: ReviewHistory,
): Promise<GitComparison[]> {
  switch (comparison.mode) {
    case 'commit':
      return [comparison];
    case 'uncommitted':
      return [comparison, ...(await history.listRevisions())
        .map((baseRevision) => ({ ...comparison, baseRevision }))];
    case 'branch': {
      const targetRevisions = await history.listRevisions();
      const baseRevisions = await history.listBaseRevisions();
      return [comparison.baseRevision, ...baseRevisions].flatMap((baseRevision) =>
        [comparison.targetRevision, ...targetRevisions]
          .map((targetRevision) => ({ ...comparison, baseRevision, targetRevision })));
    }
  }
}

/** Reads the files that can be read, and leaves out the others. */
async function readAvailableContents(
  files: readonly FileChange[],
  history: ReviewHistory,
): Promise<Map<FileChange, FileContents>> {
  return new Map([...await history.readContents(files)].flatMap(([file, contents]) =>
    (contents instanceof ComparisonError ? [] : [[file, contents] as const])));
}

function getLastReviewKey(repositoryPath: string): string {
  return `last-review:${repositoryPath}`;
}

function getBaseKey(reviewKey: string): string {
  return `base:${reviewKey}`;
}

function getCommentsKey(reviewKey: string): string {
  return `comments:${reviewKey}`;
}

function getReviewedKey(reviewKey: string): string {
  return `reviewed:${reviewKey}`;
}

function addAnchor(
  thread: StoredReviewCommentThread,
  files: ReadonlyMap<FileChange, FileContents>,
): StoredReviewCommentThread {
  const contents = [...files]
    .find(([{ path, layer }]) => path === thread.path && layer === thread.layer)?.[1];
  const text = contents
    && decodeText(thread.side === 'before' ? contents.previousContent : contents.currentContent);
  const lines = text === undefined ? [] : splitLines(text);
  return thread.endLine < lines.length
    ? { ...thread, anchor: createAnchor(lines, thread.startLine, thread.endLine) }
    : thread;
}
