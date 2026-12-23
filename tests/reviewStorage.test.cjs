const assert = require('node:assert/strict');
const test = require('node:test');
const { getLegacyStorageKey } = require('../out/reviewState.js');
const { ReviewStorage } = require('../out/reviewStorage.js');
const { getReviewedFileKey } = require('../out/reviewTree.js');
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

  await storage.migrate('/repo', 'key', comparison, async () => ['new', 'older']);
  const threads = storage.getThreads('key');
  assert.deepEqual(threads.map(({ id }) => id), ['new', 'older']);
  assert.deepEqual(threads[0].anchor.lines, ['two']);

  await storage.saveThreads('key', []);
  await storage.migrate('/repo', 'key', comparison, async () => ['new', 'older']);
  assert.deepEqual(storage.getThreads('key'), []);
});

test('does not list commits when there are no old comments', async () => {
  const { storage } = createStorage();
  await storage.migrate('/repo', 'key', comparison, async () => assert.fail('listed commits'));
});

test('carries over ticks only when the content is certain to be the same', async () => {
  const { reviewed, storage } = createStorage();
  const oldTicks = [JSON.stringify(['a.txt', 'revision'])];
  await reviewed.update(getLegacyStorageKey('/repo', comparison), oldTicks);
  await storage.migrate('/repo', 'key', comparison, async () => []);
  assert.deepEqual(storage.getReviewedFiles('key'), [getReviewedFileKey(comparison.files[0])]);

  const local = { mode: 'uncommitted', baseRevision: 'base', files: comparison.files };
  await reviewed.update(getLegacyStorageKey('/repo', local), [JSON.stringify(['a.txt', 'unstaged'])]);
  await storage.migrate('/repo', 'local', local, async () => []);
  assert.deepEqual(storage.getReviewedFiles('local'), []);
});

test('refuses data from a newer version instead of overwriting it', async () => {
  const { comments, storage } = createStorage();
  await comments.update('comments:key', { version: 3, threads: [] });
  assert.throws(() => storage.getThreads('key'), /newer version/);
});
