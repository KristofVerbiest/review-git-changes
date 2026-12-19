const assert = require('node:assert/strict');
const test = require('node:test');
const { buildReviewTree } = require('../out/reviewTree.js');

function change(filePath, layer = undefined) {
  return {
    path: filePath,
    status: 'modified',
    layer,
    previousContent: Buffer.from('before'),
    currentContent: Buffer.from('after'),
  };
}

test('nests files beneath their repository directory paths', () => {
  const tree = buildReviewTree([
    change('src/feature/review.ts'),
    change('README.md'),
  ]);

  assert.deepEqual(tree.map((node) => [node.kind, node.label]), [
    ['directory', 'src'],
    ['file', 'README.md'],
  ]);
  const src = tree[0];
  assert.equal(src.children[0].kind, 'directory');
  assert.equal(src.children[0].path, 'src/feature');
  assert.equal(src.children[0].children[0].path, 'src/feature/review.ts');
});

test('retains staged and unstaged entries for the same path as separate tree items', () => {
  const tree = buildReviewTree([
    change('src/file.ts', 'staged'),
    change('src/file.ts', 'unstaged'),
  ]);

  const files = tree[0].children;
  assert.equal(files.length, 2);
  assert.notEqual(files[0].id, files[1].id);
  assert.deepEqual(files.map((file) => file.change.layer), ['staged', 'unstaged']);
});

test('sorts folders before files within each directory', () => {
  const tree = buildReviewTree([
    change('z-file.ts'),
    change('a/file.ts'),
    change('b-file.ts'),
  ]);

  assert.deepEqual(tree.map((node) => [node.kind, node.label]), [
    ['directory', 'a'],
    ['file', 'b-file.ts'],
    ['file', 'z-file.ts'],
  ]);
});
