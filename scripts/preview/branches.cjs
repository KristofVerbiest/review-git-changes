// Made-up branches for the preview, with an active branch that has a long name.
const activeBranch = 'feature/discounts-for-returning-customers';

const linked = (upstream, ahead, behind, hasSameName = true) =>
  ({ kind: 'linked', upstream, hasSameName, ahead, behind });

const local = {
  'feature/export': linked('origin/feature/export', 1, 4),
  [activeBranch]: linked(`origin/${activeBranch}`, 12, 345),
  'feature/from-main': linked('origin/main', 3, 0, false),
  'feature/search': { kind: 'none' },
  'feature/search-with-a-very-long-name': { kind: 'none' },
  main: linked('origin/main', 0, 7),
  'old-fix': { kind: 'gone', upstream: 'origin/old-fix' },
  'pushed-by-hand': { kind: 'unlinked' },
  'tidy-up': linked('origin/tidy-up', 0, 0),
};
const remote = ['origin/feature/export', 'origin/main'];

const toBranch = (prefix, isRemote) => (name) => ({
  ref: prefix + name, name, isRemote, lastAuthor: 'Ann Example', lastCommitAge: '2 days ago',
});

const branches = [
  ...Object.keys(local).map(toBranch('refs/heads/', false))
    .map((branch) => ({ ...branch, remoteStatus: local[branch.name] })),
  ...remote.map(toBranch('refs/remotes/', true)),
];

const controls = {
  type: 'controls',
  mode: 'branch',
  targetBranch: activeBranch,
  targetBranchName: activeBranch,
  activeBranch,
  base: { ref: 'refs/remotes/origin/main', name: 'origin/main' },
  commits: [],
  hasMoreCommits: false,
};

/** The message above the files, once with a long name and once with a button. */
const otherBranch = {
  type: 'status',
  message: '',
  workspaceNotice: { text: `Your workspace is on ${activeBranch}, not on this branch.`, offerLocalChanges: false },
};
const uncommitted = {
  type: 'status',
  message: '',
  workspaceNotice: { text: '12 files with uncommitted changes are not included.', offerLocalChanges: true },
};

module.exports = { branches, controls, otherBranch, uncommitted };
