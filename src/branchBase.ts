/** A branch to compare with. */
export interface BranchBase {
  /** The full name, such as `refs/remotes/origin/develop`. */
  readonly ref: string;
  /** The name to show, such as `origin/develop`. */
  readonly name: string;
}

/** Runs Git in the repository and returns its trimmed output. */
export type GitRunner = (args: readonly string[]) => Promise<string>;

/** Lists all local and remote branches. */
export async function listBranches(git: GitRunner): Promise<BranchBase[]> {
  return [...(await readRefs(git)).refs].map(toBase);
}

const localPrefix = 'refs/heads/';
const remotePrefix = 'refs/remotes/';
const mainBranches = ['develop', 'main', 'master'];

/**
 * Determines what a local branch should be compared with, to show what happened in it.
 *
 * Git does not record the parent of a branch. This only looks for main branches, because
 * the commits do not show which of two feature branches is the parent of the other.
 *
 * @param chosenRef The full name of the base that the user chose for this branch.
 * @returns Undefined when there is nothing to compare with.
 */
export async function findBranchBase(
  git: GitRunner,
  branch: string,
  chosenRef?: string,
): Promise<BranchBase | undefined> {
  const { refs, defaultRefs } = await readRefs(git);
  const branchRef = localPrefix + branch;
  if (!refs.has(branchRef)) {
    return undefined;
  }
  if (chosenRef !== undefined && refs.has(chosenRef)) {
    return toBase(chosenRef);
  }

  const remote = await findRemote(git, refs);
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
  const candidates = remoteCandidates.length > 0
    ? remoteCandidates
    : listMainRefs(refs, localPrefix).filter((ref) => ref !== branchRef);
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

/** Prefers `origin`, and ignores remotes that were never fetched. */
async function findRemote(
  git: GitRunner,
  refs: ReadonlySet<string>,
): Promise<string | undefined> {
  const remotes = (await git(['remote'])).split(/\r?\n/).filter((remote) =>
    remote && [...refs].some((ref) => ref.startsWith(`${remotePrefix}${remote}/`)));
  return remotes.includes('origin') ? 'origin' : remotes[0];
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
