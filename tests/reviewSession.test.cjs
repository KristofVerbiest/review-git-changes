const assert = require('node:assert/strict');
const test = require('node:test');
const { ReviewSession } = require('../out/review/reviewSession.js');
const { ReviewStorage } = require('../out/storage/reviewStorage.js');
const { createMemento } = require('./helpers/memento.cjs');

function change(path) {
  return { path, status: 'modified', before: { objectId: 'a' }, after: { objectId: 'b' } };
}

function comparison(mode, ...paths) {
  return { mode, baseRevision: 'base', targetRevision: 'target', files: paths.map(change) };
}

const bases = ['feature', 'main', 'release/1'].map((name) => ({ ref: `refs/heads/${name}`, name }));

/** Holds back a call until the test releases it. */
function createGate() {
  let release;
  let reached;
  const released = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { reached = resolve; });
  return { release, started, wait: () => { reached(); return released; } };
}

function createSession(overrides = {}, fetchBranch = async () => {}) {
  const calls = { local: 0 };
  const engine = {
    listLocalBranches: async () => ['feature', 'main'],
    getCurrentBranch: async () => 'feature',
    readContents: async (files) => new Map(files.map((file) => [file, {
      beforeContent: Buffer.from(file.before.objectId),
      afterContent: Buffer.from(file.after.objectId ?? 'disk'),
      version: file.after.version,
    }])),
    getLocalChanges: async () => { calls.local++; return comparison('local', 'local.txt'); },
    findBranchBase: async (branch, chosenRef) => bases.find(({ ref }) => ref === (chosenRef ?? 'refs/heads/main')),
    listAllBranches: async () => bases,
    compareBranches: async (targetBranch, base) => ({ ...comparison('branch', 'branch.txt'), targetBranch, baseBranch: base.name }),
    readWorkspaceState: async () => ({ commit: 'target', branch: 'feature', hasUncommittedChanges: false }),
    readUnchangedFiles: async (filePaths) => filePaths.map((path) => ({ ...change(path), status: 'unchanged' })),
    ...overrides,
  };
  const storage = new ReviewStorage(createMemento(), createMemento());
  const states = [];
  const threads = [];
  const session = new ReviewSession(
    '/repository',
    engine,
    storage,
    { getThreads: () => threads },
    fetchBranch,
    () => states.push(session.state),
  );
  return { calls, engine, session, states, storage, threads };
}

const paths = (session) => session.getFiles().map((file) => file.path);

test('selects sensible defaults on the first load', async () => {
  const { session } = createSession();
  await session.select({});

  assert.deepEqual(session.state.target, { mode: 'local', targetBranch: 'feature' });
  assert.deepEqual(paths(session), ['local.txt']);
});

test('switching mode during a refresh discards the result of the refresh', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  engine.getLocalChanges = async () => { await gate.wait(); return comparison('local', 'late.txt'); };

  const refresh = session.refresh();
  await gate.started;
  await session.select({ mode: 'branch' });
  gate.release();
  await refresh;

  assert.deepEqual(paths(session), ['branch.txt']);
  assert.equal(session.state.review.title, 'feature vs main');
});

test('switching mode during a refresh still picks up new branches', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  engine.listLocalBranches = async () => ['feature', 'main', 'new'];
  engine.getLocalChanges = async () => { await gate.wait(); return comparison('local'); };

  const refresh = session.refresh();
  await gate.started;
  await session.select({ mode: 'branch' });
  gate.release();
  await refresh;

  assert.deepEqual(session.state.options.branches, ['feature', 'main', 'new']);
});

test('changes during a load cause one more load instead of restarting it', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  let loads = 0;
  engine.getLocalChanges = async () => {
    if (++loads === 1) await gate.wait();
    return comparison('local', `load-${loads}.txt`);
  };

  void session.refresh();
  await gate.started;
  await session.refresh();
  await session.refresh();
  gate.release();
  await session.settled();

  assert.equal(loads, 2);
  assert.deepEqual(paths(session), ['load-2.txt']);
});

