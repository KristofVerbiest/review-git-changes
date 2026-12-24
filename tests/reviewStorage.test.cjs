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
