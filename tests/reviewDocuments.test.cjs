const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { inflateSync } = require('node:zlib');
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
  const added = await view.addComment(view.files()[0], 0, 'About an unsaved line');
  assert.deepEqual([thread, added].map(({ range, label }) => [range.start.line, label]), [[4, undefined], [0, undefined]]);
  assert.deepEqual(
    view.commentFiles.getThreads(root).map(({ anchor }) => anchor.lines),
    [['first'], ['gamma problem']],
  );
});

test('shown comments move with edits and become outdated when their code is gone', async (t) => {
  const { root, write } = createChangedRepository(t);
  const view = await openView(t, root);
  const { after } = await view.open(view.files()[0]);
  await view.addComment(view.files()[0], 2);
  view.openDocument(after, text).close();
  // It stays in the panel, and opening the file again shows it.
  assert.equal(view.threads.length, 1);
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

const image = (...bytes) => Buffer.from([0x89, 0, ...bytes]);

function createChangedImages(t) {
  const repository = createRepository(t);
  repository.write('edited.png', image(1));
  repository.write('deleted.png', image(2));
  repository.write('data.bin', image(3));
  repository.commitAll('Initial');
  repository.write('edited.png', image(4));
  repository.write('data.bin', image(5));
  repository.write('added.png', image(6));
  repository.git('rm', '-q', 'deleted.png');
  return repository;
}

const readBytes = async (view, uri) => Buffer.from(await view.documents.readFile(uri));
const getFile = (view, name) => view.files().find((file) => file.path === name);
/** Checks the pixel itself: its data starts after the header, and ends with how opaque it is. */
const isTransparentPixel = (bytes) => bytes.subarray(1, 4).toString() === 'PNG'
  && bytes.readUInt32BE(16) === 1 && bytes.readUInt32BE(20) === 1
  && inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33))).at(-1) === 0;

test('shows both sides of an image, and an empty image where it does not exist', async (t) => {
  const { root } = createChangedImages(t);
  const view = await openView(t, root);
  assert.deepEqual(
    view.files().filter(({ warning }) => warning).map((file) => file.path),
    ['data.bin'],
  );

  const edited = await view.open(getFile(view, 'edited.png'));
  assert.deepEqual(await readBytes(view, edited.before), image(1));
  assert.equal(edited.after.fsPath, path.join(root, 'edited.png'));
  const added = await view.open(getFile(view, 'added.png'));
  assert.ok(isTransparentPixel(await readBytes(view, added.before)));
  assert.equal(added.after.fsPath, path.join(root, 'added.png'));
  const deleted = await view.open(getFile(view, 'deleted.png'));
  assert.deepEqual(await readBytes(view, deleted.before), image(2));
  assert.ok(isTransparentPixel(await readBytes(view, deleted.after)));
  assert.deepEqual(view.errors, []);
});

test('updates an image while it is shown, and forgets it when it is closed', async (t) => {
  const { root, git, write, commitAll } = createChangedImages(t);
  const view = await openView(t, root);
  const { before } = await view.open(getFile(view, 'edited.png'));
  const isOpen = () => {
    const { review } = view.provider.session.state;
    return view.documents.findOpenChanges(review.key)({ path: 'edited.png', stagingState: 'unstaged' });
  };
  const watchers = [view.documents.watch(before), view.documents.watch(before)];
  const changed = [];
  view.documents.onDidChangeFile((events) => changed.push(...events.map(({ uri }) => uri.toString())));
  const { mtime } = await view.documents.stat(before);
  assert.ok(mtime > 0);

  git('add', '--all');
  commitAll('Second');
  write('edited.png', image(7));
  view.repositoryChanged();
  await view.waitFor(() => changed.length > 0, 'the image is updated');
  assert.deepEqual(changed, [before.toString()]);
  assert.deepEqual(await readBytes(view, before), image(4));

  watchers[0].dispose();
  assert.equal(isOpen(), true);
  watchers[1].dispose();
  assert.equal(isOpen(), false);
  // VS Code can open it again without the view.
  assert.deepEqual(await readBytes(view, before), image(4));
});

test('opens an image of a branch, and restores it after a restart', async (t) => {
  const { root, git, commitAll } = createChangedImages(t);
  git('switch', '-q', '-c', 'feature');
  commitAll('Second');
  const context = createContext();
  const first = await openView(t, root, context);
  first.send({ type: 'mode', mode: 'branch' });
  await first.waitFor(() => first.shown.controls.mode === 'branch' && first.files().length > 0, 'the branch is loaded');
  const { before, after } = await first.open(getFile(first, 'edited.png'));

  const second = await openView(t, root, context);
  assert.deepEqual(await readBytes(second, before), image(1));
  assert.deepEqual(await readBytes(second, after), image(4));
});