test('a refresh keeps the review visible, and another target clears it', async () => {
  const { session, states } = createSession();
  await session.select({});

  states.length = 0;
  await session.refresh();
  assert.ok(states.every(({ review }) => review));

  states.length = 0;
  await session.select({ mode: 'branch' });
  assert.equal(states[0].review, undefined);
  assert.equal(states[0].loading, true);
  assert.equal(states.at(-1).review.title, 'feature vs main');
});

test('a target that cannot be loaded rejects, shows the reason, and keeps the options', async () => {
  const { session } = createSession({
    getLocalChanges: async () => { throw new Error('Cannot read.'); },
  });

  await assert.rejects(session.select({}), /Cannot read/);
  assert.equal(session.state.review, undefined);
  assert.equal(session.state.message, 'Cannot read.');
  assert.deepEqual(session.state.options.branches, ['feature', 'main']);
  await session.select({ mode: 'branch' });
  assert.deepEqual(paths(session), ['branch.txt']);
});

test('a failed refresh does not keep the review of a deleted branch', async () => {
  const { session, engine } = createSession();
  await session.select({ mode: 'branch' });
  engine.listLocalBranches = async () => ['main'];
  engine.getCurrentBranch = async () => 'main';
  engine.compareBranches = async () => { throw new Error('Cannot compare.'); };

  await session.refresh();
  assert.equal(session.state.review, undefined);
  assert.equal(session.state.message, 'Cannot compare.');
});

/** Changes which branch is checked out. Without a name, it is a commit, as during a rebase. */
async function checkOut(session, engine, branch) {
  engine.getCurrentBranch = async () => branch;
  await session.refresh();
}

test('the target follows the active branch, also while another mode is shown', async () => {
  const { session, engine } = createSession();
  await session.select({});
  await checkOut(session, engine, 'main');
  await session.select({ mode: 'branch' });
  assert.equal(session.state.review.title, 'main vs main');
  assert.equal(session.state.options.activeBranch, 'main');

  await checkOut(session, engine, 'feature');
  assert.equal(session.state.review.title, 'feature vs main');

  // The active branch gets another name.
  engine.listLocalBranches = async () => ['main', 'renamed'];
  await checkOut(session, engine, 'renamed');
  assert.equal(session.state.review.title, 'renamed vs main');
});

test('another branch than the active one stays selected after a checkout', async () => {
  const { session, engine } = createSession({ listLocalBranches: async () => ['feature', 'main', 'other'] });
  await session.select({ mode: 'branch' });
  await session.select({ targetBranch: 'other' });
  await checkOut(session, engine, 'main');
  assert.equal(session.state.target.targetBranch, 'other');

  await session.select({ mode: 'local' });
  await session.select({ mode: 'branch' });
  assert.equal(session.state.target.targetBranch, 'other');

  // It follows again once it is the active branch.
  await checkOut(session, engine, 'other');
  await checkOut(session, engine, 'feature');
  assert.equal(session.state.target.targetBranch, 'feature');
});

test('a remote branch stays selected when the local one with its name is no longer active', async () => {
  const remoteFeature = { ref: 'refs/remotes/origin/feature', name: 'origin/feature' };
  const { session, engine } = createSession({ listAllBranches: async () => [...bases, remoteFeature] });
  await session.select({ mode: 'branch' });
  await session.select({ targetBranch: remoteFeature.ref });
  await checkOut(session, engine, 'main');
  assert.equal(session.state.target.targetBranch, remoteFeature.ref);
});

test('the target stays the same during a rebase, and follows the next active branch', async () => {
  const { session, engine } = createSession({ listLocalBranches: async () => ['a-first', 'feature', 'main'] });
  await session.select({ mode: 'branch' });
  await checkOut(session, engine, undefined);
  assert.equal(session.state.target.targetBranch, 'feature');
  assert.equal(session.state.options.activeBranch, undefined);
  await session.refresh();
  assert.equal(session.state.target.targetBranch, 'feature');

  await checkOut(session, engine, 'main');
  assert.equal(session.state.target.targetBranch, 'main');
});

