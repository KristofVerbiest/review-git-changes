const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DiffContentSession,
  DiffContentStore,
  isDiffContentSupported,
  UnsupportedDiffContentError,
} = require('../out/diffContent.js');

test('diff sessions release every registered URI together', () => {
  const store = new DiffContentStore();
  const session = new DiffContentSession(store);
  session.register('review://one/before', 'one.ts', Buffer.from('before'));
  session.register('review://one/after', 'one.ts', Buffer.from('after'));

  session.releaseAll();
  assert.throws(() => store.get('review://one/before'), /no longer available/);
  assert.throws(() => store.get('review://one/after'), /no longer available/);
});

test('serves registered text and empty sides and releases closed documents', () => {
  const store = new DiffContentStore();
  store.register('review://one/before/file.ts', 'file.ts', Buffer.from('before\n'));
  store.register('review://one/after/file.ts', 'file.ts', undefined);

  assert.equal(store.get('review://one/before/file.ts'), 'before\n');
  assert.equal(store.get('review://one/after/file.ts'), '');

  store.release('review://one/before/file.ts');
  assert.throws(
    () => store.get('review://one/before/file.ts'),
    /no longer available/,
  );
});

test('rejects binary and non-UTF-8 data instead of corrupting the text diff', () => {
  const store = new DiffContentStore();

  assert.throws(
    () => store.register('review://binary', 'image.png', Buffer.from([0, 1, 2])),
    (error) => error instanceof UnsupportedDiffContentError,
  );
  assert.throws(
    () => store.register('review://invalid', 'legacy.txt', Buffer.from([0xff, 0xfe])),
    (error) => error instanceof UnsupportedDiffContentError,
  );
});

test('identifies whether content can be shown as a text diff', () => {
  assert.equal(isDiffContentSupported(undefined), true);
  assert.equal(isDiffContentSupported(Buffer.from('text\n')), true);
  assert.equal(isDiffContentSupported(Buffer.from([0, 1, 2])), false);
  assert.equal(isDiffContentSupported(Buffer.from([0xff, 0xfe])), false);
});
