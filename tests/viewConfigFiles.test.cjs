const assert = require('node:assert/strict');
const { existsSync, readFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  createViewConfig,
  getFreeName,
  getNameProblem,
  listViewConfigs,
  readViewConfig,
} = require('../out/storage/viewConfigFiles.js');
const { CommentFiles } = require('../out/storage/commentFiles.js');
const { createRepository } = require('./helpers/gitRepository.cjs');

test('lists only the view configs, by name', async (t) => {
  const { root, write } = createRepository(t);
  assert.deepEqual(await listViewConfigs(root), []);
  for (const file of ['b.jsonc', 'A view.jsonc', 'notes.md', 'deep/c.jsonc']) {
    write(`.review-git-changes/views/${file}`, '');
  }
  assert.deepEqual(await listViewConfigs(root), ['A view', 'b']);
});

test('gives VS Code time to watch a new folder before there is another one in it', async (t) => {
  const { root } = createRepository(t);
  const outer = path.join(root, '.review-git-changes');
  for (const [name, create] of [
    ['views', () => createViewConfig(root, 'Impact', '')],
    ['comments', () => new CommentFiles().prepareFolder(root)],
  ]) {
    const created = create();
    while (!existsSync(outer)) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(existsSync(path.join(outer, name)), false);
    await created;
    assert.equal(existsSync(path.join(outer, name)), true);
    rmSync(outer, { recursive: true });
  }
});

test('creates a view config and its folder, but never overwrites one', async (t) => {
  const { root } = createRepository(t);
  assert.equal(await readViewConfig(root, 'Impact'), undefined);
  await createViewConfig(root, 'Impact', 'first');
  await assert.rejects(createViewConfig(root, 'Impact', 'second'));
  assert.equal(await readViewConfig(root, 'Impact'), 'first');
  assert.equal(readFileSync(path.join(root, '.review-git-changes', 'views', 'Impact.jsonc'), 'utf8'), 'first');
});

test('proposes a name that is free', () => {
  assert.equal(getFreeName('Custom view', []), 'Custom view');
  assert.equal(getFreeName('Custom view', ['custom view', 'Custom view 2']), 'Custom view 3');
});

test('refuses names that are taken or cannot be a file name', () => {
  assert.equal(getNameProblem('By impact (v2)', ['Impact']), undefined);
  for (const name of ['', 'impact', 'a/b', '..\\a', 'a:b', '.hidden', 'a.', 'NUL', 'why?']) {
    assert.ok(getNameProblem(name, ['Impact']), name);
  }
});
