const assert = require('node:assert/strict');
const test = require('node:test');
const { ReviewStorage } = require('../out/storage/reviewStorage.js');
const { createMemento } = require('./helpers/memento.cjs');

test('refuses data from a newer version instead of overwriting it', async () => {
  const comments = createMemento();
  const storage = new ReviewStorage(comments, createMemento());
  await comments.update('comments:key', { version: 3, threads: [] });
  assert.throws(() => storage.getThreads('key'), /newer version/);
});

test('deletes the comments of all reviews, also in the obsolete format, and nothing else', async () => {
  const comments = createMemento();
  const storage = new ReviewStorage(comments, createMemento());
  const thread = (id) => ({ id, comments: [{ body: id, author: 'You', timestamp: 0 }] });
  await storage.saveThreads('one', [thread('a')]);
  await storage.saveThreads('two', [thread('b')]);
  await comments.update('review-comments:reviewed-files:old', [thread('a'), thread('c')]);
  await storage.saveChosenBase('one', 'refs/heads/main');
  await storage.saveLastReview('/repo', { target: { mode: 'local' } });
  await storage.saveReviewedFiles('one', ['tick']);
  assert.deepEqual(storage.getAllThreads().map(({ id }) => id).sort(), ['a', 'b', 'c']);

  await storage.deleteThreads('one');
  assert.deepEqual(storage.getThreads('one'), []);
  assert.equal(storage.getThreads('two').length, 1);

  await storage.deleteAllThreads();
  assert.deepEqual(storage.getAllThreads(), []);
  assert.deepEqual([...comments.keys()].sort(), ['base:one', 'last-review:/repo']);
  assert.deepEqual(storage.getReviewedFiles('one'), ['tick']);
});

test('remembers the active view config per repository, until the default view is chosen', async () => {
  const comments = createMemento();
  const storage = new ReviewStorage(comments, createMemento());
  await storage.saveActiveViewConfig('/repo', 'Impact');
  assert.equal(new ReviewStorage(comments, createMemento()).getActiveViewConfig('/repo'), 'Impact');
  assert.equal(storage.getActiveViewConfig('/other'), undefined);

  await storage.saveActiveViewConfig('/repo', undefined);
  assert.equal(storage.getActiveViewConfig('/repo'), undefined);
});
