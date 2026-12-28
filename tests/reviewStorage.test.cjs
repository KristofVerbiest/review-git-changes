const assert = require('node:assert/strict');
const test = require('node:test');
const { ReviewStorage } = require('../out/storage/reviewStorage.js');
const { createMemento } = require('./helpers/memento.cjs');

test('refuses data from a newer version instead of overwriting it', async () => {
  const reviewedFiles = createMemento();
  const storage = new ReviewStorage(createMemento(), reviewedFiles);
  await reviewedFiles.update('reviewed:key', { version: 3, files: [] });
  assert.throws(() => storage.getReviewedFiles('key'), /newer version/);
});

test('deletes the comments of earlier versions, and nothing else', async () => {
  const choices = createMemento();
  const storage = new ReviewStorage(choices, createMemento());
  await choices.update('comments:one', { version: 2, threads: [] });
  await choices.update('review-comments:reviewed-files:old', []);
  await storage.saveChosenBase('one', 'refs/heads/main');
  await storage.saveLastReview('/repo', { target: { mode: 'local' } });
  await storage.saveReviewedFiles('one', ['tick']);

  await storage.deleteOldComments();
  assert.deepEqual([...choices.keys()].sort(), ['base:one', 'last-review:/repo']);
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
