import type { GroupRule } from '../core/viewConfig';
import {
  getBranchName,
  getBranchRef,
  isRemoteBranch,
  type BranchBase,
  type BranchSummary,
} from '../git/branchBase';
import { isThreadOnFile } from './threadPlacement';
import type {
  CommitSummary,
  ComparisonMode,
  FileChange,
  GitComparison,
  GitComparisonEngine,
} from '../git/comparison';
import type { FileContents } from '../git/fileContents';
import { ComparisonError, splitIntoChunks } from '../git/gitCommand';
import { getReviewKey, type ReviewTarget } from '../storage/reviewIdentity';
import type { ReviewStorage } from '../storage/reviewStorage';
import { buildGroups } from './reviewGroups';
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
import { findWorkspaceDifference, type WorkspaceDifference } from './workspaceDifference';

export type ReviewEngine = Pick<
  GitComparisonEngine,
  | 'compareBranches'
  | 'compareCommit'
  | 'findBranchBase'
  | 'findCommitOnBranch'
  | 'getCurrentBranch'
  | 'getLocalChanges'
  | 'listAllBranches'
  | 'listCommitsOnBranch'
  | 'listLocalBranches'
  | 'readContents'
  | 'readUnchangedFiles'
  | 'readWorkspaceState'
>;

/** What the user can choose from, and what the chosen branch is compared with. */
export interface ReviewOptions {
  /** The local branches. The remote ones are only listed on request. */
  readonly branches: readonly string[];
  readonly commits: readonly CommitSummary[];
  /** True when there are older commits that are not listed yet. */
  readonly hasMoreCommits: boolean;
  /** The branch whose commits are listed: the active one, or else the first one. */
  readonly currentBranch?: string;
  /** The local branch that is checked out. Undefined during a rebase, for example. */
  readonly activeBranch?: string;
  /** The last known active branch. While this is the target, the target follows the active branch. */
  readonly lastActiveBranch?: string;
  /** What the target branch is compared with. Only known after loading a branch review. */
  readonly base?: BranchBase;
}

