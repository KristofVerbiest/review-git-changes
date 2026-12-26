const assert = require('node:assert/strict');
const test = require('node:test');
const { buildGroups } = require('../out/review/reviewGroups.js');
const { getFileNodes } = require('../out/review/reviewTree.js');

const change = (path, stagingState) => ({ path, status: 'modified', stagingState });
const rule = (name, include, exclude = [], collapsed = false) => ({ name, include, exclude, collapsed });

/** Returns the paths in each group, by the name of the group. */
function group(paths, rules) {
  return buildGroups(paths.map((path) => change(path)), rules)
    .map(({ label, children }) => [label, getFileNodes(children).map(({ path }) => path)]);
}

/** Says whether a pattern matches a path. */
const matches = (pattern, path) => group([path], [rule('Match', [pattern])])[0][1].length === 1;

test('puts each file in the group of the first rule that matches, and the rest in Other', () => {
  assert.deepEqual(group(
    ['README.md', 'src/domain/generated/ids.ts', 'src/domain/order.ts', 'src/main.ts'],
    [
      rule('Domain model', ['src/domain/**'], ['**/generated/**']),
      rule('Generated code', ['**/generated/**']),
      rule('Source', ['src/**']),
    ],
  ), [
    ['Domain model', ['src/domain/order.ts']],
    ['Generated code', ['src/domain/generated/ids.ts']],
    ['Source', ['src/main.ts']],
    ['Other', ['README.md']],
  ]);
});

test('keeps groups without files, but not an empty Other', () => {
  assert.deepEqual(group(['src/main.ts'], [rule('Specs', ['specs/**']), rule('Source', ['src/**'])]), [
    ['Specs', []],
    ['Source', ['src/main.ts']],
  ]);
});

test('makes no groups without files or without rules', () => {
  assert.deepEqual(group([], [rule('Source', ['src/**'])]), []);
  assert.deepEqual(group(['src/main.ts'], []), []);
});

test('keeps the original folders, with other IDs in each group', () => {
  const groups = buildGroups(
    [change('src/api/a.ts'), change('src/api/a.md'), change('src/api/a.txt')],
    [rule('Code', ['**/*.ts'], [], true), rule('Other', ['**/*.md'])],
  );
  assert.deepEqual(groups.map(({ id, collapsed }) => [id, collapsed]), [
    ['group:Code', true], ['group:Other', false], ['other-group', false],
  ]);
  const folders = groups.map(({ children: [folder] }) => folder);
  assert.deepEqual(folders.map(({ label, path }) => [label, path]), Array(3).fill(['src', 'src']));
  assert.deepEqual(folders.map(({ children: [folder] }) => folder.id), [
    'group:Code/directory:src/api', 'group:Other/directory:src/api', 'other-group/directory:src/api',
  ]);
  assert.equal(getFileNodes(groups[0].children)[0].id, 'file:modified:src/api/a.ts');
});

test('keeps staged and unstaged changes of a file together', () => {
  const [source] = buildGroups(
    [change('src/a.ts', 'staged'), change('src/a.ts', 'unstaged')],
    [rule('Source', ['src/**'])],
  );
  assert.equal(getFileNodes(source.children).length, 2);
});

test('compares patterns with the whole path', () => {
  assert.ok(matches('docs/**', 'docs/guide/start.md'));
  assert.ok(matches('**/*.md', 'README.md'));
  assert.ok(matches('src/{api,web}/*.ts', 'src/web/a.ts'));
  assert.ok(!matches('docs', 'docs/start.md'));
  assert.ok(!matches('*.md', 'docs/start.md'));
  assert.ok(!matches('Docs/**', 'docs/start.md'));
});

test('matches names with a dot, parentheses or square brackets', () => {
  assert.ok(matches('**/*.yml', '.github/workflows/test.yml'));
  assert.ok(matches('app/(shop)/**', 'app/(shop)/page.tsx'));
  assert.ok(matches('app/\\(shop\\)/**', 'app/(shop)/page.tsx'));
  assert.ok(matches('app/[id]/**', 'app/[id]/page.tsx'));
});

test('an exclamation mark does not turn a pattern around', () => {
  assert.ok(!matches('!docs/**', 'src/main.ts'));
});
