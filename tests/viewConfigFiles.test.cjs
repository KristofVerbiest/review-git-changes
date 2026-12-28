const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  createViewConfig,
  getFreeName,
  getNameProblem,
  listViewConfigs,
  readViewConfig,
} = require('../out/storage/viewConfigFiles.js');
const { createRepository } = require('./helpers/gitRepository.cjs');

test('lists only the view configs, by name, also where older versions created them', async (t) => {
  const { root, write } = createRepository(t);
  assert.deepEqual(await listViewConfigs(root), []);
  for (const file of ['views/b.jsonc', 'views/A view.jsonc', 'views/notes.md', 'views/deep/c.jsonc', 'b.jsonc', 'old.jsonc']) {
    write(`.review-git-changes/${file}`, file);
  }
  assert.deepEqual(await listViewConfigs(root), ['A view', 'b', 'old']);
  assert.equal(await readViewConfig(root, 'b'), 'views/b.jsonc');
  assert.equal(await readViewConfig(root, 'old'), 'old.jsonc');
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
