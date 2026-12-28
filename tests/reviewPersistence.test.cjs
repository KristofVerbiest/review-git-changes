const assert = require('node:assert/strict');
const { mkdirSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRepository } = require('./helpers/gitRepository.cjs');
const { createContext, openView } = require('./helpers/vscodeStub.cjs');

const lines = (...values) => `${values.join('\n')}\n`;
const original = ['alpha start', 'beta middle', 'gamma problem', 'delta after', 'epsilon end'];

function createChangedRepository(t) {
  const repository = createRepository(t);
  repository.write('a.txt', lines('old'));
  repository.write('b.txt', lines('old'));
  repository.commitAll('Initial');
  repository.write('a.txt', lines(...original));
  return repository;
}

async function refresh(view, isDone, description) {
  view.repositoryChanged();
  await view.waitFor(isDone, description);
}

test('comments are still there after a commit and a reload', async (t) => {
  const { root, write, commitAll } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2);

  commitAll('Commit the change');
  write('a.txt', lines(...original, 'one more'));
  const second = await openView(t, root, context);

  assert.equal(second.files()[0].commentCount, 1);
  await second.open(second.files()[0]);
  assert.deepEqual(second.threads.map(({ range }) => range.start.line), [2]);
});

/** What the Comments panel lists: the scheme and path of each document, and the line. */
const listed = (view) => view.threads
  .map(({ uri, range }) => `${uri.scheme}:${path.basename(uri.path)}:${range.start.line + 1}`).sort();

test('the panel lists the comments of a review without opening a diff', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  write('b.txt', lines('new'));
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2);
  await first.addComment(first.files()[1], 0);

  const view = await openView(t, root, context);
  assert.deepEqual(listed(view), ['file:a.txt:3', 'file:b.txt:1']);
  view.send({ type: 'showCommentsPanel' });
  await view.waitFor(() => view.commands.some(([command]) => command === 'workbench.action.focusCommentsPanel'), 'the panel is shown');

  // Deleting and undoing also work for files that are not open.
  view.send({ type: 'deleteAll', scope: 'review' });
  await view.waitFor(() => view.threads.length === 0, 'the comments are gone');
  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.threads.length === 2, 'the comments are back');

  // The comments of another branch are not in the panel.
  commitAll('Commit the changes');
  git('switch', '-q', '-c', 'other', 'HEAD~1');
  write('c.txt', lines('new'));
  await refresh(view, () => view.paths()[0] === 'c.txt', 'the other branch is shown');
  assert.equal(view.shown.comments.others.text, '2 comments on other branches');
  assert.deepEqual(view.threads, []);
});

test('the panel lists a comment once when its file is staged and changed again', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2);
  git('add', '--all');
  write('a.txt', lines(...original, 'one more'));

  const view = await openView(t, root, context);
  assert.deepEqual(view.files().map(({ commentCount }) => commentCount), [1, 1]);
  assert.deepEqual(listed(view), ['file:a.txt:3']);
});

test('a listed file that is opened gets its reply and follows edits, and stays listed when it closes', async (t) => {
  const { root } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2, 'Why?');

  const view = await openView(t, root, context);
  const [thread] = view.threads;
  // A click in the panel opens the file itself.
  const document = view.openDocument(thread.uri, lines(...original));
  assert.deepEqual(view.threads, [thread]);
  document.edit(0, 0, 'new first\n');
  assert.equal(thread.range.start.line, 3);
  await view.comments.addComment({ thread, text: 'Any news?' });
  assert.equal(thread.comments.length, 2);
  document.close();
  assert.deepEqual(listed(view), ['file:a.txt:3']);
});

test('comments in files that are no longer changed are only in the panel', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2);
  commitAll('Commit the change');

  const view = await openView(t, root, context);
  assert.deepEqual(view.shown.nodes, []);
  assert.equal(view.shown.comments.review.text, '1 comment');
  assert.deepEqual(listed(view), ['file:a.txt:3']);

  git('rm', '-q', 'a.txt');
  git('commit', '-qm', 'Delete');
  await refresh(view, () => view.threads[0]?.label !== undefined, 'the file is gone');
  assert.match(view.threads[0].label, /^Outdated.*gamma problem/);
  assert.equal(view.threads.length, 1);
  assert.equal(await view.read(view.threads[0].uri), '');
  assert.deepEqual(view.errors, []);
});

test('staging a file keeps its comments and its tick', async (t) => {
  const { root, git } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);
  view.send({ type: 'check', id: view.files()[0].id, checked: true });
  await view.waitFor(() => view.files()[0].checked, 'the tick is shown');

  git('add', 'a.txt');
  await refresh(view, () => view.files()[0].stagingState === 'staged', 'the file is staged');
  assert.equal(view.files()[0].commentCount, 1);
  assert.equal(view.files()[0].checked, true);
});

