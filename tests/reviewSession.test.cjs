const assert = require('node:assert/strict');
const test = require('node:test');
const { ReviewSession } = require('../out/reviewSession.js');
const { ReviewStorage } = require('../out/reviewStorage.js');
const { createMemento } = require('./helpers/memento.cjs');

function change(path) {
  return { path, status: 'modified', previousContent: Buffer.from('a'), currentContent: Buffer.from('b') };
}

function comparison(mode, ...paths) {
  return { mode, baseRevision: 'base', targetRevision: 'target', commit: 'c2', files: paths.map(change) };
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
    listCommitsOnBranch: async () => [{ revision: 'c2', subject: 'Two' }, { revision: 'c1', subject: 'One' }],
    getUncommittedChanges: async () => { calls.local++; return comparison('uncommitted', 'local.txt'); },
    findBranchBase: async (branch, chosenRef) => bases.find(({ ref }) => ref === (chosenRef ?? 'refs/heads/main')),
    listBranchBases: async () => bases,
    listMergeBases: async () => [],
    compareBranches: async (targetBranch, base) => ({ ...comparison('branch', 'branch.txt'), targetBranch, baseBranch: base.name }),
    listKnownRevisions: async () => [],
    readUnchangedFiles: async (filePaths) => filePaths.map((path) => ({ ...change(path), status: 'unchanged' })),
    compareCommit: async (commit) => ({ ...comparison('commit', 'commit.txt'), commit }),
    ...overrides,
  };
  const storage = new ReviewStorage(createMemento(), createMemento());
  const states = [];
  const session = new ReviewSession(
    '/repository',
    engine,
    storage,
    fetchBranch,
    () => states.push(session.state),
  );
  return { calls, engine, session, states, storage };
}

const paths = (session) => session.getFiles().map((file) => file.path);

test('selects sensible defaults on the first load', async () => {
  const { session } = createSession();
  await session.select({});

  const { mode, currentBranch, targetBranch, selectedCommit } = session.state.selection;
  assert.deepEqual(
    { mode, currentBranch, targetBranch, selectedCommit },
    { mode: 'local', currentBranch: 'feature', targetBranch: 'feature', selectedCommit: 'c2' },
  );
  assert.deepEqual(paths(session), ['local.txt']);
});

test('switching mode during a refresh discards the result of the refresh', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  engine.getUncommittedChanges = async () => { await gate.wait(); return comparison('uncommitted', 'late.txt'); };

  const refresh = session.refresh();
  await gate.started;
  await session.select({ mode: 'commit' });
  gate.release();
  await refresh;

  assert.deepEqual(paths(session), ['commit.txt']);
  assert.equal(session.state.review.title, 'Commit c2 vs first parent');
});

test('switching mode during a refresh still picks up new branches', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  engine.listLocalBranches = async () => ['feature', 'main', 'new'];
  engine.getUncommittedChanges = async () => { await gate.wait(); return comparison('uncommitted'); };

  const refresh = session.refresh();
  await gate.started;
  await session.select({ mode: 'commit' });
  gate.release();
  await refresh;

  assert.deepEqual(session.state.selection.branches, ['feature', 'main', 'new']);
});

