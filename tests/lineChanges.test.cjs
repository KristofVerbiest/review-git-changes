const assert = require('node:assert/strict');
const test = require('node:test');
const { getLineChangeCounts } = require('../out/lineChanges.js');

test('counts lines added to a file', () => {
  assert.deepEqual(
    getLineChangeCounts(Buffer.from('first\n'), Buffer.from('first\nsecond\nthird\n')),
    { added: 2, removed: 0 },
  );
});

test('counts removed and added lines in an edit', () => {
  assert.deepEqual(
    getLineChangeCounts(Buffer.from('before\nkeep\n'), Buffer.from('after\nkeep\n')),
    { added: 1, removed: 1 },
  );
});

test('counts complete file additions and deletions', () => {
  assert.deepEqual(getLineChangeCounts(undefined, Buffer.from('a\nb\n')), {
    added: 2,
    removed: 0,
  });
  assert.deepEqual(getLineChangeCounts(Buffer.from('a\nb\n'), undefined), {
    added: 0,
    removed: 2,
  });
});

test('counts lines when files do not end with a newline', () => {
  assert.deepEqual(getLineChangeCounts(undefined, Buffer.from('a\nb')), {
    added: 2,
    removed: 0,
  });
  assert.deepEqual(getLineChangeCounts(Buffer.from('a\nb'), Buffer.from('a\nb\nc')), {
    added: 1,
    removed: 0,
  });
});

test('ignores line-ending-only changes and returns no counts for binary content', () => {
  assert.deepEqual(
    getLineChangeCounts(Buffer.from('first\r\nsecond\r\n'), Buffer.from('first\nsecond\n')),
    { added: 0, removed: 0 },
  );
  assert.equal(getLineChangeCounts(Buffer.from([0, 1]), Buffer.from('text\n')), undefined);
});