test('a tick disappears when the file changes again', async (t) => {
  const { root, write } = createChangedRepository(t);
  const context = createContext();
  const view = await openView(t, root, context);
  view.send({ type: 'check', id: view.files()[0].id, checked: true });
  await view.waitFor(() => view.files()[0].checked, 'the tick is shown');

  write('a.txt', lines(...original, 'one more'));
  await refresh(view, () => view.files()[0].addedLines === 6, 'the new content is loaded');
  assert.equal(view.files()[0].checked, false);
  assert.equal((await openView(t, root, context)).files()[0].checked, false);
});

test('a comment follows its line and becomes outdated when the line is removed', async (t) => {
  const { root, write } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);

  write('a.txt', lines('new first', 'new second', ...original));
  await refresh(view, () => view.files()[0].addedLines === 7, 'lines are added above');
  await view.open(view.files()[0]);
  assert.equal(view.threads.at(-1).range.start.line, 4);
  assert.equal(view.threads.at(-1).label, undefined);

  write('a.txt', lines(...original.filter((line) => !line.includes('problem'))));
  await refresh(view, () => view.files()[0].addedLines === 4, 'the line is removed');
  assert.equal(view.files()[0].commentCount, 1);
  await view.open(view.files()[0]);
  assert.match(view.threads.at(-1).label, /^Outdated.*gamma problem/);
});

test('comments in a branch review survive a new commit on the branch', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  const context = createContext();
  const openBranchReview = async () => {
    const view = await openView(t, root, context);
    view.send({ type: 'target', targetBranch: 'feature' });
    view.send({ type: 'mode', mode: 'branch' });
    await view.waitFor(() => view.files().length === 1, 'the branch review is loaded');
    return view;
  };
  const first = await openBranchReview();
  await first.addComment(first.files()[0], 2);

  write('a.txt', lines('new first', ...original));
  commitAll('Second');
  const second = await openBranchReview();
  assert.equal(second.files()[0].commentCount, 1);
  await second.open(second.files()[0]);
  assert.equal(second.threads[0].range.start.line, 3);
});

test('a branch review keeps its comments when the base changes', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.files().length === 1, 'the branch review is loaded');
  assert.equal(view.shown.controls.base.name, 'main');
  await view.addComment(view.files()[0], 2);

  git('remote', 'add', 'origin', 'https://example.invalid/x.git');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  await refresh(view, () => view.shown.controls.base?.name === 'origin/main', 'the remote is used');
  await view.waitFor(() => view.files()[0]?.commentCount === 1, 'the comment is shown');

  view.send({ type: 'chooseBase', ref: 'refs/heads/main' });
  await view.waitFor(() => view.shown.controls.base?.name === 'main', 'the chosen base is used');
  await view.waitFor(() => view.files()[0]?.commentCount === 1, 'the comment is shown');

  view.send({ type: 'chooseBase' });
  await view.waitFor(() => view.shown.controls.base?.name === 'origin/main', 'the choice is undone');
  assert.deepEqual(view.errors, []);
});

test('a reply is shown in every open document with the thread', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  git('add', '--all');
  write('a.txt', lines(...original, 'one more'));
  const view = await openView(t, root);
  const [staged, unstaged] = view.files();
  await view.addComment(staged, 2);
  await view.open(unstaged);
  assert.equal(view.threads.length, 2);

  await view.comments.addComment({ thread: view.threads[1], text: 'Done' });
  assert.deepEqual(view.threads.map((thread) => thread.comments.length), [2, 2]);
});

