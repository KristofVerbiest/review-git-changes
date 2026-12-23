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

/** Holds back a call until the test releases it. */
function createGate() {
  let release;
  let reached;
  const released = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { reached = resolve; });
  return { release, started, wait: () => { reached(); return released; } };
}

function createSession(overrides = {}) {
  const calls = { local: 0 };
  const engine = {
    listLocalBranches: async () => ['feature', 'main'],
    getCurrentBranch: async () => 'feature',
    listCommitsOnBranch: async () => [{ revision: 'c2', subject: 'Two' }, { revision: 'c1', subject: 'One' }],
    getUncommittedChanges: async () => { calls.local++; return comparison('uncommitted', 'local.txt'); },
    compareBranches: async (targetBranch, baseBranch) => ({ ...comparison('branch', 'branch.txt'), targetBranch, baseBranch }),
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
    () => states.push(session.state),
  );
  return { calls, engine, session, states, storage };
}

const paths = (session) => session.getFiles().map((file) => file.path);

test('selects sensible defaults on the first load', async () => {
  const { session } = createSession();
  await session.select({});

  const { mode, currentBranch, targetBranch, baseBranch, selectedCommit } = session.state.selection;
  assert.deepEqual(
    { mode, currentBranch, targetBranch, baseBranch, selectedCommit },
    { mode: 'local', currentBranch: 'feature', targetBranch: 'feature', baseBranch: 'main', selectedCommit: 'c2' },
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
