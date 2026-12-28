const assert = require('node:assert/strict');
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

  assert.equal(second.files()[0].unresolvedComments, 1);
  await second.open(second.files()[0]);
  assert.deepEqual(second.threads.map(({ range }) => range.start.line), [2]);
});

test('files with open comments are listed when they are no longer changed', async (t) => {
  const { root, commitAll } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);

  commitAll('Commit the change');
  await refresh(view, () => view.shown.status !== '', 'the change is committed');

  const [group] = view.shown.nodes;
  assert.equal(group.kind, 'comments');
  assert.equal(group.label, 'Unchanged files with open comments');
  assert.deepEqual(group.children.map(({ path, status }) => [path, status]), [['a.txt', 'unchanged']]);
  await view.open(group.children[0]);
  const shownThread = view.threads.find(({ range }) => range.start.line === 2);
  await view.comments.setResolved(shownThread, true);
  assert.deepEqual(view.shown.nodes, []);
});

test('comments on a deleted file are listed', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);
  commitAll('Commit the change');
  git('rm', '-q', 'a.txt');
  git('commit', '-qm', 'Delete');
  await refresh(view, () => view.shown.nodes[0]?.kind === 'comments', 'the file is gone');

  const [file] = view.files();
  assert.equal(file.status, 'deleted');
  await view.open(file);
  assert.match(view.threads.at(-1).label, /^Outdated.*gamma problem/);
});

test('staging a file keeps its comments and its tick', async (t) => {
  const { root, git } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);
  view.send({ type: 'check', id: view.files()[0].id, checked: true });
  await view.waitFor(() => view.files()[0].checked, 'the tick is shown');

  git('add', 'a.txt');
  await refresh(view, () => view.files()[0].stagingState === 'staged', 'the file is staged');
  assert.equal(view.files()[0].unresolvedComments, 1);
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
  assert.equal(view.files()[0].unresolvedComments, 1);
  await view.open(view.files()[0]);
  assert.match(view.threads.at(-1).label, /^Outdated.*gamma problem/);

  const { threads } = await view.provider.getReviewComments();
  assert.equal(threads[0].outdated, true);
  assert.equal(threads[0].code, 'gamma problem');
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
  assert.equal(second.files()[0].unresolvedComments, 1);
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
  await view.waitFor(() => view.files()[0]?.unresolvedComments === 1, 'the comment is shown');

  view.send({ type: 'chooseBase', ref: 'refs/heads/main' });
  await view.waitFor(() => view.shown.controls.base?.name === 'main', 'the chosen base is used');
  await view.waitFor(() => view.files()[0]?.unresolvedComments === 1, 'the comment is shown');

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

  const [{ id }] = (await view.provider.getReviewComments()).threads;
  await view.provider.replyToReviewComment(id, 'Done');
  assert.deepEqual(view.threads.map((thread) => thread.comments.length), [2, 2]);
  view.comments.startEdit(view.threads[0].comments[0]);
  assert.equal(view.threads[0].comments[0].contextValue, 'editing');
});

test('deletes the comments of only this review, or of the whole workspace', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  write('a.txt', lines(...original, 'one more'));
  const view = await openView(t, root);
  await view.provider.deleteComments('review');
  assert.deepEqual(view.questions.splice(0), ['No comments in this review']);

  const show = async (mode) => {
    view.send({ type: 'mode', mode });
    await view.waitFor(() => view.shown.controls.mode === mode && view.files().length === 1, `${mode} is shown`);
  };
  await view.addComment(view.files()[0], 1);
  await view.addComment(view.files()[0], 2);
  await view.comments.setResolved(view.threads[0], true);
  await show('branch');
  await view.addComment(view.files()[0], 3);
  await show('local');
  assert.equal(view.threads.length, 3);

  await view.provider.deleteComments('review');
  assert.match(view.questions.pop(), /^Delete 2 comments in this review\? 1 unresolved\./);
  assert.equal(view.threads.length, 3);

  view.answer('Delete');
  await view.provider.deleteComments('review');
  assert.equal(view.files()[0].unresolvedComments, 0);
  assert.equal(view.files()[0].resolvedComments, 0);
  assert.equal(view.threads.length, 1);
  await show('branch');
  assert.equal(view.files()[0].unresolvedComments, 1);

  await show('local');
  await view.provider.deleteComments('workspace');
  assert.match(view.questions.pop(), /^Delete 1 comment in this workspace\?/);
  assert.deepEqual(view.threads, []);
  await show('branch');
  assert.equal(view.files()[0].unresolvedComments, 0);
  assert.deepEqual(view.errors, []);
});
