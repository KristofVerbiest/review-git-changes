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
};

/** The message above the files, without and with a button. */
const otherBranch = {
  type: 'status',
  message: '',
  workspaceNotice: { text: 'Your workspace is not on this branch.', offerLocalChanges: false },
};
const uncommitted = {
  type: 'status',
  message: '',
  workspaceNotice: { text: 'Uncommitted changes are not included.', offerLocalChanges: true },
};

/** Every line about comments, and only the ones that most people see. */
const allComments = {
  type: 'comments',
  review: { text: '12 comments, 10 resolved', hasUnresolved: true },
  switched: { text: 'May be about another branch.' },
  unreadable: ['cart.ts-17.md', 'calculateShippingCostsForInternationalOrders.ts-1234.md']
    .map((name) => ({ path: name, name, canOpen: true })),
  deleted: { text: '2 comments deleted.', details: 'cart.ts-1\ncart.ts-2' },
};
const someComments = { type: 'comments', review: { text: '5 comments, 1 resolved', hasUnresolved: true }, unreadable: [] };
const noComments = { type: 'comments', unreadable: [] };

const copied = {
  text: 'Path copied. Paste it in the chat with your AI agent, and say what to do. For example: "Review my changes, and write your comments in this folder".',
};

module.exports = { allComments, copied, noComments, someComments, branches, controls, otherBranch, uncommitted };
