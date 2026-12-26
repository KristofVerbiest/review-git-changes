const assert = require('node:assert/strict');
const test = require('node:test');
const { exampleViewConfig, parseViewConfig } = require('../out/core/viewConfig.js');

const parseGroups = (...groups) => parseViewConfig(JSON.stringify({ groups }));
const rule = { name: 'Docs', include: ['docs/**'] };

test('reads group rules in order, with comments and defaults', () => {
  assert.deepEqual(parseViewConfig(`// What this file is for
{
  // A pattern can look like a comment.
  "groups": [
    { "name": "Source", "include": ["src/**/*.ts", "lib/**"], "exclude": ["**/generated/**"], "collapsed": true },
    { "name": "Docs", "include": ["docs/**"] }, /* a trailing comma */
  ],
}`), {
    groups: [
      { name: 'Source', include: ['src/**/*.ts', 'lib/**'], exclude: ['**/generated/**'], collapsed: true },
      { name: 'Docs', include: ['docs/**'], exclude: [], collapsed: false },
    ],
  });
});

test('accepts a file without group rules, and one with a byte order mark', () => {
  assert.deepEqual(parseViewConfig('{ "groups": [] }'), { groups: [] });
  assert.deepEqual(parseViewConfig('\uFEFF{ "groups": [] }'), { groups: [] });
});

test('refuses text that is not a view config', () => {
  for (const text of ['', '// only a comment', 'null', '[]', '"groups"', '{', '{}', '{ "groups": {} }', '{ "groups": [] } extra', '{ "groups": [], "other": 1 }']) {
    assert.equal(parseViewConfig(text), undefined, text);
  }
});

test('refuses a group rule with a missing, wrong or unknown property', () => {
  assert.ok(parseGroups(rule));
  for (const invalid of [
    null,
    'docs/**',
    { include: ['docs/**'] },
    { name: 'Docs' },
    { ...rule, name: ' ' },
    { ...rule, include: [] },
    { ...rule, include: 'docs/**' },
    { ...rule, include: [''] },
    { ...rule, exclude: [1] },
    { ...rule, exclude: null },
    { ...rule, collapsed: 'yes' },
    { ...rule, exlude: ['docs/old/**'] },
  ]) {
    assert.equal(parseGroups(rule, invalid), undefined, JSON.stringify(invalid));
  }
});

test('refuses two group rules with the same name', () => {
  assert.equal(parseGroups(rule, { ...rule, include: ['notes/**'] }), undefined);
});

test('the text of a new view config is valid', () => {
  assert.deepEqual(
    parseViewConfig(exampleViewConfig).groups.map(({ name, collapsed }) => [name, collapsed]),
    [['Specs', false], ['Domain model', false], ['Generated code', true]],
  );
});
