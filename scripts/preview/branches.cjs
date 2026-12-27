// Made-up branches for the preview, with an active branch that has a long name.
const activeBranch = 'feature/discounts-for-returning-customers';

const local = ['feature/export', activeBranch, 'feature/search', 'main', 'tidy-up'];
const remote = ['origin/feature/export', 'origin/main'];

const toBranch = (prefix, isRemote) => (name) => ({
  ref: prefix + name, name, isRemote, lastAuthor: 'Ann Example', lastCommitAge: '2 days ago',
});

const branches = [
  ...local.map(toBranch('refs/heads/', false)),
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

module.exports = { branches, controls };
