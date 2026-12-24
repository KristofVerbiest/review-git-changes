import type { BranchBase } from '../git/branchBase';
import { isThreadOnFile } from './commentPlacement';
import type {
  CommitSummary,
  ComparisonMode,
  FileChange,
  GitComparison,
  GitComparisonEngine,
} from '../git/comparison';
import type { FileContents } from '../git/fileContents';
import { ComparisonError, splitIntoChunks } from '../git/gitCommand';
import { getReviewKey } from '../storage/reviewState';
import type { ReviewStorage } from '../storage/reviewStorage';
import {
  buildReviewTree,
  createFileNode,
  findFileNodes,
  getFileNodes,
  getReviewedFileKey,
  getReviewedFilePath,
  type FileNode,
  type ReviewTreeNode,
} from './reviewTree';

export type ReviewMode = 'local' | 'branch' | 'commit';

export type ReviewEngine = Pick<
  GitComparisonEngine,
  | 'compareBranches'
  | 'compareCommit'
  | 'findBranchBase'
  | 'findCommitOnBranch'
  | 'getCurrentBranch'
  | 'getUncommittedChanges'
  | 'listBranchBases'
  | 'listCommitsOnBranch'
  | 'listKnownRevisions'
  | 'listLocalBranches'
  | 'listMergeBases'
  | 'readContents'
  | 'readUnchangedFiles'
>;

/** What the user can choose from, and what is chosen. */
export interface ReviewSelection {
  readonly mode: ReviewMode;
  readonly branches: readonly string[];
  readonly commits: readonly CommitSummary[];
  /** True when there are older commits that are not listed yet. */
  readonly hasMoreCommits: boolean;
  readonly currentBranch?: string;
  readonly targetBranch?: string;
  /** What the target branch is compared with. Only known after loading a branch review. */
  readonly base?: BranchBase;
  readonly selectedCommit?: string;
}

/** The part of a selection that is needed to open the same review again. */
export type ReviewSource = Pick<ReviewSelection, 'mode' | 'targetBranch' | 'selectedCommit'>;

export interface Review {
  readonly source: ReviewSource;
  readonly mode: ComparisonMode;
  readonly title: string;
  /** Says which review it is in a few characters, for the title of a tab. */
  readonly shortTitle: string;
  /** Identifies the stored comments and reviewed files. */
  readonly key: string;
  readonly tree: readonly ReviewTreeNode[];
  /** Files that are not changed in this review, but still had open comments. */
  readonly commentedFiles: readonly FileNode[];
  /** The files that are ticked, by the ID of their node, with the key that is stored. */
  readonly reviewedFiles: ReadonlyMap<string, string>;
  /**
   * The contents that were needed until now: of files with comments, and of opened diffs.
   * More can be added with {@link ReviewSession.loadContents}.
   */
  readonly contents: Map<FileChange, FileContents>;
}

export interface ReviewSessionState {
  readonly selection: ReviewSelection;
  /** Undefined while a new selection is loading, or when it cannot be loaded. */
  readonly review?: Review;
  readonly message: string;
  readonly loading?: boolean;
  /** Set when the review is shown, but may be out of date. */
  readonly warning?: { readonly text: string; readonly details: string };
}

/** Fetches a remote branch. When silent, the user is not asked to sign in. */
export type FetchBranch = (ref: string, silent: boolean) => Promise<void>;

/** Opening a review does not fetch a branch again within this time. */
const fetchIntervalMilliseconds = 60_000;
/** How many commits are listed at first, and added on request. */
const commitsPerPage = 100;
/** Limits how many files are in memory at once when only their hash is needed. */
const filesPerRead = 50;

/**
 * Owns the review of one repository. The state is only ever replaced as a whole, so
 * its parts always belong together.
 */
export class ReviewSession {
  private currentState: ReviewSessionState = {
    selection: { mode: 'local', branches: [], commits: [], hasMoreCommits: false },
    message: '',
  };
  /** Identifies the latest load. Results of earlier loads are discarded. */
  private generation = 0;
  private activeLoad: Promise<void> | undefined;
  private choicesOutdated = true;
  private commitLimit = commitsPerPage;
  private refreshQueued = false;
  private disposed = false;
  /** The last fetch of each remote branch, by its full name. */
  private readonly fetches = new Map<string, {
    readonly startedAt: number;
    readonly running: boolean;
    readonly error?: string;
  }>();