test('without an active branch at the start, the first active branch is followed', async () => {
  const { session, engine } = createSession({ getCurrentBranch: async () => undefined });
  await session.select({ mode: 'branch' });
  await checkOut(session, engine, 'main');
  assert.equal(session.state.target.targetBranch, 'main');
});

test('a checkout during a load is followed afterwards', async () => {
  const gate = createGate();
  const { session, engine } = createSession();
  const { compareBranches } = engine;
  engine.compareBranches = async (...args) => { await gate.wait(); return compareBranches(...args); };
  const loading = session.select({ mode: 'branch' });
  await gate.started;
  await checkOut(session, engine, 'main');
  gate.release();
  await loading;
  await session.settled();
  assert.equal(session.state.review.title, 'main vs main');
});

test('follows a checkout that happened since the last review', async () => {
  const open = async (last) => {
    const { session, storage } = createSession({ getCurrentBranch: async () => 'main' });
    await storage.saveLastReview('/repository', last);
    await session.openLastReview();
    return session.state.target.targetBranch;
  };
  const target = { mode: 'branch', targetBranch: 'feature' };
  assert.equal(await open({ target, activeBranch: 'feature' }), 'main');
  assert.equal(await open({ target, activeBranch: 'other' }), 'feature');
  // No branch was checked out at that time.
  assert.equal(await open({ target }), 'feature');
});

test('remembers a chosen base per branch, and keeps the ticks', async () => {
  const { session } = createSession();
  await session.select({ mode: 'branch' });
  assert.equal(session.state.options.base.name, 'main');
  await session.setReviewed(session.getFiles()[0].id, true);
  assert.deepEqual(
    (await session.listBases('feature')).map(({ name }) => name),
    ['main', 'release/1'],
  );

  await session.chooseBase('feature', bases[2].ref);
  assert.equal(session.state.review.title, 'feature vs release/1');
  assert.equal(session.state.review.reviewedFiles.size, 1);

  await session.select({ targetBranch: 'main' });
  assert.notEqual(session.state.options.base?.name, 'release/1');
  await session.select({ targetBranch: 'feature' });
  assert.equal(session.state.options.base.name, 'release/1');

  await session.chooseBase('feature', undefined);
  assert.equal(session.state.options.base.name, 'main');
});

test('never shows the base of another branch', async () => {
  const { session, states } = createSession();
  await session.select({ mode: 'branch' });
  states.length = 0;
  await session.select({ targetBranch: 'main' });
  assert.equal(states[0].options.base, undefined);
});