export interface Review {
  readonly target: ReviewTarget;
  readonly mode: ComparisonMode;
  readonly title: string;
  /** Says which review it is in a few characters, for the title of a tab. */
  readonly shortTitle: string;
  /** Identifies the stored comments and reviewed files. */
  readonly key: string;
  readonly changes: readonly FileChange[];
  /** Undefined when the workspace has the reviewed code. */
  readonly workspaceDifference?: WorkspaceDifference;
  /** The changes in their folders, which are in groups if there are group rules. */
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
  /** What is chosen. Also remembers the branch and the commit while another mode is chosen. */
  readonly target: ReviewTarget;
  readonly options: ReviewOptions;
  /** Undefined while a new target is loading, or when it cannot be loaded. */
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
    target: { mode: 'local' },
    options: { branches: [], commits: [], hasMoreCommits: false },
    message: '',
  };
  /** Identifies the latest load. Results of earlier loads are discarded. */
  private generation = 0;
  private activeLoad: Promise<void> | undefined;
  private optionsOutdated = true;
  private groupRules: readonly GroupRule[] = [];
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
    for (const ref of this.getRemoteRefs()) {
      const error = this.fetches.get(ref)?.error;
      if (error !== undefined) {
        return {
          ...this.currentState,
          warning: { text: `Could not fetch ${getBranchName(ref)}`, details: error },
        };
      }
    }
    return this.currentState;
  }

  /** Loads the review that was open last, or the local changes. Rejects when it cannot be loaded. */
  async openLastReview(): Promise<void> {
    const last = this.storage.getLastReview(this.repositoryPath);
    // Another branch can be checked out since then.
    this.currentState = {
      ...this.currentState,
      options: { ...this.currentState.options, lastActiveBranch: last?.activeBranch },
    };
    await this.select(last?.target ?? {});
  }

  /** Changes what is reviewed and loads it. Rejects when it cannot be loaded. */
  async select(changes: Partial<ReviewTarget>): Promise<void> {
    const { target: previous, options } = this.currentState;
    const target = { ...previous, ...changes };
    this.setState({
      target,
      options: target.targetBranch === previous.targetBranch
        ? options
        : { ...options, base: undefined },
      message: '',
      loading: true,
    });
    await this.load();
    void this.fetchBranches(fetchIntervalMilliseconds, true);
  }

  /** Divides the changed files into groups, or stops doing so without rules. Does not load anything. */
  setGroupRules(rules: readonly GroupRule[]): void {
    this.groupRules = rules;
    const { review } = this.currentState;
    if (review) {
      this.setState({ ...this.currentState, review: this.addTree(review) });
    }
  }

  /** Lists more of the older commits. */
  async loadMoreCommits(): Promise<void> {
    this.commitLimit += commitsPerPage;
    await this.refresh();
  }

  /** Lists what a branch can be compared with. */
  async listBases(branch: string): Promise<BranchSummary[]> {
    return (await this.listBranches())
      .filter(({ ref }) => ref !== getBranchRef(branch));
  }

  /** Lists the branches that can be reviewed. The remote ones are as they were last fetched. */
  async listBranches(): Promise<BranchSummary[]> {
    return this.engine.listAllBranches(true);
  }

  /**
   * Remembers what a branch is compared with.
   *
   * @param baseRef The full name of the base. Without it, the base is determined again.
   */
  async chooseBase(branch: string, baseRef: string | undefined): Promise<void> {
    await this.storage.saveChosenBase(this.getBranchKey(branch), baseRef);
    await this.select({});
  }

  /**
   * Reloads after a repository change. The current review stays visible until the new
   * one is ready. Failures are shown in the state instead of being thrown.
   */
  async refresh(): Promise<void> {
    this.optionsOutdated = true;
    if (this.activeLoad) {
      // Let the load finish first, so frequent changes cannot postpone it forever.
      this.refreshQueued = true;
      return;
    }
    await this.load().catch(() => undefined);
    // Only fetch when there is now another branch to fetch, not on every repository change.
    void this.fetchBranches(Infinity, true);
  }

  /** Reloads because the user asks for it, and fetches the branches of a branch review. */
  async update(): Promise<void> {
    await this.refresh();
    await this.settled();
    await this.fetchBranches(0, false);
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

  /** Returns all changed files. */
  getFiles(): FileNode[] {
    return getFileNodes(this.currentState.review?.tree ?? []);
  }

  /** Ticks files, or removes their ticks. Files that changed since they were loaded are skipped. */
  async setReviewed(nodeId: string, reviewed: boolean): Promise<void> {
    const review = this.currentState.review;
    if (!review) {
      throw new Error('Review is still loading');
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
      throw new Error(`"${skipped.path}" just changed, not marked as reviewed`);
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

  /** Returns the remote branches in a branch review: the branch itself, and its base. */
  private getRemoteRefs(): string[] {
    const { target: { mode, targetBranch }, options: { base } } = this.currentState;
    return mode === 'branch'
      ? [targetBranch, base?.ref].filter((ref) => ref !== undefined).filter(isRemoteBranch)
      : [];
  }

  /**
   * Fetches the remote branches of the review, and refreshes it. Skips a branch that was
   * already fetched less than the given time ago. Failures are shown in the state.
   */
  private async fetchBranches(maximumAge: number, silent: boolean): Promise<void> {
    let fetched = false;
    // One by one, so that they do not get in each other's way or ask to sign in twice.
    for (const ref of this.getRemoteRefs()) {
      const startedAt = Date.now();
      const last = this.fetches.get(ref);
      if (this.disposed || last && (last.running || startedAt - last.startedAt < maximumAge)) {
        continue;
      }

      this.fetches.set(ref, { startedAt, running: true, error: last?.error });
      let error: string | undefined;
      try {
        await this.fetchBranch(ref, silent);
      } catch (reason) {
        error = reason instanceof Error ? reason.message : String(reason);
      }
      this.fetches.set(ref, { startedAt, running: false, error });
      if (this.disposed) {
        return;
      }
      this.onDidChange();
      fetched ||= error === undefined;
    }
    if (fetched) {
      await this.refresh();
    }
  }

  private load(): Promise<void> {
    const generation = ++this.generation;
    this.refreshQueued = false;
    const load = this.loadTarget(generation).finally(() => {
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

  private async loadTarget(generation: number): Promise<void> {
    let { target, options } = this.currentState;
    let optionsRead = false;
    try {
      if (this.optionsOutdated) {
        ({ target, options } = await this.readOptions(target, options));
        optionsRead = true;
        if (generation !== this.generation) {
          return;
        }
      }

      if (target.mode === 'branch' && target.targetBranch) {
        options = {
          ...options,
          base: await this.engine.findBranchBase(
            target.targetBranch,
            this.storage.getChosenBase(this.getBranchKey(target.targetBranch)),
          ),
        };
      }

      const [comparison, workspace] = await Promise.all([
        this.compare(target, options.base),
        // The review is still useful when this fails.
        target.mode === 'local'
          ? undefined
          : this.engine.readWorkspaceState().catch(() => undefined),
      ]);
      const review = comparison && {
        ...await this.createReview(target, comparison),
        workspaceDifference: findWorkspaceDifference(comparison, workspace),
      };
      if (generation === this.generation) {
        this.optionsOutdated &&= !optionsRead;
        this.setState({
          target,
          options,
          // Not earlier, because the group rules can change while loading.
          review: review && this.addTree(review),
          message: getMessage(target, comparison),
        });
      }
    } catch (error) {
      if (generation !== this.generation) {
        return;
      }
      this.optionsOutdated &&= !optionsRead;
      const message = error instanceof Error ? error.message : String(error);
      const review = this.getReviewOf(target, options.base);
      this.setState({
        target,
        options,
        review,
        message: review ? `${message.replace(/\.?$/, '.')} List may be outdated.` : message,
      });
      throw error;
    }
  }

  /**
   * Lists the options again. Chosen branches and commits that no longer exist are replaced, and
   * the target branch follows the active branch if it was the active one.
   */
  private async readOptions(
    target: ReviewTarget,
    options: ReviewOptions,
  ): Promise<Pick<ReviewSessionState, 'target' | 'options'>> {
    const branches = await this.engine.listLocalBranches();
    const head = await this.engine.getCurrentBranch();
    const hasCommits = head === undefined || branches.includes(head);
    const currentBranch = head !== undefined && hasCommits ? head : branches[0];
    const listed = hasCommits || currentBranch
      ? await this.engine.listCommitsOnBranch(currentBranch, this.commitLimit)
      : { commits: [], hasMore: false };
    // The selected commit can be older than the ones that are listed.
    const { selectedCommit } = target;
    const older = selectedCommit && listed.hasMore
      && !listed.commits.some(({ revision }) => revision === selectedCommit)
      ? await this.engine.findCommitOnBranch(selectedCommit, currentBranch)
      : undefined;
    const commits = older ? [...listed.commits, older] : listed.commits;

    const activeBranch = head !== undefined && branches.includes(head) ? head : undefined;
    const isFollowing = target.targetBranch === options.lastActiveBranch;
    const wantedBranch = isFollowing && activeBranch ? activeBranch : target.targetBranch;
    const isAvailable = wantedBranch !== undefined && await this.hasBranch(wantedBranch, branches);
    const targetBranch = isAvailable ? wantedBranch : currentBranch;
    return {
      target: {
        mode: target.mode,
        targetBranch,
        selectedCommit: commits.some(({ revision }) => revision === selectedCommit)
          ? selectedCommit
          : commits[0]?.revision,
      },
      options: {
        branches,
        commits,
        hasMoreCommits: listed.hasMore,
        currentBranch,
        activeBranch,
        // The user did not choose a replacement, so that one follows the active branch too.
        lastActiveBranch: activeBranch ?? (isAvailable ? options.lastActiveBranch : targetBranch),
        base: targetBranch === target.targetBranch ? options.base : undefined,
      },
    };
  }

  private async hasBranch(branch: string, localBranches: readonly string[]): Promise<boolean> {
    return isRemoteBranch(branch)
      ? (await this.engine.listAllBranches()).some(({ ref }) => ref === branch)
      : localBranches.includes(branch);
  }

  /** Returns undefined when there is nothing to compare, such as without a base. */
  private async compare(
    { mode, targetBranch, selectedCommit }: ReviewTarget,
    base: BranchBase | undefined,
  ): Promise<GitComparison | undefined> {
    switch (mode) {
      case 'local':
        return this.engine.getLocalChanges();
      case 'branch':
        return targetBranch && base
          ? this.engine.compareBranches(targetBranch, base)
          : undefined;
      case 'commit':
        return selectedCommit ? this.engine.compareCommit(selectedCommit) : undefined;
    }
  }

  private async createReview(
    target: ReviewTarget,
    comparison: GitComparison,
  ): Promise<Omit<Review, 'tree'>> {
    const key = getReviewKey(this.repositoryPath, comparison);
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
          target: withoutOtherModes(target),
          mode: comparison.mode,
          title: getComparisonTitle(comparison),
          shortTitle: getShortTitle(comparison),
          key,
          changes: comparison.files.map(addProblem),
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

  private addTree(review: Omit<Review, 'tree'>): Review {
    const groups = buildGroups(review.changes, this.groupRules);
    return { ...review, tree: groups.length > 0 ? groups : buildReviewTree(review.changes) };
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
        if (change.problem || loaded.has(change) || version === change.after?.version) {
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

  /** Returns the current review if it is a review of the given target and base. */
  private getReviewOf(target: ReviewTarget, base: BranchBase | undefined): Review | undefined {
    const current = this.currentState;
    return getTargetIdentity(target, base)
      === getTargetIdentity(current.target, current.options.base)
      ? current.review
      : undefined;
  }

  private setState(state: ReviewSessionState): void {
    this.currentState = state;
    this.onDidChange();
  }
}

function getMessage(target: ReviewTarget, comparison: GitComparison | undefined): string {
  if (!comparison) {
    if (target.mode !== 'branch') {
      return 'No commits';
    }
    return target.targetBranch
      ? 'No base branch found. Use Change to pick one.'
      : 'No local branches';
  }
  if (comparison.mode === 'branch' && comparison.baseRevision === comparison.targetRevision) {
    return `No changes vs ${comparison.baseBranch}`;
  }
  return comparison.files.length === 0 ? 'No changes' : '';
}

function getTargetIdentity(target: ReviewTarget, base: BranchBase | undefined): string {
  switch (target.mode) {
    case 'local':
      return JSON.stringify([target.mode]);
    case 'branch':
      return JSON.stringify([target.mode, target.targetBranch, base?.ref]);
    case 'commit':
      return JSON.stringify([target.mode, target.selectedCommit]);
  }
}

/** Leaves out the branch or commit that is only remembered for another mode. */
function withoutOtherModes(target: ReviewTarget): ReviewTarget {
  const { mode, targetBranch, selectedCommit } = target;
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
      return getBranchName(comparison.targetBranch ?? '');
    case 'commit':
      return comparison.commit?.slice(0, 8) ?? '';
    case 'local':
      return 'local changes';
  }
}

function getComparisonTitle(comparison: GitComparison): string {
  switch (comparison.mode) {
    case 'branch':
      return `${getBranchName(comparison.targetBranch ?? '')} vs ${comparison.baseBranch}`;
    case 'commit':
      return `Commit ${comparison.commit?.slice(0, 8)} ${
        comparison.baseRevision ? 'vs first parent' : '(first commit)'}`;
    case 'local':
      return 'Local changes';
  }
}