  constructor(
    private readonly repositoryPath: string,
    private readonly engine: ReviewEngine,
    private readonly storage: ReviewStorage,
    private readonly fetchBranch: FetchBranch,
    private readonly onDidChange: () => void,
    /** Finds out which changes have an open diff, so that their content is kept up to date. */
    private readonly findOpenChanges: (reviewKey: string) => (change: FileChange) => boolean =
      () => () => false,
  ) {}

  get state(): ReviewSessionState {
    const { mode, base } = this.currentState.selection;
    const error = mode === 'branch' && base ? this.fetches.get(base.ref)?.error : undefined;
    return base && error !== undefined
      ? {
        ...this.currentState,
        warning: {
          text: `Could not fetch ${base.name}, so this review may be out of date.`,
          details: error,
        },
      }
      : this.currentState;
  }

  /** Changes what is reviewed and loads it. Rejects when it cannot be loaded. */
  async select(
    changes: Partial<Pick<ReviewSelection, 'mode' | 'targetBranch' | 'selectedCommit'>>,
  ): Promise<void> {
    const previous = this.currentState.selection;
    const selection = { ...previous, ...changes };
    this.setState({
      selection: selection.targetBranch === previous.targetBranch
        ? selection
        : { ...selection, base: undefined },
      message: 'Loading changes',
      loading: true,
    });
    await this.load();
    void this.fetchBase(fetchIntervalMilliseconds, true);
  }

  /** Lists more of the older commits. */
  async loadMoreCommits(): Promise<void> {
    this.commitLimit += commitsPerPage;
    await this.refresh();
  }

  /** Lists what a branch can be compared with. */
  async listBases(branch: string): Promise<BranchBase[]> {
    return (await this.engine.listBranchBases())
      .filter(({ ref }) => ref !== `refs/heads/${branch}`);
  }

  /** Remembers what a branch is compared with. Without a base, it is determined again. */
  async chooseBase(branch: string, base: BranchBase | undefined): Promise<void> {
    await this.storage.saveChosenBase(this.getBranchKey(branch), base?.ref);
    await this.select({});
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
    // Only fetch when the base is now another branch, not on every repository change.
    void this.fetchBase(Infinity, true);
  }

