/** A branch to compare with. */
export interface BranchBase {
  /** The full name, such as `refs/remotes/origin/develop`. */
  readonly ref: string;
  /** The name to show, such as `origin/develop`. */
  readonly name: string;
}

/** How a local branch relates to a remote, as it was last fetched. */
export type RemoteStatus =
  /** The branch only exists locally. */
  | { readonly kind: 'none' }
  /** A remote has a branch with the same name, but Git does not link the two. */
  | { readonly kind: 'unlinked' }
  /** The upstream was deleted. */
  | { readonly kind: 'gone'; readonly upstream: string }
  | {
    readonly kind: 'linked';
    /** The remote branch that Git links it to, such as `origin/feature`. */
    readonly upstream: string;
    /** False when the upstream is another branch, such as `origin/main` for `feature`. */
    readonly hasSameName: boolean;
    /** The number of commits that the upstream does not have. */
    readonly ahead: number;
    /** The number of commits that only the upstream has. */
    readonly behind: number;
  };

/** A branch in a list to choose from. */
export interface BranchSummary extends BranchBase {
  readonly isRemote: boolean;
  readonly lastAuthor: string;
  /** How long ago the last commit was made, such as `2 days ago`. */
  readonly lastCommitAge: string;
  /** Only for local branches, and only when it was asked for. */
  readonly remoteStatus?: RemoteStatus;
}

/** Runs Git in the repository and returns its trimmed output. */
export type GitRunner = (args: readonly string[]) => Promise<string>;

/**
 * Lists all local and remote branches.
 *
 * @param withRemoteStatus Also compares each local branch with its remote branch. Git has to
 * count commits for that, which can take a second in a large repository.
 */
export async function listBranches(
  git: GitRunner,
  withRemoteStatus = false,
): Promise<BranchSummary[]> {
  const upstreamFields = withRemoteStatus ? '%(upstream)%09%(upstream:track,nobracket)' : '%09';
  const output = await git([
    'for-each-ref',
    `--format=%(refname)%09%(symref)%09${upstreamFields}%09%(committerdate:relative)%09%(authorname)`,
    localPrefix,
    remotePrefix,
  ]);
  const lines = output.split(/\r?\n/).filter(Boolean).map((line) => line.split('\t'));
  const refs = new Set(lines.map(([ref]) => ref));
  const remotes = withRemoteStatus ? await listRemotes(git, refs) : [];
  return lines.flatMap(([ref, target, upstream, track, lastCommitAge = '', lastAuthor = '']) => {
    const isRemote = isRemoteBranch(ref);
    // Leaves out names such as `origin/HEAD`, which only refer to another branch.
    if (target && isRemote) {
      return [];
    }
    const remoteStatus = withRemoteStatus && !isRemote
      ? getRemoteStatus(toBase(ref).name, upstream, track, remotes, refs)
      : undefined;
    return [{ ...toBase(ref), isRemote, lastAuthor, lastCommitAge, remoteStatus }];
  });
}

/** @param track What Git says about the upstream, such as `ahead 1, behind 2` or `gone`. */
function getRemoteStatus(
  branch: string,
  upstream: string,
  track: string,
  remotes: readonly string[],
  refs: ReadonlySet<string>,
): RemoteStatus {
  const sameNameRefs = remotes.map((remote) => `${remotePrefix}${remote}/${branch}`);
  // The upstream can also be another local branch, which says nothing about a remote.
  if (!isRemoteBranch(upstream)) {
    return { kind: sameNameRefs.some((ref) => refs.has(ref)) ? 'unlinked' : 'none' };
  }
  const { name } = toBase(upstream);
  if (track === 'gone') {
    return { kind: 'gone', upstream: name };
  }
  return {
    kind: 'linked',
    upstream: name,
    hasSameName: sameNameRefs.includes(upstream),
    ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
  };
}

const localPrefix = 'refs/heads/';
const remotePrefix = 'refs/remotes/';
const mainBranches = ['develop', 'main', 'master'];

/**
 * Tells whether a branch to review is a remote one. Those are identified by their full name,
 * such as `refs/remotes/origin/feature`, and local branches by their short name.
 */
export function isRemoteBranch(branch: string): boolean {
  return branch.startsWith(remotePrefix);
}

/** Returns the full name of a branch to review. */
export function getBranchRef(branch: string): string {
  return isRemoteBranch(branch) ? branch : localPrefix + branch;
}

/** Returns the name to show for a branch to review. */
export function getBranchName(branch: string): string {
  return toBase(getBranchRef(branch)).name;
}

/**
 * Determines what a branch should be compared with, to show what happened in it.
 *
 * Git does not record the parent of a branch. This only looks for main branches, because
 * the commits do not show which of two feature branches is the parent of the other.
 *
 * @param branch A local branch, or the full name of a remote one.
 * @param chosenRef The full name of the base that the user chose for this branch.
 * @returns Undefined when there is nothing to compare with.
 */
