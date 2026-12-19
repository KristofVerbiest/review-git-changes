const assert = require('node:assert/strict');
const test = require('node:test');
const {
  allChangesNodeId,
  buildReviewTree,
  getDirectoryCheckState,
  getReviewFileKey,
  setReviewedFiles,
} = require('../out/reviewTree.js');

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

test('checking a folder checks every descendant file', () => {
  const tree = buildReviewTree([
    change('src/feature/review.ts'),
    change('src/index.ts'),
    change('README.md'),
  ]);
  const checked = setReviewedFiles(tree, 'directory:src', new Set(), true);
  const checkedLeaves = [tree[0].children[0].children[0], tree[0].children[1]];

  assert.deepEqual([...checked].sort(), [
    ...checkedLeaves.map(getReviewFileKey),
  ].sort());
  assert.deepEqual(
    getDirectoryCheckState(checkedLeaves.map((node) => ({
      checked: checked.has(getReviewFileKey(node)),
      indeterminate: false,
    }))),
    { checked: true, indeterminate: false },
  );
  assert.equal(checked.has(getReviewFileKey(tree[1])), false);
});

test('checking all changes includes each staged and unstaged file entry', () => {
  const tree = buildReviewTree([
    change('src/file.ts', 'staged'),
    change('src/file.ts', 'unstaged'),
  ]);
  const checked = setReviewedFiles(tree, allChangesNodeId, new Set(), true);

  assert.equal(checked.size, 2);
  assert.notEqual(getReviewFileKey(tree[0].children[0]), getReviewFileKey(tree[0].children[1]));
  assert.deepEqual(
    getDirectoryCheckState(tree[0].children.map((node) => ({
      checked: checked.has(getReviewFileKey(node)),
      indeterminate: false,
    }))),
    { checked: true, indeterminate: false },
  );
});

test('parent check state is partial until every descendant is checked', () => {
  const tree = buildReviewTree([
    change('src/a.ts'),
    change('src/b.ts'),
  ]);
  const [first, second] = tree[0].children;
  const checked = setReviewedFiles(tree, first.id, new Set(), true);

  assert.deepEqual(getDirectoryCheckState([
    { checked: checked.has(getReviewFileKey(first)), indeterminate: false },
    { checked: checked.has(getReviewFileKey(second)), indeterminate: false },
  ]), { checked: false, indeterminate: true });

  const allChecked = setReviewedFiles(tree, second.id, checked, true);
  assert.deepEqual(getDirectoryCheckState([
    { checked: allChecked.has(getReviewFileKey(first)), indeterminate: false },
    { checked: allChecked.has(getReviewFileKey(second)), indeterminate: false },
  ]), { checked: true, indeterminate: false });

  const unchecked = setReviewedFiles(tree, 'directory:src', allChecked, false);
  assert.equal(unchecked.size, 0);
});
