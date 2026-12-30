const assert = require('node:assert/strict');
const test = require('node:test');
const { listThreads, toThreadRow } = require('../out/review/threadList.js');

const you = { author: 'You', body: 'Why?' };
const agent = { author: 'Agent', body: 'Because' };
const thread = (id, path = 'a.txt', changes = {}) =>
  ({ id, path, side: 'after', startLine: 4, anchor: { lines: ['x'], before: [], after: [] }, comments: [you], ...changes });
const place = (entry, startLine, outdated = false) => ({ thread: entry, startLine, endLine: startLine, outdated });
const ids = (placements) => placements?.map((placement) => placement.thread.id);

test('lists threads from top to bottom, and those on other files apart', () => {
  const [low, high, unchanged, unknown] = [thread('low'), thread('high'), thread('unchanged', 'z.txt'), thread('unknown', 'b.txt')];
  const file = { path: 'a.txt' };
  const other = { path: 'z.txt' };
  const { byFile, others } = listThreads(
    [low, unchanged, high, unknown],
    new Map([[file, [place(low, 9), place(high, 2)]], [other, [place(unchanged, 1)]]]),
    [file],
  );
  assert.deepEqual(ids(byFile.get(file)), ['high', 'low']);
  assert.deepEqual(ids(others), ['unknown', 'unchanged']);
  assert.deepEqual([others[0].startLine, others[0].outdated], [4, false], 'its own line, when nothing is known');
});

test('lists a thread once when its file has staged and unstaged changes', () => {
  const both = thread('both');
  const onlyStaged = thread('staged');
  const staged = { path: 'a.txt', stagingState: 'staged' };
  const unstaged = { path: 'a.txt', stagingState: 'unstaged' };
  const entries = [[staged, [place(both, 1), place(onlyStaged, 2)]], [unstaged, [place(both, 3)]]];
  for (const placements of [new Map(entries), new Map([...entries].reverse())]) {
    const { byFile, others } = listThreads([both, onlyStaged], placements, [staged, unstaged]);
    assert.deepEqual(ids(byFile.get(unstaged)), ['both']);
    assert.deepEqual(ids(byFile.get(staged)), ['staged']);
    assert.deepEqual(others, []);
  }
});

test('a reply of an agent is not the same as resolved', () => {
  const row = (changes) => toThreadRow(place(thread('a', 'a.txt', changes), 4));
  assert.deepEqual(row({}), { id: 'a', title: 'Why?', path: 'a.txt', line: 5, resolved: false, outdated: false, hasReply: false });
  assert.deepEqual([row({ comments: [you, agent] }).hasReply, row({ comments: [you, agent] }).resolved], [true, false]);
  assert.equal(row({ comments: [agent] }).hasReply, false, 'an agent started it');
  assert.equal(row({ comments: [you, agent, you] }).hasReply, false);
  assert.equal(row({ title: 'Quantity', resolved: true }).title, 'Quantity');
  assert.equal(row({ resolved: true }).resolved, true);
});