  /** Reloads because the user asks for it, and fetches the base of a branch review. */
  async update(): Promise<void> {
    await this.refresh();
    await this.settled();
    await this.fetchBase(0, false);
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

  /** Ticks files, or removes their ticks. Files that changed since they were loaded are skipped. */
  async setReviewed(nodeId: string, reviewed: boolean): Promise<void> {
    const review = this.currentState.review;
    if (!review) {
      throw new Error('The review is not ready yet.');
    }
    const files = findFileNodes(review.tree, nodeId);
    const keys = reviewed
      ? await this.getReviewedKeys(files, review.contents)
      : new Map<string, string>();

    const current = this.currentState.review;
    if (current?.contents === review.contents) {
      const reviewedFiles = new Map([...current.reviewedFiles, ...keys]);
      if (!reviewed) {
        files.forEach(({ id }) => reviewedFiles.delete(id));
      }
      this.setState({ ...this.currentState, review: { ...current, reviewedFiles } });
      // This drops the keys of files that have changed since they were ticked.
      await this.storage.saveReviewedFiles(review.key, [...new Set(reviewedFiles.values())]);
    } else {
      // The review was loaded again in the meantime, so check the ticks against its files.
      await this.storage.saveReviewedFiles(
        review.key,
        [...new Set([...this.storage.getReviewedFiles(review.key), ...keys.values()])],
      );
      if (current?.key === review.key) {
        await this.refresh();
      }
    }
    if (reviewed && keys.size < files.length) {
      const [skipped] = files.filter(({ id }) => !keys.has(id));
      await this.refresh();
      throw new Error(`"${skipped.path}" has just changed, so it is not marked as reviewed.`);
    }
  }

  /** Loads the contents of files in a review. Those that cannot be read stay missing. */
  async loadContents(review: Review, changes: readonly FileChange[]): Promise<void> {
    const missing = changes.filter((change) => !change.problem && !review.contents.has(change));
    if (missing.length === 0) {
      return;
    }
    for (const [change, contents] of await this.engine.readContents(missing)) {
      if (!(contents instanceof ComparisonError)) {
        review.contents.set(change, contents);
      }
    }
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
    this.disposed = true;
    this.generation++;
    this.activeLoad = undefined;
    this.refreshQueued = false;
  }

  /**
   * Fetches what the branch is compared with, and refreshes the review. Does nothing if
   * that was already done less than the given time ago. Failures are shown in the state.
   */
  private async fetchBase(maximumAge: number, silent: boolean): Promise<void> {
    const { mode, base } = this.currentState.selection;
    if (this.disposed || mode !== 'branch' || !base?.ref.startsWith('refs/remotes/')) {
      return;
    }
    const startedAt = Date.now();
    const last = this.fetches.get(base.ref);
    if (last && (last.running || startedAt - last.startedAt < maximumAge)) {
      return;
    }

    this.fetches.set(base.ref, { startedAt, running: true, error: last?.error });
    let error: string | undefined;
    try {
      await this.fetchBranch(base.ref, silent);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
    this.fetches.set(base.ref, { startedAt, running: false, error });
    if (this.disposed) {
      return;
    }
    this.onDidChange();
    if (error === undefined) {
      await this.refresh();
    }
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

      if (selection.mode === 'branch' && selection.targetBranch) {
        selection = {
          ...selection,
          base: await this.engine.findBranchBase(
            selection.targetBranch,
            this.storage.getChosenBase(this.getBranchKey(selection.targetBranch)),
          ),
        };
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
    const listed = hasCommits || currentBranch
      ? await this.engine.listCommitsOnBranch(currentBranch, this.commitLimit)
      : { commits: [], hasMore: false };
    // The selected commit can be older than the ones that are listed.
    const { selectedCommit } = selection;
    const older = selectedCommit && listed.hasMore
      && !listed.commits.some(({ revision }) => revision === selectedCommit)
      ? await this.engine.findCommitOnBranch(selectedCommit, currentBranch)
      : undefined;
    const commits = older ? [...listed.commits, older] : listed.commits;

    const targetBranch = selection.targetBranch && branches.includes(selection.targetBranch)
      ? selection.targetBranch
      : currentBranch;
    return {
      mode: selection.mode,
      branches,
      commits,
      hasMoreCommits: listed.hasMore,
      currentBranch,
      targetBranch,
      base: targetBranch === selection.targetBranch ? selection.base : undefined,
      selectedCommit: commits.some(({ revision }) => revision === selection.selectedCommit)
        ? selection.selectedCommit
        : commits[0]?.revision,
    };
  }

  /** Returns undefined when the selection is not complete enough to compare. */
  private async compare(selection: ReviewSelection): Promise<GitComparison | undefined> {
    const { mode, targetBranch, base, selectedCommit } = selection;
    switch (mode) {
      case 'local':
        return this.engine.getUncommittedChanges();
      case 'branch':
        return targetBranch && base
          ? this.engine.compareBranches(targetBranch, base)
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
    const { mode, baseRevision, targetBranch } = comparison;
    const { branches } = selection;
    await this.storage.migrate(this.repositoryPath, key, comparison, {
      branches,
      listRevisions: async () => mode === 'uncommitted' && !baseRevision
        ? []
        : this.engine.listKnownRevisions(targetBranch),
      listBaseRevisions: async () => targetBranch
        ? this.engine.listMergeBases(
          targetBranch,
          branches.filter((branch) => branch !== targetBranch),
        )
        : [],
      readContents: (files) => this.engine.readContents(files),
    });

    const unlistedPaths = this.getUnlistedPaths(key, comparison.files);
    const commentedFiles = unlistedPaths.length > 0
      ? await this.engine.readUnchangedFiles(unlistedPaths, comparison.targetRevision)
      : [];
    const contents = new Map<FileChange, FileContents>();
    const problems = new Map<FileChange, string>();
    const checkedKeys = new Map<string, string | undefined>();
    const nodes = comparison.files.map((file) => createFileNode(file, file.path));

    // Files can be ticked, opened or commented on while reading, so repeat until all is there.
    for (;;) {
      const threads = this.storage.getThreads(key).filter(({ comments }) => comments.length > 0);
      const isOpen = this.findOpenChanges(key);
      const missing = [...comparison.files, ...commentedFiles].filter((file) =>
        !file.problem && !contents.has(file) && !problems.has(file)
        && (isOpen(file) || threads.some((thread) => isThreadOnFile(thread, file))));
      const storedKeys = new Set(this.storage.getReviewedFiles(key));
      const tickedPaths = new Set([...storedKeys].map(getReviewedFilePath));
      const unchecked = nodes.filter((node) =>
        tickedPaths.has(node.path) && !checkedKeys.has(node.id));

      if (missing.length === 0 && unchecked.length === 0) {
        const addProblem = (file: FileChange): FileChange => {
          const problem = problems.get(file);
          return problem ? { ...file, problem } : file;
        };
        return {
          source: getReviewSource(selection),
          mode,
          title: getComparisonTitle(comparison),
          shortTitle: getShortTitle(comparison),
          key,
          tree: buildReviewTree(comparison.files.map(addProblem)),
          commentedFiles: commentedFiles.map((file) => createFileNode(addProblem(file), file.path)),
          reviewedFiles: new Map([...checkedKeys].flatMap(([id, reviewedKey]) =>
            (reviewedKey !== undefined && storedKeys.has(reviewedKey)
              ? [[id, reviewedKey] as const]
              : []))),
          contents,
        };
      }

      if (missing.length > 0) {
        for (const [file, result] of await this.engine.readContents(missing)) {
          if (result instanceof ComparisonError) {
            problems.set(file, result.message);
          } else {
            contents.set(file, result);
          }
        }
      }
      const keys = await this.getReviewedKeys(unchecked, contents);
      unchecked.forEach(({ id }) => checkedKeys.set(id, keys.get(id)));
    }
  }

  /**
   * Returns the key that is stored when a file is ticked, by the ID of its node. Leaves out
   * files on disk that have changed since the review was loaded.
   */
  private async getReviewedKeys(
    files: readonly FileNode[],
    loaded: ReadonlyMap<FileChange, FileContents>,
  ): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    for (const chunk of splitIntoChunks(files, filesPerRead)) {
      const missing = chunk.map(({ change }) => change)
        .filter((change) => !change.problem && !loaded.has(change));
      const read = missing.length > 0 ? await this.engine.readContents(missing) : undefined;
      for (const { id, change } of chunk) {
        const contents = loaded.get(change) ?? read?.get(change);
        const isReadable = contents !== undefined && !(contents instanceof ComparisonError);
        const version = isReadable ? contents.version : undefined;
        if (change.problem || loaded.has(change) || version === change.current?.version) {
          keys.set(id, getReviewedFileKey(change, isReadable ? contents : undefined));
        }
      }
    }
    return keys;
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

  private getBranchKey(branch: string): string {
    return getReviewKey(this.repositoryPath, { mode: 'branch', targetBranch: branch });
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
    if (selection.mode !== 'branch') {
      return 'No commits are available on the current branch.';
    }
    return selection.targetBranch
      ? `Could not find a branch to compare "${selection.targetBranch}" with. Use Change to select one.`
      : 'There are no local branches to review.';
  }
  if (comparison.mode === 'branch' && comparison.baseRevision === comparison.targetRevision) {
    return `All commits of ${comparison.targetBranch} are already in ${comparison.baseBranch}.`;
  }
  return comparison.files.length === 0 ? 'No changes in this comparison.' : '';
}

function getSelectionIdentity(selection: ReviewSelection): string {
  switch (selection.mode) {
    case 'local':
      return JSON.stringify([selection.mode]);
    case 'branch':
      return JSON.stringify([selection.mode, selection.targetBranch, selection.base?.ref]);
    case 'commit':
      return JSON.stringify([selection.mode, selection.selectedCommit]);
  }
}

function getReviewSource({ mode, targetBranch, selectedCommit }: ReviewSelection): ReviewSource {
  switch (mode) {
    case 'local':
      return { mode };
    case 'branch':
      return { mode, targetBranch };
    case 'commit':
      return { mode, selectedCommit };
  }
}

function getShortTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return comparison.targetBranch ?? '';
    case 'commit':
      return comparison.commit?.slice(0, 8) ?? '';
    case 'uncommitted':
      return 'local changes';
  }
}

function getComparisonTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return `${comparison.targetBranch} vs ${comparison.baseBranch}`;
    case 'commit':
      return `Commit ${comparison.commit?.slice(0, 8)} ${
        comparison.baseRevision ? 'vs first parent' : '(first commit)'}`;
    case 'uncommitted':
      return 'Local changes';
  }
}