/** Creates a session where branches are compared with `origin/main`. */
function createRemoteSession(fetchBranch) {
  const base = { ref: 'refs/remotes/origin/main', name: 'origin/main' };
  return createSession({ findBranchBase: async () => base }, fetchBranch);
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test('shows a branch review before fetching, and updates it afterwards', async () => {
  const gate = createGate();
  const fetched = [];
  const { session, engine } = createRemoteSession(async (...args) => {
    fetched.push(args);
    await gate.wait();
  });
  await session.select({});
  assert.deepEqual(fetched, []);

  await session.select({ mode: 'branch' });
  assert.deepEqual(paths(session), ['branch.txt']);
  assert.deepEqual(fetched, [['refs/remotes/origin/main', true]]);

  engine.compareBranches = async () => comparison('branch', 'fetched.txt');
  gate.release();
  await nextTurn();
  await session.settled();
  assert.deepEqual(paths(session), ['fetched.txt']);
  assert.equal(session.state.warning, undefined);
});

test('only fetches again when the user asks for it', async () => {
  const fetched = [];
  const { session } = createRemoteSession(async (_ref, silent) => { fetched.push(silent); });
  await session.select({ mode: 'branch' });
  await nextTurn();
  await session.settled();
  await session.refresh();
  await session.select({ mode: 'local' });
  await session.select({ mode: 'branch' });
  await nextTurn();
  assert.deepEqual(fetched, [true]);

  await session.update();
  assert.deepEqual(fetched, [true, false]);
});

test('keeps the review and warns while fetching fails', async () => {
  let online = false;
  const { session } = createRemoteSession(async () => {
    if (!online) throw new Error('No connection.');
  });
  await session.select({ mode: 'branch' });
  await nextTurn();
  assert.deepEqual(paths(session), ['branch.txt']);
  assert.deepEqual(session.state.warning, {
    text: 'Could not fetch origin/main',
    details: 'No connection.',
  });

  await session.select({ mode: 'local' });
  assert.equal(session.state.warning, undefined);
  await session.select({ mode: 'branch' });
  assert.ok(session.state.warning);

  online = true;
  await session.update();
  assert.equal(session.state.warning, undefined);
});

const remoteFeature = { ref: 'refs/remotes/origin/feature', name: 'origin/feature' };

test('fetches a remote branch and its base, and updates the review once', async () => {
  const fetched = [];
  const { session, engine } = createRemoteSession(async (ref) => { fetched.push(ref); });
  engine.listAllBranches = async () => [...bases, remoteFeature];
  let loads = 0;
  const { compareBranches } = engine;
  engine.compareBranches = (...args) => { loads++; return compareBranches(...args); };

  await session.select({ mode: 'branch', targetBranch: remoteFeature.ref });
  assert.equal(session.state.review.title, 'origin/feature vs origin/main');
  assert.equal(session.state.review.shortTitle, 'origin/feature');
  await nextTurn();
  await session.settled();
  assert.deepEqual(fetched, [remoteFeature.ref, 'refs/remotes/origin/main']);
  assert.equal(loads, 2);
});

test('still fetches the base when the remote branch cannot be fetched', async () => {
  const fetched = [];
  const { session, engine } = createRemoteSession(async (ref) => {
    fetched.push(ref);
    if (ref === remoteFeature.ref) throw new Error('Deleted.');
  });
  engine.listAllBranches = async () => [...bases, remoteFeature];
  await session.select({ mode: 'branch', targetBranch: remoteFeature.ref });
  await nextTurn();
  await session.settled();

  assert.equal(fetched.length, 2);
  assert.deepEqual(paths(session), ['branch.txt']);
  assert.deepEqual(session.state.warning, { text: 'Could not fetch origin/feature', details: 'Deleted.' });
});

test('a remote branch that no longer exists is replaced', async () => {
  const { session, engine } = createSession();
  engine.listAllBranches = async () => [...bases, remoteFeature];
  await session.select({ mode: 'branch', targetBranch: remoteFeature.ref });
  assert.equal(session.state.target.targetBranch, remoteFeature.ref);

  engine.listAllBranches = async () => bases;
  await session.refresh();
  // The fetch can have started a refresh too.
  await session.settled();
  assert.equal(session.state.target.targetBranch, 'feature');
});

test('does not fetch a local base', async () => {
  const { session } = createSession({}, async () => assert.fail('fetched'));
  await session.select({ mode: 'branch' });
  await session.update();
  assert.equal(session.state.warning, undefined);
});

test('a disposed session ignores the result of a fetch', async () => {
  const gate = createGate();
  const { session, states } = createRemoteSession(() => gate.wait());
  await session.select({ mode: 'branch' });
  session.dispose();
  states.length = 0;
  gate.release();
  await nextTurn();
  assert.equal(states.length, 0);
});

test('explains why a branch review is empty', async () => {
  const { session, engine } = createSession();
  engine.compareBranches = async (targetBranch, base) => ({
    ...comparison('branch'), baseRevision: 'target', targetBranch, baseBranch: base.name,
  });
  await session.select({ mode: 'branch' });
  assert.equal(session.state.message, 'No changes vs main');

  engine.findBranchBase = async () => undefined;
  await session.refresh();
  assert.equal(session.state.review, undefined);
  assert.match(session.state.message, /No base branch found/);
});

test('ticks are saved and survive a refresh', async () => {
  const { session, storage } = createSession();
  await session.select({});
  await session.setReviewed(session.getFiles()[0].id, true);
  await session.refresh();

  assert.equal(session.state.review.reviewedFiles.size, 1);
  assert.equal(storage.getReviewedFiles(session.state.review.key).length, 1);
});

test('does not read files until their content is needed', async () => {
  const { session, engine } = createSession({ getLocalChanges: async () => comparison('local', 'a.txt', 'b.txt') });
  const read = [];
  const { readContents } = engine;
  engine.readContents = async (files) => { read.push(files.map(({ path }) => path)); return readContents(files); };

  await session.select({});
  assert.deepEqual(read, []);
  await session.setReviewed('file:modified:b.txt', true);
  await session.refresh();
  assert.deepEqual(read, [['b.txt'], ['b.txt']]);
  assert.deepEqual([...session.state.review.reviewedFiles.keys()], ['file:modified:b.txt']);
});

test('does not tick a file that changed after it was loaded', async () => {
  let version = '1';
  const onDisk = (path) => ({ ...change(path), stagingState: 'unstaged', after: { version } });
  const { session, engine, storage } = createSession({
    getLocalChanges: async () => ({ ...comparison('local'), files: [onDisk('a.txt')] }),
  });
  await session.select({});
  const { readContents } = engine;
  engine.readContents = (files) => readContents(files.map((file) => file))
    .then((contents) => new Map([...contents].map(([file, value]) => [file, { ...value, version }])));
  version = '2';

  await assert.rejects(session.setReviewed('directory:all-changes', true), /a\.txt.*just changed/);
  assert.equal(session.state.review.reviewedFiles.size, 0);
  assert.deepEqual(storage.getReviewedFiles(session.state.review.key), []);
  await session.setReviewed('directory:all-changes', true);
  assert.equal(session.state.review.reviewedFiles.size, 1);
});

test('a tick that is set while the review is loaded again is kept', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  const { readContents } = engine;
  engine.readContents = async (files) => { await gate.wait(); return readContents(files); };
  const tick = session.setReviewed('directory:all-changes', true);
  await gate.started;
  await session.refresh();
  gate.release();
  await tick;
  assert.equal(session.state.review.reviewedFiles.size, 1);
});

