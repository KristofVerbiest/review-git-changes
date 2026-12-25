const assert = require('node:assert/strict');
const test = require('node:test');
const { DiffContentStore, isDiffContentSupported } = require('../out/core/diffContent.js');

test('serves content until it is released, and tells when it changes', () => {
  const store = new DiffContentStore();
  assert.equal(store.set('review://file.ts', ''), false);
  assert.equal(store.set('review://file.ts', ''), false);
  assert.equal(store.set('review://file.ts', 'new'), true);
  assert.equal(store.get('review://file.ts'), 'new');

  store.release('review://file.ts');
  assert.throws(() => store.get('review://file.ts'), /Diff is no longer available/);
});

test('identifies whether content can be shown as a text diff', () => {
  assert.equal(isDiffContentSupported(undefined), true);
  assert.equal(isDiffContentSupported(Buffer.from('text\n')), true);
  assert.equal(isDiffContentSupported(Buffer.from([0, 1, 2])), false);
  assert.equal(isDiffContentSupported(Buffer.from([0xff, 0xfe])), false);
});
