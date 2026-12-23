import type { CommitSummary, GitComparison, GitComparisonEngine } from './comparison';
import { getReviewStateStorageKey } from './reviewState';
import {
  buildReviewTree,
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
  | 'listLocalBranches'
>;

/** Stores which files are ticked as reviewed. */
export interface ReviewedFileStore {
  load(storageKey: string): readonly string[];
  save(storageKey: string, reviewedFileKeys: readonly string[]): Promise<void>;
}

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
  readonly storageKey: string;
  readonly tree: readonly ReviewTreeNode[];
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
    private readonly reviewedFiles: ReviewedFileStore,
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
    return this.getFiles().find((file) => file.id === id);
  }

  /** Returns the changed files in a directory, or all of them for an empty path. */
  getFiles(directoryPath = ''): FileNode[] {
    const files = flattenFiles(this.currentState.review?.tree ?? []);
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
    await this.reviewedFiles.save(review.storageKey, [...reviewedFileKeys]);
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
      if (generation === this.generation) {
        this.choicesOutdated &&= !choicesRead;
        this.setState(this.createState(selection, comparison));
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

  private createState(
    selection: ReviewSelection,
    comparison: GitComparison | undefined,
  ): ReviewSessionState {
    if (!comparison) {
      return {
        selection,
        message: selection.mode === 'branch'
          ? 'Select two local branches to compare.'
          : 'No commits are available on the current branch.',
      };
    }

    // The storage key contains the compared commits. Keep it while the same review is
    // refreshed, so a new commit does not hide its comments and ticks.
    const previous = this.getReviewOf(selection);
    const storageKey = previous?.storageKey
      ?? getReviewStateStorageKey(this.repositoryPath, comparison);
    return {
      selection,
      review: {
        title: getComparisonTitle(comparison),
        storageKey,
        tree: buildReviewTree(comparison.files),
        reviewedFileKeys: previous?.reviewedFileKeys
          ?? new Set(this.reviewedFiles.load(storageKey)),
      },
      message: comparison.files.length === 0 ? 'No changes in this comparison.' : '',
    };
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

function flattenFiles(nodes: readonly ReviewTreeNode[]): FileNode[] {
  return nodes.flatMap((node) => (node.kind === 'file' ? [node] : flattenFiles(node.children)));
}