export async function findBranchBase(
  git: GitRunner,
  branch: string,
  chosenRef?: string,
): Promise<BranchBase | undefined> {
  const { refs, defaultRefs } = await readRefs(git);
  const branchRef = getBranchRef(branch);
  if (!refs.has(branchRef)) {
    return undefined;
  }
  if (chosenRef !== undefined && refs.has(chosenRef)) {
    return toBase(chosenRef);
  }

  const remotes = await listRemotes(git, refs);
  // Prefer `origin`.
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  if (isRemoteBranch(branch)) {
    // The branch can be in a fork, whose main branches are often behind.
    const ownRemote = remotes
      .filter((name) => branch.startsWith(`${remotePrefix}${name}/`))
      .sort((left, right) => right.length - left.length)[0];
    const mainRefs = [remote, ownRemote].flatMap((name) => (name
      ? listMainRefs(refs, `${remotePrefix}${name}/`, defaultRefs.get(`${remotePrefix}${name}/HEAD`))
      : []));
    return findClosestMain(git, branchRef, mainRefs, refs);
  }

  const ownRemoteRef = remote && `${remotePrefix}${remote}/${branch}`;
  const defaultRef = remote && defaultRefs.get(`${remotePrefix}${remote}/HEAD`);

  // A main branch has no parent to compare with, so show what is not pushed yet.
  if (ownRemoteRef && refs.has(ownRemoteRef)
    && (isMainBranch(branch) || ownRemoteRef === defaultRef)) {
    return toBase(ownRemoteRef);
  }

  const recordedRef = await readRecordedBase(git, branch);
  if (recordedRef && refs.has(recordedRef)
    // VS Code also records the default branch when it does not know the base.
    && ![...defaultRefs.values()].includes(recordedRef)
    // It records the remote version of the branch itself when that was checked out.
    && recordedRef.split('/').slice(3).join('/') !== branch) {
    return toBase(recordedRef);
  }

  const remoteCandidates = remote
    ? listMainRefs(refs, `${remotePrefix}${remote}/`, defaultRef)
    : [];
  return findClosestMain(git, branchRef, remoteCandidates, refs);
}

/** Finds the closest remote main branch, or else the closest local one. */
async function findClosestMain(
  git: GitRunner,
  branchRef: string,
  remoteMainRefs: readonly string[],
  refs: ReadonlySet<string>,
): Promise<BranchBase | undefined> {
  const isOther = (ref: string): boolean => ref !== branchRef;
  const remoteCandidates = [...new Set(remoteMainRefs)].filter(isOther);
  const candidates = remoteCandidates.length > 0
    ? remoteCandidates
    : listMainRefs(refs, localPrefix).filter(isOther);
  const closest = await findClosest(git, branchRef, candidates);
  return closest === undefined ? undefined : toBase(closest);
}

async function readRefs(git: GitRunner): Promise<{
  refs: ReadonlySet<string>;
  /** Maps names such as `refs/remotes/origin/HEAD` to the default branch of that remote. */
  defaultRefs: ReadonlyMap<string, string>;
}> {
  const output = await git([
    'for-each-ref',
    '--format=%(refname)%09%(symref)',
    localPrefix,
    remotePrefix,
  ]);
  const refs = new Set<string>();
  const defaultRefs = new Map<string, string>();
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const [ref, target] = line.split('\t');
    if (target && ref.startsWith(remotePrefix) && ref.endsWith('/HEAD')) {
      defaultRefs.set(ref, target);
    } else {
      refs.add(ref);
    }
  }
  return { refs, defaultRefs };
}

/** Leaves out remotes that were never fetched. */
async function listRemotes(git: GitRunner, refs: ReadonlySet<string>): Promise<string[]> {
  return (await git(['remote'])).split(/\r?\n/).filter((remote) =>
    remote && [...refs].some((ref) => ref.startsWith(`${remotePrefix}${remote}/`)));
}

async function readRecordedBase(git: GitRunner, branch: string): Promise<string | undefined> {
  const name = await git([
    'config',
    '--default',
    '',
    '--get',
    `branch.${branch}.vscode-merge-base`,
  ]);
  return name ? remotePrefix + name : undefined;
}

/** Lists the main branches under a prefix, in order of preference. */
function listMainRefs(
  refs: ReadonlySet<string>,
  prefix: string,
  defaultRef?: string,
): string[] {
  const releases = [...refs].filter((ref) => ref.startsWith(`${prefix}release/`));
  const preferred = [
    ...(defaultRef ? [defaultRef] : []),
    ...mainBranches.map((name) => prefix + name),
    ...releases,
  ];
  return [...new Set(preferred)].filter((ref) => refs.has(ref));
}

/** Returns the candidate that lacks the fewest commits of the branch. The first wins a tie. */
async function findClosest(
  git: GitRunner,
  branchRef: string,
  candidates: readonly string[],
): Promise<string | undefined> {
  if (candidates.length < 2) {
    return candidates[0];
  }
  let closest: { ref: string; distance: number } | undefined;
  for (const ref of candidates) {
    const distance = Number(await git(['rev-list', '--count', `${ref}..${branchRef}`, '--']));
    if (!closest || distance < closest.distance) {
      closest = { ref, distance };
    }
  }
  return closest?.ref;
}

function isMainBranch(branch: string): boolean {
  return mainBranches.includes(branch) || branch.startsWith('release/');
}

function toBase(ref: string): BranchBase {
  const prefix = ref.startsWith(localPrefix) ? localPrefix : remotePrefix;
  return { ref, name: ref.slice(prefix.length) };
}
