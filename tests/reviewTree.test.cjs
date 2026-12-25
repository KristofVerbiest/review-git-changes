const assert = require('node:assert/strict');
const test = require('node:test');
const {
  allChangesNodeId,
  buildReviewTree,
  getDirectoryCheckState,
  findFileNodes,
  getReviewedFileKey,
  getReviewedFilePath,
} = require('../out/review/reviewTree.js');

function change(filePath, stagingState = undefined) {
  return {
    path: filePath,
    status: 'modified',
    stagingState,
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
  assert.deepEqual(files.map((file) => file.change.stagingState), ['staged', 'unstaged']);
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

test('finds the files of a folder, a file and all changes', () => {
  const tree = buildReviewTree([
    change('src/feature/review.ts'),
    change('src/index.ts', 'staged'),
    change('src/index.ts', 'unstaged'),
    change('README.md'),
  ]);
  const find = (id) => findFileNodes(tree, id).map((node) => node.id);

  assert.deepEqual(find('directory:src'), [
    'file:modified:src/feature/review.ts', 'file:staged:src/index.ts', 'file:unstaged:src/index.ts',
  ]);
  assert.deepEqual(find('file:staged:src/index.ts'), ['file:staged:src/index.ts']);
  assert.equal(find(allChangesNodeId).length, 4);
  assert.throws(() => find('missing'), /no longer in the active review/);
});

test('a folder is only checked when everything in it is', () => {
  assert.deepEqual(getDirectoryCheckState([{ checked: true }, { checked: false }]), { checked: false });
  assert.deepEqual(getDirectoryCheckState([{ checked: true }, { checked: true }]), { checked: true });
  assert.deepEqual(getDirectoryCheckState([]), { checked: false });
});

test('the reviewed key follows the content, not the staging state or the line endings', () => {
  const key = (stagingState, before, after) => getReviewedFileKey(change('a.txt', stagingState), {
    previousContent: before === undefined ? undefined : Buffer.from(before),
    currentContent: Buffer.from(after),
  });

  assert.equal(key('unstaged', 'a\n', 'b\r\n'), key('staged', 'a\n', 'b\n'));
  assert.notEqual(key('unstaged', 'a\n', 'b\n'), key('unstaged', 'a\n', 'c\n'));
  assert.notEqual(key('unstaged', undefined, 'b\n'), key('unstaged', '', 'b\n'));
  assert.equal(getReviewedFilePath(key('staged', '', '')), 'a.txt');
  // Ticks from version 0.3.0 and later must stay valid.
  assert.equal(key('staged', 'a\n', 'b\n'), '["a.txt","e7e826167cf76e55eba22434b22f10b1783cee3588e46e859254d7185956974d"]');
});
