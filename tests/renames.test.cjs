const assert = require('node:assert/strict');
const test = require('node:test');
const { combineRenames: combine, combineStagedRenames, getOldName, getRenameAction, hasEdits, splitRename } = require('../out/git/renames.js');

/** The changes in these tests include their own contents. */
const combineRenames = (files) => combine(files, new Map(files.map((file) => [file, file])));

const lines = (count, prefix = 'line') =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index}\n`).join('');
const deleted = (path, text, stagingState = 'unstaged') => ({
  path, status: 'deleted', stagingState, previous: { objectId: text }, previousContent: Buffer.from(text), currentContent: undefined,
});
const added = (path, text) => ({
  path, status: 'added', stagingState: 'untracked', previousContent: undefined, currentContent: Buffer.from(text),
});
const summarize = (files) => files.map(({ status, previousPath, path }) =>
  [status, ...previousPath ? [previousPath] : [], path]);

test('combines a renamed file, also when it was edited', () => {
  const [exact] = combineRenames([deleted('old.txt', lines(9)), added('new.txt', lines(9))]);
  assert.equal(exact.status, 'renamed');
  assert.equal(exact.stagingState, 'unstaged');
  assert.equal(exact.previousPath, 'old.txt');
  assert.deepEqual(exact.previous, { objectId: lines(9) });
  assert.deepEqual(exact.lineChanges, { added: 0, removed: 0 });

  assert.deepEqual(
    summarize(combineRenames([deleted('old.txt', lines(9)), added('new.txt', `${lines(9)}more\n`)])),
    [['renamed', 'old.txt', 'new.txt']],
  );
});

test('keeps files apart that have little in common', () => {
  for (const files of [
    [deleted('old.txt', lines(9)), added('new.txt', lines(9, 'other'))],
    [deleted('old.txt', lines(9)), added('new.txt', lines(40))],
    [deleted('old.txt', ''), added('new.txt', '')],
    [deleted('old.txt', lines(9), 'staged'), added('new.txt', lines(9))],
  ]) {
    assert.deepEqual(combineRenames(files), files);
  }
});

test('uses each file once, with the best match first', () => {
  assert.deepEqual(summarize(combineRenames([
    deleted('a/one.txt', lines(9)),
    deleted('a/two.txt', lines(9)),
    added('b/copy.txt', `${lines(9)}more\n`),
    added('b/two.txt', lines(9)),
    added('b/unrelated.txt', 'something\n'),
  ])), [
    ['renamed', 'a/one.txt', 'b/copy.txt'],
    ['renamed', 'a/two.txt', 'b/two.txt'],
    ['added', 'b/unrelated.txt'],
  ]);
});

const change = (status, stagingState, previousPath, path, before, after) => ({
  path, ...previousPath && { previousPath }, status, stagingState,
  previous: { objectId: before },
  current: after === undefined ? undefined : { objectId: after },
});

test('combines a staged rename with unstaged changes', () => {
  const staged = change('renamed', 'staged', 'a.txt', 'b.txt', 'one', 'one');
  const [edited, ...others] = combineStagedRenames([
    staged, change('modified', 'unstaged', undefined, 'b.txt', 'one', 'two'),
  ]);
  assert.deepEqual(others, []);
  assert.deepEqual(edited, {
    ...change('renamed', 'unstaged', 'a.txt', 'b.txt', 'one', 'two'), stagedPath: 'b.txt',
  });

  assert.deepEqual(combineStagedRenames([
    staged, change('renamed', 'unstaged', 'b.txt', 'c.txt', 'one', 'one'),
  ]), [{ ...change('renamed', 'unstaged', 'a.txt', 'c.txt', 'one', 'one'), stagedPath: 'b.txt' }]);
});

test('keeps a staged rename apart when combining would hide something', () => {
  const staged = change('renamed', 'staged', 'a.txt', 'b.txt', 'one', 'one');
  for (const files of [
    [staged],
    [change('renamed', 'staged', 'a.txt', 'b.txt', 'one', 'two'), change('modified', 'unstaged', undefined, 'b.txt', 'two', 'three')],
    [staged, change('deleted', 'unstaged', undefined, 'b.txt', 'one')],
    [staged, change('renamed', 'unstaged', 'b.txt', 'a.txt', 'one', 'one')],
    [staged, change('modified', 'unstaged', undefined, 'other.txt', 'one', 'two')],
  ]) {
    assert.deepEqual(combineStagedRenames(files), files);
  }
});

test('shortens the old path to what differs', () => {
  assert.equal(getOldName('src/a.ts', 'src/b.ts'), 'a.ts');
  assert.equal(getOldName('src/old/a.ts', 'src/a.ts'), 'src/old/');
  assert.equal(getOldName('a.ts', 'src/a.ts'), './');
  assert.equal(getOldName('src/old/a.ts', 'src/b.ts'), 'src/old/a.ts');
});

test('tells whether a renamed file was edited too', () => {
  const edited = (before, after, lineChanges) =>
    hasEdits({ ...change('renamed', undefined, 'a', 'b', before, after), lineChanges });
  assert.equal(edited('one', 'two', { added: 0, removed: 0 }), false);
  assert.equal(edited('one', 'two', { added: 0, removed: 1 }), true);
  assert.equal(edited('one', 'one'), false);
  assert.equal(edited('one', 'two'), true);
});

test('tells moving and renaming apart', () => {
  assert.equal(getRenameAction('a/x.ts', 'b/x.ts'), 'moved');
  assert.equal(getRenameAction('a/x.ts', 'a/y.ts'), 'renamed');
  assert.equal(getRenameAction('x.ts', 'b/y.ts'), 'moved and renamed');
});

test('finds the part of a path that changed', () => {
  const split = (before, after) => {
    const result = splitRename(before, after);
    return [result.before, result.after].map(({ start, changed, end }) => [start, changed, end]);
  };
  assert.deepEqual(split('src/old-name.ts', 'src/new-name.ts'), [['src/', 'old', '-name.ts'], ['src/', 'new', '-name.ts']]);
  assert.deepEqual(split('src/a.ts', 'src/lib/a.ts'), [['src/', '', 'a.ts'], ['src/', 'lib/', 'a.ts']]);
  assert.deepEqual(split('a/a.ts', 'a/a/a.ts').map((parts) => parts.join('')), ['a/a.ts', 'a/a/a.ts']);
  assert.deepEqual(split('red.ts', 'read.ts'), [['', 'red', '.ts'], ['', 'read', '.ts']]);
});
