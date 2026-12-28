const assert = require('node:assert/strict');
const test = require('node:test');
const { createAnchor, locateAnchor } = require('../out/core/threadAnchor.js');
const { placeThreads } = require('../out/review/threadPlacement.js');

const source = ['function first() {', '  return null;', '}', '', 'function second() {', '  return null;', '}'];

function locate(startLine, endLine, content) {
  return locateAnchor(createAnchor(source, startLine, endLine), content, startLine);
}

test('finds every line of unchanged content at its own place', () => {
  source.forEach((_line, index) => {
    assert.deepEqual(locate(index, index, source), { startLine: index, endLine: index, found: true });
  });
});

test('follows lines that move, also when the same line occurs twice', () => {
  assert.equal(locate(5, 5, ['// new', '// new', ...source]).startLine, 7);
  assert.deepEqual(locate(4, 6, ['// new', ...source]), { startLine: 5, endLine: 7, found: true });
});

test('does not move to an unrelated brace or an identical line elsewhere', () => {
  assert.equal(locate(6, 6, ['class Other {', '}']).found, false);
  assert.equal(locate(1, 1, ['function third() {', '  return null;', '}', 'x', 'y', 'function fourth() {', '  return null;']).found, false);
});

test('marks a changed line as not found, near the lines around it', () => {
  const changed = ['// new', ...source];
  changed[6] = '  return 1;';
  assert.deepEqual(locate(5, 5, changed), { startLine: 6, endLine: 6, found: false });
});

test('handles empty content', () => {
  assert.deepEqual(locate(4, 6, ['']), { startLine: 0, endLine: 0, found: false });
});

function file(stagingState, text, overrides = {}) {
  return { path: 'a.txt', stagingState, status: 'modified', beforeContent: Buffer.from('old'), afterContent: Buffer.from(text), ...overrides };
}

function thread(overrides = {}) {
  return {
    id: '1', path: 'a.txt', branch: 'main', side: 'after', startLine: 0,
    anchor: createAnchor(['commented line'], 0, 0), comments: [], ...overrides,
  };
}

const place = (threads, files) => placeThreads(threads, files, new Set(['main']));

test('places a thread in the staged and unstaged files that have the code', () => {
  const staged = file('staged', 'commented line');
  const unstaged = file('unstaged', 'first\r\ncommented line');
  const placements = place([thread()], [staged, unstaged]);
  assert.equal(placements.get(staged)[0].startLine, 0);
  assert.equal(placements.get(unstaged)[0].startLine, 1);

  const removed = file('unstaged', 'something else');
  const next = place([thread()], [staged, removed]);
  assert.equal(next.get(staged)[0].outdated, false);
  assert.equal(next.has(removed), false);
});

test('shows an outdated thread once, in the newest version', () => {
  const staged = file('staged', 'one');
  const unstaged = file('unstaged', 'two');
  const placements = place([thread()], [staged, unstaged]);
  assert.equal(placements.has(staged), false);
  assert.equal(placements.get(unstaged)[0].outdated, true);
});

test('follows a renamed file, but not a copied one', () => {
  const change = { path: 'b.txt', previousPath: 'a.txt' };
  const renamed = file(undefined, 'commented line', { ...change, status: 'renamed' });
  const copied = file(undefined, 'commented line', { ...change, status: 'copied' });
  assert.equal(place([thread()], [renamed]).get(renamed).length, 1);
  assert.equal(place([thread()], [copied]).size, 0);
});

test('keeps the lines of a comment on a file that cannot be read', () => {
  const damaged = file('unstaged', '', { afterContent: undefined, problem: 'Damaged' });
  const [placement] = place([thread({ startLine: 4, anchor: createAnchor(['one', 'two'], 0, 1) })], [damaged]).get(damaged);
  assert.deepEqual([placement.startLine, placement.endLine, placement.outdated], [4, 5, false]);
});

test('keeps comments of a staged rename when the file is renamed again', () => {
  const renamed = file('unstaged', 'commented line', {
    path: 'c.txt', previousPath: 'a.txt', stagedPath: 'b.txt', status: 'renamed',
  });
  const staged = thread({ path: 'b.txt' });
  assert.equal(place([staged], [renamed]).get(renamed).length, 1);
});

test('shows a comment of another branch only where its code is', () => {
  const other = thread({ branch: 'other' });
  const same = file('unstaged', 'first\ncommented line');
  assert.equal(place([other], [same]).get(same)[0].startLine, 1);
  assert.equal(place([other], [file('unstaged', 'something else')]).size, 0);
  assert.equal(place([other], [file('unstaged', '', { problem: 'Damaged' })]).size, 0);
  assert.equal(place([other], [file('unstaged', 'commented line', { isUnknown: true })]).size, 0);
});

test('does not call a comment outdated before its file is loaded', () => {
  const unknown = file('unstaged', '', { afterContent: undefined, isUnknown: true });
  assert.equal(place([thread()], [unknown]).get(unknown)[0].outdated, false);
});
