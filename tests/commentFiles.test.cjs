const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CommentFiles } = require('../out/storage/commentFiles.js');

function createFolder(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'review-comments-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { root, folder: path.join(root, '.review-git-changes', 'comments') };
}

const createFile = (changes = {}) => ({
  path: 'src/cart.ts', side: 'after', startLine: 16,
  anchor: { lines: ['code'], before: [], after: [] },
  comments: [{ author: 'You', body: 'Why?' }],
  ...changes,
});
const ids = (files, root) => files.getThreads(root).map(({ id }) => id);

test('names files after the commented line, and never overwrites one', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  await Promise.all([1, 2, 3].map(() => files.add(root, createFile())));
  await files.add(root, createFile({ path: 'docs/my notes?.md', startLine: 0 }));
  await files.add(root, createFile({ startLine: 1 }));
  const expected = ['cart.ts-2', 'cart.ts-17', 'cart.ts-17-2', 'cart.ts-17-3', 'my-notes-.md-1'];
  assert.deepEqual(ids(files, root), expected);
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', 'README.md', ...expected.map((name) => `${name}.md`)].sort());
});

test('gives a comment a file name that works everywhere and is not hidden', async (t) => {
  const { root } = createFolder(t);
  const files = new CommentFiles();
  for (const [commentedPath, id] of Object.entries({
    'src/aux.ts': 'file-aux.ts-17',
    'src/aux': 'aux-17',
    '.gitignore': 'gitignore-17',
    'src/...': 'file--17',
    'a `b`.ts': 'a-b-.ts-17',
  })) {
    assert.equal((await files.add(root, createFile({ path: commentedPath }))).id, id);
  }
  const added = files.getThreads(root);
  await files.load(root);
  assert.deepEqual(files.getThreads(root), added);
});

test('loads what others wrote, and says whether something changed', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  assert.equal(await files.load(root), true);
  assert.equal(await files.load(root), false);
  const { id } = await files.add(root, createFile());
  assert.equal(await files.load(root), false);

  const other = new CommentFiles();
  await other.load(root);
  assert.deepEqual(other.getThreads(root), files.getThreads(root));

  writeFileSync(path.join(folder, 'notes.md'), 'My notes');
  writeFileSync(path.join(folder, 'notes.txt'), 'Something else');
  assert.equal(await files.load(root), true);
  assert.deepEqual(files.getUnreadable(root), ['.review-git-changes/comments/notes.md']);
  assert.deepEqual(ids(files, root), [id]);

  rmSync(path.join(folder, `${id}.md`));
  await assert.rejects(files.update(root, id, (thread) => thread), /not found/);
  await files.load(root);
  assert.deepEqual(ids(files, root), []);
  assert.deepEqual(files.getThreads('/other'), []);
});

test('a failed change does not block the next one', async (t) => {
  const { root } = createFolder(t);
  const files = new CommentFiles();
  await assert.rejects(files.update(root, 'missing', (thread) => thread));
  await files.add(root, createFile());
  assert.equal(files.getThreads(root).length, 1);
});

test('keeps its folder with the guide for agents, and does not change what is there', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  await files.prepareFolder(root);
  await files.load(root);
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', 'README.md']);
  assert.equal(readFileSync(path.join(folder, '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual([files.getThreads(root), files.getUnreadable(root)], [[], []]);

  writeFileSync(path.join(folder, 'README.md'), 'Mine');
  const { id } = await files.add(root, createFile());
  await files.remove(root, [id]);
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', 'README.md']);
  assert.equal(readFileSync(path.join(folder, 'README.md'), 'utf8'), 'Mine');

  // Someone can delete the folder, and then it is created again.
  rmSync(folder, { recursive: true });
  await files.add(root, createFile());
  assert.match(readFileSync(path.join(folder, 'README.md'), 'utf8'), /## Agent/);
});

test('puts removed files back exactly as they were, the last removal first', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  const add = async (startLine) => (await files.add(root, createFile({ startLine }))).id;
  const [first, second, third] = [await add(0), await add(1), await add(2)];
  const read = (id) => readFileSync(path.join(folder, `${id}.md`), 'utf8');
  // Written by an agent, and not loaded yet.
  const text = read(second).replaceAll('\n', '\r\n').replace(/<!--.*-->/, 'Because');
  writeFileSync(path.join(folder, `${second}.md`), text);

  await files.remove(root, [first]);
  await files.remove(root, [second, third]);
  await files.remove(root, ['missing']);
  assert.deepEqual(files.getLastRemoved(root), [second, third]);

  await files.undoRemove(root);
  assert.deepEqual(ids(files, root), [second, third]);
  assert.equal(read(second), text);
  assert.equal(files.getThreads(root)[0].comments.length, 2);

  assert.deepEqual(files.getLastRemoved(root), [first]);
  await files.undoRemove(root);
  await files.undoRemove(root);
  assert.deepEqual(ids(files, root), [first, second, third]);
  assert.deepEqual(files.getLastRemoved(root), []);
});

test('undo keeps a new comment that has the name of the removed one', async (t) => {
  const { root } = createFolder(t);
  const files = new CommentFiles();
  const { id } = await files.add(root, createFile());
  await files.remove(root, [id]);
  await files.add(root, createFile({ comments: [{ author: 'You', body: 'New' }] }));
  await files.undoRemove(root);
  assert.deepEqual(
    files.getThreads(root).map((thread) => [thread.id, thread.comments[0].body]),
    [['cart.ts-17', 'New'], ['cart.ts-17-2', 'Why?']],
  );
});

test('undo can be tried again when the files cannot be written', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  const { id } = await files.add(root, createFile());
  await files.remove(root, [id]);
  // A file where the folder should be.
  rmSync(path.dirname(folder), { recursive: true });
  writeFileSync(path.dirname(folder), '');
  await assert.rejects(files.undoRemove(root));
  assert.deepEqual(files.getLastRemoved(root), [id]);
  rmSync(path.dirname(folder));
  await files.undoRemove(root);
  assert.deepEqual(ids(files, root), [id]);
});
