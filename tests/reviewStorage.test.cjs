const assert = require('node:assert/strict');
const test = require('node:test');
const { getBranchPairKey, getLegacyStorageKey } = require('../out/storage/reviewState.js');
const { ReviewStorage } = require('../out/storage/reviewStorage.js');
const { getReviewedFileKey } = require('../out/review/reviewTree.js');
const { createMemento } = require('./helpers/memento.cjs');

const comparison = {
  mode: 'branch', baseRevision: 'base', targetRevision: 'new', baseBranch: 'main', targetBranch: 'feature',
  files: ['a.txt', 'b.txt'].map((path) => ({
    path, status: 'modified', previousContent: Buffer.from('old'), currentContent: Buffer.from('one\ntwo'),
  })),
};
const oldThread = (id) => ({
  id, path: 'a.txt', side: 'after', startLine: 1, endLine: 1, resolved: false,
  comments: [{ body: id, author: 'You', timestamp: 0 }],
});

const history = (overrides = {}) => ({
  branches: ['develop', 'feature', 'main'],
  listRevisions: async () => [],
  listBaseRevisions: async () => [],
  // The files in these tests include their own contents.
  readContents: async (files) => new Map(files.map((file) => [file, file])),
  ...overrides,
});

function createStorage() {
  const comments = createMemento();
  const reviewed = createMemento();
  return { comments, reviewed, storage: new ReviewStorage(comments, reviewed) };
}

test('merges old comments of all known commits once', async () => {
  const { comments, storage } = createStorage();
  for (const revision of ['new', 'older', 'unknown']) {
    const oldKey = getLegacyStorageKey('/repo', { ...comparison, targetRevision: revision });
    await comments.update(`review-comments:${oldKey}`, [oldThread(revision)]);
  }

  await storage.migrate('/repo', 'key', comparison, history({ listRevisions: async () => ['new', 'older'] }));
  const threads = storage.getThreads('key');
  assert.deepEqual(threads.map(({ id }) => id), ['new', 'older']);
  assert.deepEqual(threads[0].anchor.lines, ['two']);

  await storage.saveThreads('key', []);
  await storage.migrate('/repo', 'key', comparison, history({ listRevisions: async () => ['new', 'older'] }));
  assert.deepEqual(storage.getThreads('key'), []);
});

test('finds old comments of a branch that had another base commit', async () => {
  const { comments, storage } = createStorage();
  const oldKey = getLegacyStorageKey('/repo', {
    ...comparison, baseRevision: 'old base', targetRevision: 'older',
  });
  await comments.update(`review-comments:${oldKey}`, [oldThread('old')]);

  await storage.migrate('/repo', 'key', comparison, history({
    listRevisions: async () => ['new', 'older'],
    listBaseRevisions: async () => ['old base'],
  }));
  assert.deepEqual(storage.getThreads('key').map(({ id }) => id), ['old']);
});

test('searches for old comments of a branch only once', async () => {
  const { comments, storage } = createStorage();
  await comments.update('review-comments:reviewed-files:other', [oldThread('other')]);
  let searches = 0;
  const counting = history({ listRevisions: async () => { searches++; return []; } });

  await storage.migrate('/repo', 'key', comparison, counting);
  await storage.migrate('/repo', 'key', comparison, counting);
  assert.equal(searches, 1);
});

test('merges the comments and ticks of all pairs with the same branch', async () => {
  const { comments, storage } = createStorage();
  const ticks = comparison.files.map((file) => getReviewedFileKey(file, file));
  for (const [index, base] of ['develop', 'main'].entries()) {
    const pairKey = getBranchPairKey('/repo', 'feature', base);
    await storage.saveThreads(pairKey, [oldThread(base)]);
    await storage.saveReviewedFiles(pairKey, [ticks[index]]);
  }
  await storage.saveThreads(getBranchPairKey('/repo', 'other', 'main'), [oldThread('other')]);
  // This comment was already carried over, and then deleted.
  await comments.update(
    `review-comments:${getLegacyStorageKey('/repo', comparison)}`,
    [oldThread('deleted')],
  );

  await storage.migrate('/repo', 'key', comparison, history());
  assert.deepEqual(storage.getThreads('key').map(({ id }) => id), ['develop', 'main']);
  assert.deepEqual(storage.getReviewedFiles('key'), ticks);
});

test('does not list commits when there are no old comments', async () => {
  const { storage } = createStorage();
  await storage.migrate('/repo', 'key', comparison, history({
    listRevisions: async () => assert.fail('listed commits'),
    listBaseRevisions: async () => assert.fail('listed commits'),
  }));
});

test('carries over ticks only when the content is certain to be the same', async () => {
  const { reviewed, storage } = createStorage();
  const oldTicks = [JSON.stringify(['a.txt', 'revision'])];
  await reviewed.update(getLegacyStorageKey('/repo', comparison), oldTicks);
  await storage.migrate('/repo', 'key', comparison, history());
  assert.deepEqual(storage.getReviewedFiles('key'), [getReviewedFileKey(comparison.files[0], comparison.files[0])]);

  const local = { mode: 'uncommitted', baseRevision: 'base', files: comparison.files };
  await reviewed.update(getLegacyStorageKey('/repo', local), [JSON.stringify(['a.txt', 'unstaged'])]);
  await storage.migrate('/repo', 'local', local, history());
  assert.deepEqual(storage.getReviewedFiles('local'), []);
});

test('refuses data from a newer version instead of overwriting it', async () => {
  const { comments, storage } = createStorage();
  await comments.update('comments:key', { version: 3, threads: [] });
  assert.throws(() => storage.getThreads('key'), /newer version/);
});
