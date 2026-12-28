const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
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
  assert.deepEqual(ids(files, root), expected);
  assert.deepEqual(readdirSync(folder).sort(), ['.gitignore', ...expected.map((id) => `${id}.md`)].sort());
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