test('deletes the comments of this review or of other branches, and undoes that', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  write('a.txt', lines(...original, 'one more'));
  write('b.txt', lines('new'));
  const view = await openView(t, root);
  const { type, ...nothing } = view.shown.comments;
  assert.deepEqual(nothing, { review: undefined, others: undefined, unreadable: [], deleted: undefined });

  await view.addComment(view.files()[0], 1);
  await view.addComment(view.files()[0], 2);
  git('checkout', '-q', '-b', 'other');
  await refresh(view, () => view.shown.controls.activeBranch === 'other', 'another branch is active');
  // Their code is in a changed file, so they are still part of this review.
  assert.equal(view.shown.comments.review.text, '2 comments');
  await view.addComment(view.files()[1], 0);
  write('a.txt', lines('something else'));
  await refresh(view, () => view.files()[0].commentCount === 0, 'the code of the other branch is gone');
  git('branch', '-q', '-D', 'feature');
  assert.equal(view.shown.comments.review.text, '1 comment');
  assert.deepEqual(view.shown.comments.others, { text: '2 comments on other branches', details: 'feature: 2\nShow the files' });

  const revealed = (command) => view.commands.find(([name]) => name === command)?.[1].fsPath;
  view.send({ type: 'showOtherComments' });
  await view.waitFor(() => revealed('revealFileInOS'), 'the files are shown outside VS Code');
  assert.equal(revealed('revealFileInOS'), commentPath(root, 'feature'));

  const branches = () => view.commentFiles.getThreads(root).map(({ branch }) => branch);
  view.send({ type: 'deleteAll', scope: 'review' });
  await view.waitFor(() => !view.shown.comments.review, 'the comment is deleted');
  assert.deepEqual(branches(), ['feature', 'feature']);
  assert.deepEqual(view.shown.comments.deleted, { text: '1 comment deleted.', details: 'other/b.txt-1' });

  view.send({ type: 'deleteAll', scope: 'others' });
  await view.waitFor(() => !view.shown.comments.others, 'the other comments are deleted');
  assert.deepEqual(branches(), []);
  assert.deepEqual(view.threads, []);
  assert.equal(view.shown.comments.deleted.text, '2 comments deleted.');

  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.shown.comments.others?.text === '2 comments on other branches', 'they are back');
  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.shown.comments.review?.text === '1 comment', 'the first one is back');
  assert.equal(view.shown.comments.deleted, undefined);
  assert.equal(view.files()[1].commentCount, 1);
  assert.deepEqual(view.questions, []);
  assert.deepEqual(view.errors, []);
});

test('undo shows a deleted comment in the open diff again', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  view.openDocument(thread.uri, lines(...original));
  await view.comments.delete(thread);
  assert.deepEqual(view.threads, []);

  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.threads.length === 1, 'the comment is shown again');
  assert.equal(view.threads[0].range.start.line, 2);
  assert.deepEqual(view.threads[0].comments.map(({ body }) => body), ['Why?']);
});

test('dismissing the message about deleted comments also forgets earlier ones, until the next delete', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  for (const line of [0, 1]) {
    await view.comments.delete(await view.addComment(view.files()[0], line));
  }
  assert.equal(view.shown.comments.deleted.text, '1 comment deleted.');

  view.send({ type: 'dismissDeleted' });
  await view.waitFor(() => !view.shown.comments.deleted, 'the message is gone');
  view.repositoryChanged();
  view.send({ type: 'undoDelete' });
  await view.comments.delete(await view.addComment(view.files()[0], 2));
  assert.equal(view.shown.comments.deleted.text, '1 comment deleted.');
  assert.deepEqual(view.commentFiles.getThreads(root), []);
  assert.deepEqual(view.errors, []);
});

const commentPath = (root, name) => path.join(root, '.review-git-changes', 'comments', name);
const hint = /<!-- Write your reply here.*-->/;
/** Writes in the file of a comment, as an agent does. */
function writeReply(view, root, name, reply) {
  const file = commentPath(root, name);
  writeFileSync(file, readFileSync(file, 'utf8').replace(hint, () => reply));
  view.commentFileChanged();
}
const bodies = (thread) => thread.comments.map(({ body }) => body.value ?? body);

test('a comment is a file that Git does not see, until it is deleted', async (t) => {
  const { root, git } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  const text = readFileSync(commentPath(root, 'main/a.txt-3.md'), 'utf8');
  assert.match(text, /^# a\.txt:3\n\nReview: branch main\n/);
  assert.match(text, /^> 3 \| gamma problem$/m);
  assert.equal(git('status', '--porcelain'), 'M a.txt');

  await view.comments.delete(thread);
  assert.equal(existsSync(path.join(root, '.review-git-changes')), false);
  assert.equal(view.files()[0].commentCount, 0);
  assert.deepEqual(view.threads, []);
});

test('a reply that an agent writes in the file appears in the open diff', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');

  writeReply(view, root, 'main/a.txt-3.md', 'Because `gamma`.');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
  assert.deepEqual(bodies(thread), ['Why?', 'Because `gamma`.']);
  assert.equal(view.shown.comments.review.text, '1 comment, 1 answered');
  assert.equal(thread.comments[1].author.name, 'Agent');

  await view.comments.addComment({ thread, text: 'Fine' });
  assert.deepEqual(bodies(thread), ['Why?', 'Because `gamma`.', 'Fine']);
  writeReply(view, root, 'main/a.txt-3.md', 'Thanks');
  await view.waitFor(() => thread.comments.length === 4, 'the second reply is shown');
  assert.equal(view.threads.length, 1);
  assert.deepEqual(view.errors, []);
});

