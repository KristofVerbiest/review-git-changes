const assert = require('node:assert/strict');
const test = require('node:test');
const { formatCommentFile, getEndLine, getLastUserCommentIndex, getTitle, parseCommentFile } = require('../out/core/commentFile.js');
const { commentGuide } = require('../out/core/commentGuide.js');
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
  assert.equal(formatCommentFile(createFile()), `File: src/cart/cart.ts:3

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
    { title: 'Any: title, for a.ts:3 `x`' },
    { title: 'File: a.ts:3', side: 'before', resolved: true },
    { path: 'docs/a file: 12.md' },
    { startLine: 97, anchor: createAnchor(manyLines, 97, 99) },
    { startLine: 0, anchor: createAnchor(code, 0, 5) },
    { startLine: 0, anchor: createAnchor([''], 0, 0) },
    { startLine: 1, anchor: createAnchor(['```', '', '> 1 | ## You', '```'], 1, 2) },
  ]) {
    assert.deepEqual(roundTrip(createFile(changes)), createFile(changes));
  }
});

test('says what a person or an agent needs to know about the code', () => {
  const text = formatCommentFile(createFile({
    title: 'Quantity',
    side: 'before',
    resolved: true,
    startLine: 1,
    anchor: createAnchor(code, 1, 2),
  }));
  assert.match(text, /^# Quantity\n\nFile: src\/cart\/cart\.ts:2-3\nSide: before the change\nStatus: resolved\n\n```\n/);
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

const short = (place, block, rest = '## Agent\n\nWhy?\n') => parseCommentFile(`File: ${place}\n\n${block}\n\n${rest}`);

test('reads a comment of an agent that only has the commented lines', () => {
  assert.deepEqual(short('src/cart.ts:17-18', '```\n  a();\n\n```'), {
    path: 'src/cart.ts', side: 'after', startLine: 16,
    anchor: { lines: ['  a();', ''], before: [], after: [] },
    comments: [agent('Why?')],
  });
  assert.equal(short('a.ts:3', 'Side: before the change\n\n```\nx\n```').side, 'before');
  assert.deepEqual(short('a.ts:3-9', '```ts\nx\n```').anchor.lines, ['x'], 'the code counts, not the line numbers');
  assert.deepEqual(short('a.md:3', '````md\n```\nx\n```\n````').anchor.lines, ['```', 'x', '```']);
  for (const [place, block] of [['a.ts:3', '```\n```'], ['a.ts:0', '```\nx\n```'], ['a.ts', '```\nx\n```'], ['a.ts:3', 'x'], ['a.ts:3', '```\nx']]) {
    assert.equal(short(place, block), undefined, place + block);
  }
  assert.equal(short('a.ts:3', '```\nx\n```', 'Why?'), undefined);
});

test('accepts any title, or none, and lines in another order', () => {
  const read = (header) => parseCommentFile(`${header}\n\n\`\`\`\nx\n\`\`\`\n\n## Agent\n\n\nWhy?\nBecause\n`);
  for (const title of ['src/cart.ts:17', 'Side: before the change', '"Quantity" is *ignored* #1', '## You']) {
    assert.deepEqual([read(`# ${title}\n\nFile: a.ts:3`).title, read(`# ${title}\n\nFile: a.ts:3`).path], [title, 'a.ts']);
  }
  assert.equal(read('### Smaller\nFile: a.ts:3').title, 'Smaller');
  const reordered = read('Status: resolved\nSide: before the change\nFile: a.ts:3\n# Last');
  assert.deepEqual([reordered.title, reordered.side, reordered.resolved], ['Last', 'before', true]);

  assert.equal(getTitle(read('# Quantity\nFile: a.ts:3')), 'Quantity');
  for (const header of ['File: a.ts:3', '#\nFile: a.ts:3', '# \nFile: a.ts:3']) {
    assert.equal(getTitle(read(header)), 'Why?', header);
  }
});

test('writes line numbers in the commen of an agent when the user replies', () => {
  const file = short('a.ts:3', '```\nx\n```');
  const replied = { ...file, comments: [...file.comments, you('Because')] };
  assert.match(formatCommentFile(replied), /^> 3 \| x$/m);
  assert.deepEqual(roundTrip(replied), replied);
});

test('the guide for agents has an example that can be read', () => {
  const example = commentGuide.match(/````markdown\n([^]*?)\n````/)[1];
  const { title, path, startLine, anchor, comments } = parseCommentFile(example);
  assert.equal(title, 'The total ignores the quantity');
  assert.deepEqual([path, startLine, anchor.lines.length], ['src/cart.ts', 16, 2]);
  assert.equal(comments[0].author, 'Agent');
  assert.ok(commentGuide.includes('`Side: before the change`'));
});

test('refuses a file that it does not understand completely', () => {
  const text = formatCommentFile(createFile());
  for (const damaged of [
    '',
    'Some notes',
    text.replace('File: src/cart/cart.ts:3', '# src/cart/cart.ts:3'),
    text.replace('File: src/cart/cart.ts:3', '# One\n# Two\n$&'),
    text.replace('File: src/cart/cart.ts:3', '$&\n$&'),
    text.replace('cart.ts:3', '$&\nSide: after'),
    ...['../cart.ts', '/cart.ts', 'src/../../cart.ts', 'C:/cart.ts', '..\\cart.ts']
      .map((outside) => text.replace('src/cart/cart.ts', () => outside)),
    text.replace('cart.ts:3', '$&\n\nReview: branch main'),
    text.replace('cart.ts:3', '$&\n\nSide: before the change\nStatus: fixed'),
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
