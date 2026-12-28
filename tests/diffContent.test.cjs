const assert = require('node:assert/strict');
const test = require('node:test');
const { areImages, DiffContentStore, isDiffContentSupported } = require('../out/core/diffContent.js');

test('serves content until it is released, and tells when it changes', () => {
  const store = new DiffContentStore();
  assert.equal(store.set('review://file.ts', Buffer.from('')), false);
  assert.equal(store.set('review://file.ts', Buffer.from('')), false);
  assert.equal(store.set('review://file.ts', Buffer.from('new')), true);
  assert.equal(store.get('review://file.ts').toString(), 'new');

  store.release('review://file.ts');
  assert.throws(() => store.get('review://file.ts'), /Diff is no longer available/);
});

test('identifies whether content can be shown as a text diff', () => {
  assert.equal(isDiffContentSupported(undefined), true);
  assert.equal(isDiffContentSupported(Buffer.from('text\n')), true);
  assert.equal(isDiffContentSupported(Buffer.from([0, 1, 2])), false);
  assert.equal(isDiffContentSupported(Buffer.from([0xff, 0xfe])), false);
});

test('identifies images by their name and content', () => {
  const binary = Buffer.from([0x89, 0]);
  const pointer = Buffer.from('version https://git-lfs.github.com/spec/v1\n');
  const check = (name, beforeContent, afterContent) => areImages(name, { beforeContent, afterContent });
  assert.equal(check('src/a.PNG', binary, binary), true);
  assert.equal(check('a.jpeg', undefined, binary), true);
  assert.equal(check('a.webp', binary, undefined), true);
  assert.equal(check('a.bin', binary, binary), false);
  assert.equal(check('png', binary, binary), false);
  assert.equal(check('a.png', pointer, pointer), false);
  assert.equal(check('a.png', pointer, binary), false);
  assert.equal(check('a.png', undefined, undefined), false);
});