test('files with a problem can be listed and ticked', async () => {
  const { session } = createSession({
    getLocalChanges: async () => ({
      ...comparison('local', 'a.txt'),
      files: [change('a.txt'), { path: 'nested', status: 'added', stagingState: 'untracked', problem: 'Nested' }],
    }),
  });
  await session.select({});
  await session.setReviewed('directory:all-changes', true);
  await session.refresh();
  assert.equal(session.state.review.reviewedFiles.size, 2);
});

test('a disposed session ignores late results and does not block waiting', async () => {
  const { session, engine, states } = createSession();
  await session.select({});
  const gate = createGate();
  engine.getLocalChanges = async () => { await gate.wait(); return comparison('local'); };
  const refresh = session.refresh();
  await gate.started;

  states.length = 0;
  session.dispose();
  await session.settled();
  gate.release();
  await refresh;
  assert.equal(states.length, 0);
});

const createThread = (path) => ({
  id: path, path, side: 'after', startLine: 0, anchor: { lines: ['b'], before: [], after: [] },
  comments: [{ author: 'You', body: 'Hi' }],
});

test('lists the files with comments that are not changed, in every review', async () => {
  const { session, threads } = createSession();
  await session.select({});
  const commentedPaths = () => session.state.review.commentedFiles.map(({ path }) => path);

  threads.push(createThread('local.txt'));
  await session.commentsChanged();
  assert.deepEqual(commentedPaths(), []);

  threads.push(createThread('b.txt'), createThread('a.txt'));
  await session.commentsChanged();
  assert.deepEqual(commentedPaths(), ['a.txt', 'b.txt']);

  await session.select({ mode: 'branch', targetBranch: 'main' });
  assert.deepEqual(commentedPaths(), ['a.txt', 'b.txt', 'local.txt']);
});

test('loads the contents of a changed file when it gets a comment', async () => {
  const { session, states, threads } = createSession();
  await session.select({});
  const { review } = session.state;
  assert.equal(review.contents.size, 0);

  states.length = 0;
  threads.push(createThread('local.txt'));
  await session.commentsChanged();
  assert.equal(review.contents.size, 1);
  assert.equal(states.length, 1);
});

