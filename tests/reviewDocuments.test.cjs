const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { moveLine } = require('../out/core/threadAnchor.js');
const { createRepository } = require('./helpers/gitRepository.cjs');
const { createContext, openView } = require('./helpers/vscodeStub.cjs');

const text = 'alpha start\nbeta middle\ngamma problem\ndelta after\n';

function createChangedRepository(t) {
  const repository = createRepository(t);
  repository.write('src/a.txt', 'old\n');
  repository.commitAll('Initial');
  repository.write('src/a.txt', text);
  return repository;
}

test('opens the file itself for changes that are not staged', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  git('add', '--all');
  write('src/a.txt', `${text}more\n`);
  write('new.txt', 'new\n');
  const view = await openView(t, root);

  for (const file of view.files()) {
    const { before, after } = await view.open(file);
    assert.notEqual(before.scheme, 'file');
    assert.equal(after.scheme === 'file', file.stagingState !== 'staged', file.stagingState);
    if (after.scheme === 'file') assert.equal(after.fsPath, path.join(root, file.path));
  }
});

test('the files of a branch stay read-only', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  git('switch', '-q', '-c', 'feature');
  commitAll('Second');
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.shown.controls.mode === 'branch' && view.files().length === 1, 'the branch is loaded');

  const { after } = await view.open(view.files()[0]);
  assert.notEqual(after.scheme, 'file');
  assert.equal(await view.read(after), text);
});

test('uses the preview tab, one address per file and a short title', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const first = await view.open(view.files()[0]);
  const [, , , title, options] = view.commands[0];
  assert.equal(title, 'a.txt (unstaged)');
  assert.deepEqual(options, { preview: true });

  const second = await view.open(view.files()[0], true);
  assert.deepEqual(view.commands[0][4], { preview: false });
  assert.equal(second.before.toString(), first.before.toString());
});

test('updates an open diff when its content changes', async (t) => {
  const { root, git } = createChangedRepository(t);
  const view = await openView(t, root);
  const { before } = await view.open(view.files()[0]);
  const changed = [];
  view.documents.onDidChangeFile((events) => changed.push(...events.map(({ uri }) => uri.toString())));

  git('add', '--all');
  view.repositoryChanged();
  await view.waitFor(() => view.files()[0]?.stagingState === 'staged', 'the file is staged');
  assert.deepEqual(changed, []);

  git('commit', '-q', '-m', 'Second');
  require('node:fs').writeFileSync(path.join(root, 'src/a.txt'), `${text}more\n`);
  view.repositoryChanged();
  await view.waitFor(() => changed.length > 0, 'the diff is updated');
  assert.deepEqual(changed, [before.toString()]);
  assert.equal(await view.read(before), text);
});

test('comments follow unsaved edits, and new comments use the unsaved text', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const { after } = await view.open(view.files()[0]);
  const document = view.openDocument(after, text);
  const thread = await view.addComment(view.files()[0], 2);

  document.edit(0, 0, 'first\nsecond\n');
  assert.equal(thread.range.start.line, 4);
  await view.addComment(view.files()[0], 0, 'About an unsaved line');
  const { threads } = await view.provider.getReviewComments();
  assert.deepEqual(
    threads.map(({ startLine, code, outdated }) => ({ startLine, code, outdated })),
    [
      { startLine: 4, code: 'gamma problem', outdated: false },
      { startLine: 0, code: 'first', outdated: false },
    ],
  );
});

test('shown comments move with edits and become outdated when their code is gone', async (t) => {
  const { root, write } = createChangedRepository(t);
  const view = await openView(t, root);
  const { after } = await view.open(view.files()[0]);
  await view.addComment(view.files()[0], 2);
  view.openDocument(after, text).close();
  assert.equal(view.threads.length, 0);
  // Opening the file again shows the stored comment.
  await view.open(view.files()[0]);
  const document = view.openDocument(after, text);
  const [thread] = view.threads;
  assert.equal(thread.range.start.line, 2);

  document.edit(0, 0, 'new\n');
  assert.equal(thread.range.start.line, 3);

  document.edit(3, 4, 'something else\n');
  write('src/a.txt', 'new\nalpha start\nbeta middle\nsomething else\ndelta after\n');
  view.repositoryChanged();
  await view.waitFor(() => thread.label !== undefined, 'the comment is outdated');
  assert.match(thread.label, /gamma problem/);
  assert.equal(thread.range.start.line, 3);
  assert.equal(view.threads.length, 1);
});

test('restores a diff that was closed while it was opened again', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const { before } = await view.open(view.files()[0]);
  view.openDocument(before, 'old\n').close();
  assert.equal(await view.read(before), 'old\n');
});

test('opens the last review and restores the diffs of any review after a restart', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  git('switch', '-q', '-c', 'feature');
  commitAll('Second');
  write('src/a.txt', `${text}local\n`);
  const context = createContext();
  const first = await openView(t, root, context);
  const local = await first.open(first.files()[0]);
  first.send({ type: 'mode', mode: 'branch' });
  await first.waitFor(() => first.files()[0]?.stagingState === undefined && first.files().length, 'the branch is loaded');
  await first.addComment(first.files()[0], 2);
  const branch = await first.open(first.files()[0]);

  const second = await openView(t, root, context);
  assert.equal(second.shown.controls.mode, 'branch');
  assert.equal(await second.read(branch.after), text);
  assert.equal(await second.read(branch.before), 'old\n');
  assert.equal(second.threads.length, 1);
  assert.equal(await second.read(local.before), text);
  assert.equal(second.shown.controls.mode, 'branch');
  // The other side of the local diff is the file itself, which can have comments again.
  await second.comments.addComment({
    text: 'Local', thread: { uri: local.after, range: { start: { line: 4 }, end: { line: 4 } } },
  });
  assert.deepEqual(second.errors, []);
});

test('does not restore a change that is gone', async (t) => {
  const { root, commitAll } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  const { before } = await first.open(first.files()[0]);
  commitAll('Second');
  const second = await openView(t, root, context);
  await assert.rejects(
    second.read(before),
    /no longer in the review/,
  );
});

test('keeps the comments when only the language of a document changes', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const { after } = await view.open(view.files()[0]);
  view.openDocument(after, text);
  await view.addComment(view.files()[0], 2);
  const { textDocuments } = require('vscode').workspace;
  view.documents.documentClosed(textDocuments[0]);
  await view.addComment(view.files()[0], 1);
  assert.deepEqual(view.errors, []);
});

test('moves lines along with edits', () => {
  const edit = (startLine, startCharacter, endLine, endCharacter, newText) => ({
    range: {
      start: { line: startLine, character: startCharacter },
      end: { line: endLine, character: endCharacter },
    },
    text: newText,
  });
  assert.equal(moveLine(5, [edit(5, 0, 5, 0, 'new\n')]), 6);
  assert.equal(moveLine(5, [edit(5, 3, 5, 3, '\n')]), 5);
  assert.equal(moveLine(5, [edit(2, 0, 4, 0, '')]), 3);
  assert.equal(moveLine(5, [edit(4, 6, 5, 0, '')]), 4);
  assert.equal(moveLine(5, [edit(3, 0, 8, 0, 'one\n')]), 4);
  assert.equal(moveLine(5, [edit(6, 0, 7, 0, '')]), 5);
  assert.equal(moveLine(5, [edit(7, 0, 7, 0, 'x\n'), edit(1, 0, 1, 0, 'x\ny\n')]), 7);
});
