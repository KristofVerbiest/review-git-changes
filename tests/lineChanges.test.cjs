const assert = require('node:assert/strict');
const test = require('node:test');
const { GitComparisonEngine } = require('../out/git/comparison.js');
const { parseLineCounts } = require('../out/git/lineChanges.js');
const { createRepository } = require('./helpers/gitRepository.cjs');

test('reads counts of normal, renamed and binary files', () => {
  assert.deepEqual(
    [...parseLineCounts('1\t2\ta\tb.txt\0003\t0\t\0old.txt\0new.txt\0-\t-\timage.png\0')],
    [
      ['a\tb.txt', { added: 1, removed: 2 }],
      ['new.txt', { added: 3, removed: 0 }],
      ['image.png', undefined],
    ],
  );
  assert.equal(parseLineCounts('').size, 0);
});

test('recognizes a renamed file when Git converts its line endings', async (t) => {
  const { root, git, write, commitAll } = createRepository(t);
  git('config', 'core.autocrlf', 'true');
  const text = Array.from({ length: 9 }, (_, index) => `line ${index}\r\n`).join('');
  write('same.txt', text);
  write('edited.txt', text.replaceAll('line', 'edited'));
  commitAll('Initial');
  const { renameSync } = require('node:fs');
  renameSync(`${root}/same.txt`, `${root}/same-new.txt`);
  renameSync(`${root}/edited.txt`, `${root}/edited-new.txt`);
  write('edited-new.txt', `${text.replaceAll('line', 'edited')}more\r\n`);

  const { files } = await new GitComparisonEngine(root).getLocalChanges();
  assert.deepEqual(
    files.map(({ status, previousPath, path, lineChanges }) => [status, previousPath, path, lineChanges]),
    [
      ['renamed', 'edited.txt', 'edited-new.txt', { added: 1, removed: 0 }],
      ['renamed', 'same.txt', 'same-new.txt', { added: 0, removed: 0 }],
    ],
  );
});

test('counts lines of every kind of local change', async (t) => {
  const { root, git, write, commitAll } = createRepository(t);
  write('.gitattributes', 'marked.txt -diff\n');
  const text = Array.from({ length: 9 }, (_, index) => `line ${index}\n`).join('');
  for (const name of ['edited', 'deleted', 'endings', 'marked', 'moved']) write(`${name}.txt`, `${name}\n${text}`);
  write('binary.bin', Buffer.from([0, 1]));
  commitAll('Initial');
  write('edited.txt', `changed\n${text}`);
  write('endings.txt', `endings\n${text}`.replaceAll('\n', '\r\n'));
  write('marked.txt', 'changed\n');
  write('binary.bin', Buffer.from([0, 2]));
  git('rm', '-q', 'deleted.txt');
  require('node:fs').renameSync(`${root}/moved.txt`, `${root}/[moved].txt`);
  write('[moved].txt', `moved\n${text}more\n`);
  write('no-newline.txt', 'a\nb');
  write('empty.txt', '');
  write('latin1.txt', Buffer.from([0x61, 0xe9, 0x0a]));
  write('zero.bin', Buffer.from([0x61, 0]));

  const { files } = await new GitComparisonEngine(root).getLocalChanges();
  assert.deepEqual(
    Object.fromEntries(files.map(({ path, lineChanges, unsupported }) => [
      path,
      unsupported ? 'unsupported' : lineChanges && [lineChanges.added, lineChanges.removed],
    ])),
    {
      'edited.txt': [1, 1],
      'deleted.txt': [0, 10],
      'endings.txt': [0, 0],
      'marked.txt': undefined,
      'binary.bin': 'unsupported',
      '[moved].txt': [1, 0],
      'no-newline.txt': [2, 0],
      'empty.txt': [0, 0],
      'latin1.txt': 'unsupported',
      'zero.bin': 'unsupported',
    },
  );
});

test('recognizes images in every kind of local change', async (t) => {
  const { root, git, write, commitAll } = createRepository(t);
  const image = (...bytes) => Buffer.from([0x89, 0, ...bytes]);
  for (const name of ['edited.png', 'deleted.gif', 'moved.jpg', 'other.bin']) write(name, image(...Buffer.from(name)));
  write('text.png', 'text\n');
  commitAll('Initial');
  for (const name of ['edited.png', 'other.bin']) write(name, image(1));
  write('text.png', 'changed\n');
  git('rm', '-q', 'deleted.gif');
  require('node:fs').renameSync(`${root}/moved.jpg`, `${root}/new-name.jpg`);
  write('untracked.webp', image(2));

  const { files } = await new GitComparisonEngine(root).getLocalChanges();
  assert.deepEqual(
    Object.fromEntries(files.map(({ path, status, isImage }) => [path, [status, Boolean(isImage)]])),
    {
      'edited.png': ['modified', true],
      'deleted.gif': ['deleted', true],
      'new-name.jpg': ['renamed', true],
      'other.bin': ['modified', false],
      'text.png': ['modified', false],
      'untracked.webp': ['added', true],
    },
  );
});
