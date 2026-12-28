const assert = require('node:assert/strict');
const test = require('node:test');
const { formatCommentFile, getEndLine, getLastUserCommentIndex, parseCommentFile } = require('../out/core/commentFile.js');
const { createAnchor } = require('../out/core/threadAnchor.js');

const hint = '<!-- Write your reply here. Leave the rest of this file as it is, and do not delete it. -->';
const code = [
  'export class Cart {',
  '  total(): number {',
  '    const sum = this.items.reduce(add, 0);',
  '    return applyDiscount(sum);',
  '  }',
  '}',
];
const you = (body) => ({ author: 'You', body });
const agent = (body) => ({ author: 'Agent', body });
const createFile = (changes = {}) => ({
  path: 'src/cart/cart.ts',
  branch: 'feature/discounts',
  side: 'after',
  startLine: 2,
  anchor: createAnchor(code, 2, 2),
  comments: [you('This ignores the quantity. Is that on purpose?')],
  ...changes,
});
const parseWithReply = (reply, file = createFile()) =>
  parseCommentFile(formatCommentFile(file).replace(hint, () => reply))?.comments.slice(file.comments.length);
const roundTrip = (file) => parseCommentFile(formatCommentFile(file));

test('writes a file that explains itself to an agent', () => {
  assert.equal(formatCommentFile(createFile()), `# src/cart/cart.ts:3

Review: branch feature/discounts

\`\`\`
  1 | export class Cart {
  2 |   total(): number {
> 3 |     const sum = this.items.reduce(add, 0);
  4 |     return applyDiscount(sum);
  5 |   }
  6 | }
\`\`\`

## You

This ignores the quantity. Is that on purpose?

## Agent

${hint}
`);
});

test('reads back what it wrote', () => {
  const manyLines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`);
  for (const changes of [
    {},
    { comments: [you('Why?'), agent('Because.\n\nReally.'), you('Fine')] },
    { side: 'before' },
    { branch: 'refs/remotes/origin/feature/discounts' },
    { path: 'docs/a file: 12.md' },
    { startLine: 97, anchor: createAnchor(manyLines, 97, 99) },
    { startLine: 0, anchor: createAnchor(code, 0, 5) },
    { startLine: 0, anchor: createAnchor([''], 0, 0) },
    { startLine: 1, anchor: createAnchor(['```', '', '> 1 | ## You', '```'], 1, 2) },
  ]) {
    assert.deepEqual(roundTrip(createFile(changes)), createFile(changes));
  }
  const { branch, ...withoutBranch } = createFile();
  assert.deepEqual(roundTrip(withoutBranch), withoutBranch);
});

test('says what a person or an agent needs to know about the code', () => {
  const text = formatCommentFile(createFile({
    side: 'before',
    branch: 'refs/remotes/origin/feature',
    startLine: 1,
    anchor: createAnchor(code, 1, 2),
  }));
  assert.match(text, /^# src\/cart\/cart\.ts:2-3$/m);
  assert.match(text, /^Review: remote branch origin\/feature$/m);
  assert.match(text, /^Side: before the change$/m);
  assert.match(formatCommentFile({ ...createFile(), branch: undefined }), /^Review: local changes$/m);
});

test('reads a reply, wherever the agent writes it', () => {
  assert.deepEqual(parseWithReply(hint), []);
  assert.deepEqual(parseWithReply('Fixed.'), [agent('Fixed.')]);
  assert.deepEqual(parseWithReply(`${hint}\n\nFixed.`), [agent('Fixed.')]);
  assert.deepEqual(parseWithReply(`Fixed.\n\n${hint}`), [agent('Fixed.')]);
  assert.deepEqual(parseWithReply(`${hint}\n\n## Agent\n\nFixed.\n\n## Agent\n\nAnd tested.`), [
    agent('Fixed.'),
    agent('And tested.'),
  ]);
});

test('keeps the Markdown of a reply', () => {
  const reply = 'Two checks:\n\n- one\n- two\n\n### Example\n\n```ts\nconst a = 1;\n\n// ## Agent\n```\n\nDone.';
  assert.deepEqual(parseWithReply(reply), [agent(reply)]);
});

test('does not take a heading in a comment for another comment', () => {
  const quoted = '```\n## You\n\nI agree\n```';
  assert.deepEqual(parseWithReply(quoted), [agent(quoted)]);
  for (const body of ['## Agent\n\nis a heading', '\\## You', quoted]) {
    const comments = [you(body), agent(body), you('Next')];
    assert.deepEqual(roundTrip(createFile({ comments })).comments, comments);
  }
});

test('a code block that is not closed does not hide the comments below it', () => {
  for (const block of ['```ts\nconst a = 1;', '~~~~\ntext\n~~~']) {
    assert.deepEqual(parseWithReply(`${block}\n\n## Agent\n\nMore`), [agent(block), agent('More')]);
    const comments = [you(block), agent(`${block}\n## You`), you('Next')];
    const read = roundTrip(createFile({ comments })).comments;
    assert.deepEqual(read.map(({ author }) => author), ['You', 'Agent', 'You']);
    assert.ok(read[1].body.startsWith(`${block}\n## You`));
    assert.deepEqual(read[2], you('Next'));
  }
});

test('reads a file that an editor changed without changing its meaning', () => {
  const file = createFile({ startLine: 1, anchor: createAnchor(['a', '', 'b'], 1, 1) });
  const text = formatCommentFile(file);
  assert.deepEqual(parseCommentFile(text.replaceAll('\n', '\r\n')), file);
  assert.deepEqual(parseCommentFile(`\uFEFF${text}`), file);
  assert.deepEqual(parseCommentFile(text.replace(/ +$/gm, '')), file);
});

test('refuses a file that it does not understand completely', () => {
  const text = formatCommentFile(createFile());
  for (const damaged of [
    '',
    'Some notes',
    text.replace('# src/cart/cart.ts:3', '# Comment'),
    ...['../cart.ts', '/cart.ts', 'src/../../cart.ts', 'C:/cart.ts', '..\\cart.ts']
      .map((outside) => text.replace('src/cart/cart.ts', () => outside)),
    text.replace('Review: branch feature/discounts', ''),
    text.replace('Review: branch feature/discounts', '$&\nStatus: fixed'),
    text.replace('Review: branch feature/discounts', '$&\nSide: before the change\nStatus: fixed'),
    text.replaceAll('```', ''),
    text.replace('> 3 |', '  3 |'),
    text.replace('  2 |   total', 'total'),
    text.replace('## You', 'Fixed.\n\n## You'),
    text.slice(0, text.indexOf('## You')),
    text.replace('This ignores the quantity. Is that on purpose?', ''),
  ]) {
    assert.notEqual(damaged, text);
    assert.equal(parseCommentFile(damaged), undefined, damaged);
  }
});

test('knows the last commented line, and which comment the user can edit', () => {
  assert.equal(getEndLine(createFile({ startLine: 1, anchor: createAnchor(code, 1, 3) })), 3);
  assert.equal(getLastUserCommentIndex([you('a'), agent('b'), you('c'), agent('d')]), 2);
  assert.equal(getLastUserCommentIndex([agent('a')]), -1);
});
