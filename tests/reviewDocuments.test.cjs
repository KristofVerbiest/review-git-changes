const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { moveLine } = require('../out/commentAnchor.js');
const { createRepository } = require('./helpers/gitRepository.cjs');
const { openView } = require('./helpers/vscodeStub.cjs');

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
    assert.equal(after.scheme === 'file', file.layer !== 'staged', file.layer);
    if (after.scheme === 'file') assert.equal(after.fsPath, path.join(root, file.path));
  }
});

test('commits stay read-only', async (t) => {
  const { root, commitAll } = createChangedRepository(t);
  commitAll('Second');
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'commit' });
  await view.waitFor(() => view.files().length === 1, 'the commit is loaded');

  const { after } = await view.open(view.files()[0]);
  assert.notEqual(after.scheme, 'file');
  assert.equal(view.documents.provideTextDocumentContent(after), text);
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
  view.documents.onDidChange((uri) => changed.push(uri.toString()));

  git('add', '--all');
  view.repositoryChanged();
  await view.waitFor(() => view.files()[0]?.layer === 'staged', 'the file is staged');
  assert.deepEqual(changed, []);

  git('commit', '-q', '-m', 'Second');
  require('node:fs').writeFileSync(path.join(root, 'src/a.txt'), `${text}more\n`);
  view.repositoryChanged();
  await view.waitFor(() => changed.length > 0, 'the diff is updated');
  assert.deepEqual(changed, [before.toString()]);
  assert.equal(view.documents.provideTextDocumentContent(before), text);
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
  assert.equal(view.documents.provideTextDocumentContent(before), 'old\n');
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