test('copies a path that an agent can use in the folder that is open', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2);
  await view.comments.copyPath(thread);
  assert.equal(view.copied(), '.review-git-changes/comments/main/a.txt-3.md');
  view.send({ type: 'copyCommentsPath' });
  await view.waitFor(() => view.copied() === '.review-git-changes/comments/main', 'the path of the folder is copied');

  // This one is only shown because a changed file has the same code. The other one is not shown.
  const text = readFileSync(commentPath(root, 'main/a.txt-3.md'), 'utf8').replace('branch main', 'branch old');
  mkdirSync(commentPath(root, 'old'));
  writeFileSync(commentPath(root, 'old/a.txt-3.md'), text);
  writeFileSync(commentPath(root, 'old/gone.txt-3.md'), text.replace('# a.txt', '# gone.txt'));
  view.commentFileChanged();
  await view.waitFor(() => view.shown.comments.others, 'the other comments are counted');
  view.send({ type: 'copyCommentsPath' });
  await view.waitFor(() => view.copied() === [
    '.review-git-changes/comments/main',
    '.review-git-changes/comments/old/a.txt-3.md',
  ].join('\n'), 'only the comments of the review are copied');

  view.openFolders(path.join(root, 'src'));
  await view.comments.copyPath(thread);
  assert.equal(view.copied(), commentPath(root, 'main/a.txt-3.md'));
  view.openFolders(root, path.join(root, '..', 'other'));
  await view.comments.copyPath(thread);
  assert.equal(view.copied(), commentPath(root, 'main/a.txt-3.md'));
});

test('a reply does not disturb the user who is editing a comment', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  view.comments.startEdit(thread.comments[0]);
  const [editing] = thread.comments;
  assert.equal(editing.contextValue, 'editing');

  writeReply(view, root, 'main/a.txt-3.md', 'Because');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
  assert.equal(thread.comments[0], editing);

  // VS Code puts the new text in the same object.
  editing.body = 'Why so?';
  await view.comments.saveEdit(editing);
  assert.deepEqual(bodies(thread), ['Why so?', 'Because']);
  assert.match(readFileSync(commentPath(root, 'main/a.txt-3.md'), 'utf8'), /Why so\?\n\n## Agent\n\nBecause/);

  view.comments.startEdit(thread.comments[0]);
  thread.comments[0].body = 'Never mind';
  view.comments.cancelEdit(thread.comments[0]);
  assert.deepEqual(bodies(thread), ['Why so?', 'Because']);
});

test('uses a reply that was not noticed yet, instead of overwriting it', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  const file = commentPath(root, 'main/a.txt-3.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace(hint, 'Because'));
  await view.comments.addComment({ thread, text: 'Any news?' });
  assert.deepEqual(bodies(thread), ['Why?', 'Because', 'Any news?']);
});

test('says that a file cannot be read, and does not overwrite it', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  const file = commentPath(root, 'main/a.txt-3.md');
  const text = readFileSync(file, 'utf8');
  const damaged = text.replace('Review:', 'Status: fixed\nReview:');
  writeFileSync(file, damaged);
  await assert.rejects(view.comments.addComment({ thread, text: 'More' }), /Cannot read .*a\.txt-3\.md/);
  assert.equal(readFileSync(file, 'utf8'), damaged);

  view.commentFileChanged();
  await view.waitFor(() => view.shown.comments.unreadable.length > 0, 'the problem is shown');
  const [unreadable] = view.shown.comments.unreadable;
  assert.deepEqual(unreadable, {
    path: '.review-git-changes/comments/main/a.txt-3.md', name: 'a.txt-3.md', canOpen: true,
  });
  view.send({ type: 'openUnreadableComment', path: unreadable.path });
  await view.waitFor(() => view.shownDocuments.length > 0, 'the file is opened');
  assert.equal(view.shownDocuments[0].fsPath, file);
  // Deleting the others does not touch it.
  view.send({ type: 'deleteAll', scope: 'review' });
  writeFileSync(file, text);
  view.commentFileChanged();
  await view.waitFor(() => view.shown.comments.unreadable.length === 0 && view.files()[0].commentCount === 1, 'it is readable again');
});

test('a comment stays after a commit and in a new branch, but not where its code is gone', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);

  git('switch', '-q', '-c', 'feature');
  await refresh(view, () => view.shown.controls.activeBranch === 'feature', 'the branch is active');
  assert.equal(view.files()[0].commentCount, 1);

  commitAll('Commit the change');
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.shown.controls.mode === 'branch' && view.files().length === 1, 'the branch is shown');
  assert.equal(view.files()[0].commentCount, 1);

  write('a.txt', lines('something else'));
  commitAll('Replace the code');
  await refresh(view, () => view.files()[0]?.addedLines === 1, 'the new commit is shown');
  assert.equal(view.files()[0].commentCount, 0);
});

test('a reply is shown in the diff of another review than the one in the view', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  write('b.txt', lines('new'));
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.paths()[0] === 'a.txt', 'the branch is shown');
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  view.send({ type: 'mode', mode: 'local' });
  await view.waitFor(() => view.paths()[0] === 'b.txt', 'the local changes are shown');

  writeReply(view, root, 'feature/a.txt-3.md', 'Because');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
});
