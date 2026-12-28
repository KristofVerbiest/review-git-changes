const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CommentFiles, getPathsForAgent } = require('../out/storage/commentFiles.js');

function createFolder(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'review-comments-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { root, folder: path.join(root, '.review-git-changes', 'comments') };
}

const createFile = (changes = {}) => ({
  path: 'src/cart.ts', branch: 'main', side: 'after', startLine: 16,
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
  assert.deepEqual(ids(files, root), expected.map((name) => `main/${name}`));
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', 'main']);
  assert.deepEqual(readdirSync(path.join(folder, 'main')).sort(), expected.map((name) => `${name}.md`).sort());
});

test('has a folder for each branch, but believes what the file says', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  const branches = {
    'feature/cart': 'feature-cart',
    'feature-cart': 'feature-cart',
    'refs/remotes/origin/feature/cart': 'origin-feature-cart',
    'aux': 'branch-aux',
  };
  for (const [branch, name] of Object.entries(branches)) {
    const { id } = await files.add(root, createFile({ branch }));
    assert.equal(path.posix.dirname(id), name);
  }
  assert.equal((await files.add(root, createFile({ branch: undefined }))).id, 'no-branch/cart.ts-17');
  await files.load(root);
  assert.deepEqual(
    files.getThreads(root).map(({ branch }) => branch).sort(),
    [...Object.keys(branches), undefined].sort(),
  );

  // Where version 0.5.5 and older created them.
  renameSync(path.join(folder, 'branch-aux', 'cart.ts-17.md'), path.join(folder, 'cart.ts-17.md'));
  await files.load(root);
  assert.equal(files.getThreads(root).find(({ id }) => id === 'cart.ts-17').branch, 'aux');
  await files.update(root, 'cart.ts-17', (thread) => thread);
  await files.remove(root, ['cart.ts-17']);
  assert.equal(existsSync(path.join(folder, 'cart.ts-17.md')), false);
});

test('gives an agent the folder of a branch, unless it has other comments too', () => {
  const threads = ['a/x-1', 'a/x-2', 'b/x-1', 'b/x-2', 'x-1'].map((id) => ({ id }));
  const getPaths = (...included) =>
    getPathsForAgent(threads.filter(({ id }) => included.includes(id)), threads)
      .map((file) => file.replace('.review-git-changes/comments/', ''));
  assert.deepEqual(getPaths('a/x-1', 'a/x-2'), ['a']);
  assert.deepEqual(getPaths('a/x-1', 'a/x-2', 'b/x-2'), ['a', 'b/x-2.md']);
  assert.deepEqual(getPaths('a/x-1', 'x-1'), ['a/x-1.md', 'x-1.md']);
  assert.deepEqual(getPaths(), []);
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

test('removes its folder with the last comment, but not the files of someone else', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  const add = async () => (await files.add(root, createFile())).id;

  await files.remove(root, [await add()]);
  assert.equal(existsSync(path.dirname(folder)), false);

  const config = path.join(path.dirname(folder), 'Impact.jsonc');
  mkdirSync(path.dirname(folder));
  writeFileSync(config, '{}');
  await files.remove(root, [await add()]);
  assert.deepEqual(readdirSync(path.dirname(folder)), ['Impact.jsonc']);

  const id = await add();
  writeFileSync(path.join(folder, 'notes.txt'), 'Notes');
  await files.remove(root, [id]);
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', 'notes.txt']);
  assert.equal(readFileSync(path.join(folder, '.gitignore'), 'utf8'), '*\n');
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
  assert.equal(existsSync(folder), false);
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
    [['main/cart.ts-17', 'New'], ['main/cart.ts-17-2', 'Why?']],
  );
});

test('undo can be tried again when the files cannot be written', async (t) => {
  const { root, folder } = createFolder(t);
  const files = new CommentFiles();
  const { id } = await files.add(root, createFile());
  await files.remove(root, [id]);
  // A file where the folder should be.
  writeFileSync(path.dirname(folder), '');
  await assert.rejects(files.undoRemove(root));
  assert.deepEqual(files.getLastRemoved(root), [id]);
  rmSync(path.dirname(folder));
  await files.undoRemove(root);
  assert.deepEqual(ids(files, root), [id]);
});