test('changes during a load cause one more load instead of restarting it', async () => {
  const { session, engine } = createSession();
  await session.select({});
  const gate = createGate();
  let loads = 0;
  engine.getUncommittedChanges = async () => {
    if (++loads === 1) await gate.wait();
    return comparison('uncommitted', `load-${loads}.txt`);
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

test('a refresh keeps the review visible, and a new selection clears it', async () => {
  const { session, states } = createSession();
  await session.select({});

  states.length = 0;
  await session.refresh();
  assert.ok(states.every(({ review }) => review));

  states.length = 0;
  await session.select({ mode: 'branch' });
  assert.equal(states[0].review, undefined);
  assert.equal(states[0].message, 'Loading changes');
  assert.equal(states.at(-1).review.title, 'feature vs main');
});

test('a failed selection rejects, shows the reason, and keeps the choices', async () => {
  const { session } = createSession({
    getUncommittedChanges: async () => { throw new Error('Cannot read.'); },
  });

  await assert.rejects(session.select({}), /Cannot read/);
  assert.equal(session.state.review, undefined);
  assert.equal(session.state.message, 'Cannot read.');
  assert.deepEqual(session.state.selection.branches, ['feature', 'main']);
  await session.select({ mode: 'commit' });
  assert.deepEqual(paths(session), ['commit.txt']);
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

test('remembers a chosen base per branch, and keeps the ticks', async () => {
  const { session } = createSession();
  await session.select({ mode: 'branch' });
  assert.equal(session.state.selection.base.name, 'main');
  await session.setReviewed(session.getFiles()[0].id, true);
  assert.deepEqual(
    (await session.listBases('feature')).map(({ name }) => name),
    ['main', 'release/1'],
  );

  await session.chooseBase('feature', bases[2]);
  assert.equal(session.state.review.title, 'feature vs release/1');
  assert.equal(session.state.review.reviewedFileKeys.size, 1);

  await session.select({ targetBranch: 'main' });
  assert.notEqual(session.state.selection.base?.name, 'release/1');
  await session.select({ targetBranch: 'feature' });
  assert.equal(session.state.selection.base.name, 'release/1');

  await session.chooseBase('feature', undefined);
  assert.equal(session.state.selection.base.name, 'main');
});

test('never shows the base of another branch', async () => {
  const { session, states } = createSession();
  await session.select({ mode: 'branch' });
  states.length = 0;
  await session.select({ targetBranch: 'main' });
  assert.equal(states[0].selection.base, undefined);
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
    text: 'Could not fetch origin/main, so this review may be out of date.',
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
  assert.equal(session.state.message, 'All commits of feature are already in main.');

  engine.findBranchBase = async () => undefined;
  await session.refresh();
  assert.equal(session.state.review, undefined);
  assert.match(session.state.message, /Could not find a branch to compare "feature" with/);
});

test('ticks are saved and survive a refresh', async () => {
  const { session, storage } = createSession();
  await session.select({});
  await session.setReviewed(session.getFiles()[0].id, true);
  await session.refresh();

  assert.equal(session.state.review.reviewedFileKeys.size, 1);
  assert.equal(storage.getReviewedFiles(session.state.review.key).length, 1);
});

test('a disposed session ignores late results and does not block waiting', async () => {
  const { session, engine, states } = createSession();
  await session.select({});
  const gate = createGate();
  engine.getUncommittedChanges = async () => { await gate.wait(); return comparison('uncommitted'); };
  const refresh = session.refresh();
  await gate.started;

  states.length = 0;
  session.dispose();
  await session.settled();
  gate.release();
  await refresh;
  assert.equal(states.length, 0);
});

test('lists a commented file as soon as its discussion is opened again', async () => {
  const { session, storage } = createSession();
  const thread = {
    id: '1', path: 'other.txt', side: 'after', startLine: 0, endLine: 0, resolved: true,
    comments: [{ body: 'Hi', author: 'You', timestamp: 0 }],
  };
  await session.select({});
  await storage.saveThreads(session.state.review.key, [thread]);
  await session.commentsChanged();
  assert.deepEqual(session.state.review.commentedFiles, []);

  await storage.saveThreads(session.state.review.key, [{ ...thread, resolved: false }]);
  await session.commentsChanged();
  assert.deepEqual(session.state.review.commentedFiles.map(({ path }) => path), ['other.txt']);
});

test('does not depend on VS Code', () => {
  const { readFileSync } = require('node:fs');
  assert.doesNotMatch(readFileSync(require.resolve('../out/reviewSession.js'), 'utf8'), /require\("vscode"\)/);
});