test('notices a switch to another branch while there are comments, until it is dismissed', async () => {
  const { engine, session, states, threads } = createSession();
  await session.select({});
  await session.select({ mode: 'branch', targetBranch: 'main' });
  threads.push(createThread('a.txt'));
  await session.commentsChanged();
  assert.equal(session.hasSwitchedWithComments, false, 'there were no comments yet');

  await session.select({ targetBranch: 'feature' });
  assert.equal(session.hasSwitchedWithComments, true);
  await session.refresh();
  assert.equal(session.hasSwitchedWithComments, true);
  states.length = 0;
  session.dismissSwitch();
  assert.equal(session.hasSwitchedWithComments, false);
  assert.equal(states.length, 1);

  // The local changes are those of the active branch.
  await session.select({ mode: 'local' });
  await session.select({ mode: 'branch' });
  assert.equal(session.hasSwitchedWithComments, false);

  engine.getCurrentBranch = async () => 'main';
  await session.refresh();
  assert.equal(session.hasSwitchedWithComments, true, 'the review follows a checkout');

  threads.length = 0;
  await session.commentsChanged();
  assert.equal(session.hasSwitchedWithComments, false);
});

test('a rebase is not a switch, but another branch after it is', async () => {
  const { engine, session, threads } = createSession();
  threads.push(createThread('a.txt'));
  await session.select({});
  const checkOut = async (branch) => {
    engine.getCurrentBranch = async () => branch;
    await session.refresh();
    return session.hasSwitchedWithComments;
  };
  assert.equal(await checkOut(undefined), false);
  assert.equal(await checkOut('feature'), false);
  await checkOut(undefined);
  assert.equal(await checkOut('main'), true);
});

const groupRule = (name, ...include) => ({ name, include, exclude: [], collapsed: false });
const labels = (session) => session.state.review.tree.map(({ label }) => label);

test('changing the group rules only changes the tree, without loading again', async () => {
  const { calls, session } = createSession();
  await session.select({});
  await session.setReviewed(session.getFiles()[0].id, true);
  const { review } = session.state;

  session.setGroupRules([groupRule('Text', '*.txt'), groupRule('Code', '*.ts')]);
  assert.deepEqual(labels(session), ['Text', 'Code']);
  assert.deepEqual(paths(session), ['local.txt']);
  assert.equal(session.state.review.reviewedFiles, review.reviewedFiles);
  assert.equal(session.state.review.contents, review.contents);

  session.setGroupRules([]);
  assert.deepEqual(session.state.review.tree, review.tree);
  assert.equal(calls.local, 1);
});

test('a load that is running uses the group rules that are set in the meantime', async () => {
  const { session, engine } = createSession();
  const gate = createGate();
  engine.getLocalChanges = async () => { await gate.wait(); return comparison('local', 'local.txt'); };

  const load = session.select({});
  await gate.started;
  session.setGroupRules([groupRule('Text', '*.txt')]);
  gate.release();
  await load;

  assert.deepEqual(labels(session), ['Text']);
});

test('ticking a group ticks all its files, and nothing else', async () => {
  const { session, engine } = createSession();
  engine.getLocalChanges = async () => ({
    ...comparison('local', 'a.txt'),
    files: ['a.txt', 'b.txt', 'c.ts'].map((path) => change(path)),
  });
  await session.select({});
  session.setGroupRules([groupRule('Text', '*.txt')]);

  await session.setReviewed('group:Text', true);

  assert.deepEqual(
    session.getFiles().filter(({ id }) => session.state.review.reviewedFiles.has(id)).map(({ path }) => path),
    ['a.txt', 'b.txt'],
  );
});

test('a branch is still reviewed when the state of the workspace cannot be read', async () => {
  const { session } = createSession({ readWorkspaceState: async () => { throw new Error('Failed'); } });
  await session.select({ mode: 'branch' });

  assert.deepEqual(paths(session), ['branch.txt']);
  assert.deepEqual(session.state.review.workspaceDifference, { kind: 'unknown' });
});
