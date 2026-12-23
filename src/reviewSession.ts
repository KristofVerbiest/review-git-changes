import { isThreadOnFile } from './commentPlacement';
import type { CommitSummary, GitComparison, GitComparisonEngine } from './comparison';
import { getReviewKey } from './reviewState';
import type { ReviewStorage } from './reviewStorage';
import {
  buildReviewTree,
  createFileNode,
  getFileNodes,
  setReviewedFiles,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

export type ReviewMode = 'local' | 'branch' | 'commit';

export type ReviewEngine = Pick<
  GitComparisonEngine,
  | 'compareBranches'
  | 'compareCommit'
  | 'getCurrentBranch'
  | 'getUncommittedChanges'
  | 'listCommitsOnBranch'
  | 'listKnownRevisions'
  | 'listLocalBranches'
  | 'readUnchangedFiles'
>;

/** What the user can choose from, and what is chosen. */
export interface ReviewSelection {
  readonly mode: ReviewMode;
  readonly branches: readonly string[];
  readonly commits: readonly CommitSummary[];
  readonly currentBranch?: string;
  readonly targetBranch?: string;
  readonly baseBranch?: string;
  readonly selectedCommit?: string;
}

export interface Review {
  readonly title: string;
  /** Identifies the stored comments and reviewed files. */
  readonly key: string;
  readonly tree: readonly ReviewTreeNode[];
  /** Files that are not changed in this review, but still had open comments. */
  readonly commentedFiles: readonly FileNode[];
  readonly reviewedFileKeys: ReadonlySet<string>;
}

export interface ReviewSessionState {
  readonly selection: ReviewSelection;
  /** Undefined while a new selection is loading, or when it cannot be loaded. */
  readonly review?: Review;
  readonly message: string;
}

/**
 * Owns the review of one repository. The state is only ever replaced as a whole, so
 * its parts always belong together.
 */
export class ReviewSession {
  private currentState: ReviewSessionState = {
    selection: { mode: 'local', branches: [], commits: [] },
    message: '',
  };
  /** Identifies the latest load. Results of earlier loads are discarded. */
  private generation = 0;
  private activeLoad: Promise<void> | undefined;
  private choicesOutdated = true;
  private refreshQueued = false;

  constructor(
    private readonly repositoryPath: string,
    private readonly engine: ReviewEngine,
    private readonly storage: ReviewStorage,
    private readonly onDidChange: () => void,
  ) {}

  get state(): ReviewSessionState {
    return this.currentState;
  }

  /** Changes what is reviewed and loads it. Rejects when it cannot be loaded. */
  async select(
    changes: Partial<Pick<ReviewSelection, 'mode' | 'targetBranch' | 'baseBranch' | 'selectedCommit'>>,
  ): Promise<void> {
    this.setState({
      selection: { ...this.currentState.selection, ...changes },
      message: 'Loading changes',
    });
    await this.load();
  }

  /**
   * Reloads after a repository change. The current review stays visible until the new
   * one is ready. Failures are shown in the state instead of being thrown.
   */
  async refresh(): Promise<void> {
    this.choicesOutdated = true;
    if (this.activeLoad) {
      // Let the load finish first, so frequent changes cannot postpone it forever.
      this.refreshQueued = true;
      return;
    }
    await this.load().catch(() => undefined);
  }

  /** Waits until no load is running. */
  async settled(): Promise<void> {
    while (this.activeLoad) {
      await this.activeLoad.catch(() => undefined);
    }
  }

  getFile(id: string): FileNode | undefined {
    return [...this.getFiles(), ...this.currentState.review?.commentedFiles ?? []]
      .find((file) => file.id === id);
  }

  /** Returns the changed files in a directory, or all of them for an empty path. */
  getFiles(directoryPath = ''): FileNode[] {
    const files = getFileNodes(this.currentState.review?.tree ?? []);
    return directoryPath
      ? files.filter((file) => file.path.startsWith(`${directoryPath}/`))
      : files;
  }

  async setReviewed(nodeId: string, reviewed: boolean): Promise<void> {
    const review = this.currentState.review;
    if (!review) {
      throw new Error('The review is not ready yet.');
    }
    const reviewedFileKeys = setReviewedFiles(
      review.tree,
      nodeId,
      review.reviewedFileKeys,
      reviewed,
    );
    this.setState({ ...this.currentState, review: { ...review, reviewedFileKeys } });
    // Drop the keys of files that have changed since they were ticked.
    const currentKeys = new Set(this.getFiles().map((file) => file.reviewedKey));
    await this.storage.saveReviewedFiles(
      review.key,
      [...reviewedFileKeys].filter((key) => currentKeys.has(key)),
    );
  }

  /** Refreshes when an open comment belongs to a file that is not listed yet. */
  async commentsChanged(): Promise<void> {
    const review = this.currentState.review;
    if (!review) {
      return;
    }
    const files = [...this.getFiles(), ...review.commentedFiles].map(({ change }) => change);
    if (this.getUnlistedPaths(review.key, files).length > 0) {
      await this.refresh();
    }
  }

  dispose(): void {
    this.generation++;
    this.activeLoad = undefined;
    this.refreshQueued = false;
  }

  private load(): Promise<void> {
    const generation = ++this.generation;
    this.refreshQueued = false;
    const load = this.loadSelection(generation).finally(() => {
      if (generation !== this.generation) {
        return;
      }
      this.activeLoad = undefined;
      if (this.refreshQueued) {
        void this.refresh();
      }
    });
    this.activeLoad = load;
    return load;
  }

  private async loadSelection(generation: number): Promise<void> {
    let { selection } = this.currentState;
    let choicesRead = false;
    try {
      if (this.choicesOutdated) {
        selection = await this.readChoices(selection);
        choicesRead = true;
        if (generation !== this.generation) {
          return;
        }
      }

      const comparison = await this.compare(selection);
      const review = comparison && await this.createReview(selection, comparison);
      if (generation === this.generation) {
        this.choicesOutdated &&= !choicesRead;
        this.setState({ selection, review, message: getMessage(selection, comparison) });
      }
    } catch (error) {
      if (generation !== this.generation) {
        return;
      }
      this.choicesOutdated &&= !choicesRead;
      const message = error instanceof Error ? error.message : String(error);
      const review = this.getReviewOf(selection);
      this.setState({
        selection,
        review,
        message: review ? `${message} The list below may be out of date.` : message,
      });
      throw error;
    }
  }

  private async readChoices(selection: ReviewSelection): Promise<ReviewSelection> {
    const branches = await this.engine.listLocalBranches();
    const head = await this.engine.getCurrentBranch();
    const hasCommits = head === undefined || branches.includes(head);
    const currentBranch = head !== undefined && hasCommits ? head : branches[0];
    const commits = hasCommits || currentBranch
      ? await this.engine.listCommitsOnBranch(currentBranch)
      : [];

    const keepBranch = (branch: string | undefined): string | undefined =>
      branch !== undefined && branches.includes(branch) ? branch : undefined;
    return {
      mode: selection.mode,
      branches,
      commits,
      currentBranch,
      targetBranch: keepBranch(selection.targetBranch) ?? currentBranch,
      baseBranch: keepBranch(selection.baseBranch) ?? getPreferredBase(branches, currentBranch),
      selectedCommit: commits.some(({ revision }) => revision === selection.selectedCommit)
        ? selection.selectedCommit
        : commits[0]?.revision,
    };
  }

  /** Returns undefined when the selection is not complete enough to compare. */
  private async compare(selection: ReviewSelection): Promise<GitComparison | undefined> {
    const { mode, targetBranch, baseBranch, selectedCommit } = selection;
    switch (mode) {
      case 'local':
        return this.engine.getUncommittedChanges();
      case 'branch':
        return targetBranch && baseBranch
          ? this.engine.compareBranches(targetBranch, baseBranch)
          : undefined;
      case 'commit':
        return selectedCommit ? this.engine.compareCommit(selectedCommit) : undefined;
    }
  }

  private async createReview(
    selection: ReviewSelection,
    comparison: GitComparison,
  ): Promise<Review> {
    const key = getReviewKey(this.repositoryPath, comparison);
    await this.storage.migrate(this.repositoryPath, key, comparison, async () =>
      comparison.mode === 'uncommitted' && !comparison.baseRevision
        ? []
        : this.engine.listKnownRevisions(comparison.targetBranch));

    const unlistedPaths = this.getUnlistedPaths(key, comparison.files);
    const commentedFiles = unlistedPaths.length > 0
      ? await this.engine.readUnchangedFiles(unlistedPaths, comparison.targetRevision)
      : [];
    return {
      title: getComparisonTitle(comparison),
      key,
      tree: buildReviewTree(comparison.files),
      commentedFiles: commentedFiles.map((file) => createFileNode(file, file.path)),
      // Read the ticks last, so ticks set during a refresh are included.
      reviewedFileKeys: this.getReviewOf(selection)?.reviewedFileKeys
        ?? new Set(this.storage.getReviewedFiles(key)),
    };
  }

  /** Returns the paths with open comments that are not in the given files. */
  private getUnlistedPaths(reviewKey: string, files: GitComparison['files']): string[] {
    return [...new Set(
      this.storage.getThreads(reviewKey)
        .filter((thread) => !thread.resolved && thread.comments.length > 0)
        .filter((thread) => !files.some((file) => isThreadOnFile(thread, file)))
        .map((thread) => thread.path),
    )].sort();
  }

  /** Returns the current review if it is a review of the given selection. */
  private getReviewOf(selection: ReviewSelection): Review | undefined {
    return getSelectionIdentity(selection) === getSelectionIdentity(this.currentState.selection)
      ? this.currentState.review
      : undefined;
  }

  private setState(state: ReviewSessionState): void {
    this.currentState = state;
    this.onDidChange();
  }
}

function getMessage(selection: ReviewSelection, comparison: GitComparison | undefined): string {
  if (!comparison) {
    return selection.mode === 'branch'
      ? 'Select two local branches to compare.'
      : 'No commits are available on the current branch.';
  }
  return comparison.files.length === 0 ? 'No changes in this comparison.' : '';
}

function getSelectionIdentity(selection: ReviewSelection): string {
  switch (selection.mode) {
    case 'local':
      return JSON.stringify([selection.mode]);
    case 'branch':
      return JSON.stringify([selection.mode, selection.targetBranch, selection.baseBranch]);
    case 'commit':
      return JSON.stringify([selection.mode, selection.selectedCommit]);
  }
}

function getPreferredBase(
  branches: readonly string[],
  currentBranch: string | undefined,
): string | undefined {
  return ['develop', 'main', 'master'].find((branch) => branches.includes(branch))
    ?? branches.find((branch) => branch !== currentBranch);
}

function getComparisonTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return `${comparison.targetBranch} vs ${comparison.baseBranch}`;
    case 'commit':
      return `Commit ${comparison.commit?.slice(0, 8)} vs first parent`;
    case 'uncommitted':
      return 'Local changes';
  }
}
