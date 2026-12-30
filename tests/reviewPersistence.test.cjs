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

  assert.equal(second.files()[0].threads.length, 1);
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

  // Deleting and undoing also work for files that are not open.
  view.send({ type: 'deleteAll' });
  await view.waitFor(() => view.threads.length === 0, 'the comments are gone');
  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.threads.length === 2, 'the comments are back');

  // They are still there for another branch, where their code is gone.
  commitAll('Commit the changes');
  git('switch', '-q', '-c', 'other', 'HEAD~1');
  write('c.txt', lines('new'));
  await refresh(view, () => view.paths()[0] === 'c.txt', 'the other branch is shown');
  assert.equal(view.shown.comments.review.text, '2 comments');
  assert.deepEqual(view.threads.map(({ label }) => label?.split('.')[0]), ['Outdated', 'Outdated']);
});

test('the panel lists a comment once when its file is staged and changed again', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  const context = createContext();
  const first = await openView(t, root, context);
  await first.addComment(first.files()[0], 2);
  git('add', '--all');
  write('a.txt', lines(...original, 'one more'));

  const view = await openView(t, root, context);
  assert.deepEqual(view.files().map(({ threads }) => threads.length), [0, 1], 'the view lists it once too');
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
  assert.equal(view.files()[0].threads.length, 1);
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
  assert.equal(view.files()[0].threads.length, 1);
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
  assert.equal(second.files()[0].threads.length, 1);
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
  await view.waitFor(() => view.files()[0]?.threads.length === 1, 'the comment is shown');

  view.send({ type: 'chooseBase', ref: 'refs/heads/main' });
  await view.waitFor(() => view.shown.controls.base?.name === 'main', 'the chosen base is used');
  await view.waitFor(() => view.files()[0]?.threads.length === 1, 'the comment is shown');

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

test('deletes all comments, also of files that are not in the review, and undoes that', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  git('branch', 'other');
  git('checkout', '-q', '-b', 'feature');
  commitAll('First');
  const view = await openView(t, root);
  const { type, ...nothing } = view.shown.comments;
  assert.deepEqual(nothing, { review: undefined, copied: undefined, switched: undefined, unreadable: [], deleted: undefined });

  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.files().length === 1, 'the branch is shown');
  await view.addComment(view.files()[0], 1);
  await view.addComment(view.files()[0], 2);
  view.send({ type: 'target', targetBranch: 'other' });
  await view.waitFor(() => view.shown.controls.targetBranch === 'other' && view.shown.comments.review, 'another branch is shown');
  assert.equal(view.shown.comments.review.text, '2 comments');

  view.send({ type: 'deleteAll' });
  await view.waitFor(() => !view.shown.comments.review, 'the comments are deleted');
  assert.deepEqual(view.commentFiles.getThreads(root), []);
  assert.deepEqual(view.shown.comments.deleted, { text: '2 comments deleted.', details: 'a.txt-2\na.txt-3' });

  view.send({ type: 'undoDelete' });
  await view.waitFor(() => view.shown.comments.review?.text === '2 comments', 'they are back');
  assert.equal(view.shown.comments.deleted, undefined);
  assert.deepEqual(view.questions, []);
  assert.deepEqual(view.errors, []);
});

test('says that comments may be out of context after a switch, until that is dismissed', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);
  commitAll('Commit the change');
  git('switch', '-q', '-c', 'other', 'HEAD~1');
  await refresh(view, () => view.shown.comments.switched, 'the switch is noticed');
  assert.match(view.shown.comments.switched.text, /another branch/);
  assert.match(view.shown.comments.switched.details, /out of context/);
  // The code of the comment is not in this branch, but it is still counted and listed.
  assert.equal(view.shown.comments.review.text, '1 comment');
  assert.match(view.threads[0].label, /^Outdated.*gamma problem/);

  view.send({ type: 'dismissSwitch' });
  await view.waitFor(() => !view.shown.comments.switched, 'the message is gone');

  git('switch', '-q', 'main');
  await refresh(view, () => view.shown.comments.switched, 'the switch back is noticed');
  view.send({ type: 'deleteAll' });
  await view.waitFor(() => !view.shown.comments.review && !view.shown.comments.switched, 'nothing is left to say');
  assert.deepEqual(view.errors, []);
});

test('also counts comments and notices a switch when the other branch cannot be compared', async (t) => {
  const { root, git, commitAll } = createChangedRepository(t);
  git('switch', '-q', '-c', 'feature');
  commitAll('First');
  git('branch', 'unrelated', git('commit-tree', '-m', 'Unrelated', 'HEAD^{tree}'));
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.files().length === 1, 'the branch is shown');
  await view.addComment(view.files()[0], 2);

  for (const targetBranch of ['main', 'feature', 'unrelated']) {
    view.send({ type: 'target', targetBranch });
    await view.waitFor(() => view.shown.controls.targetBranch === targetBranch && view.shown.comments.switched, `the switch to ${targetBranch} is noticed`);
    assert.equal(view.shown.comments.review.text, '1 comment');
    view.send({ type: 'dismissSwitch' });
    await view.waitFor(() => !view.shown.comments.switched, 'the message is gone');
  }
  // There is nothing to compare, but the comments can still be deleted.
  assert.deepEqual(view.files(), []);
  view.send({ type: 'deleteAll' });
  await view.waitFor(() => !view.shown.comments.review, 'the comment is deleted');
});

test('a comment on a file that the reviewed branch does not have is listed as outdated', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  commitAll('Commit the change');
  git('switch', '-q', '-c', 'feature');
  write('new.txt', lines('new code'));
  // A file here is a folder in the other branch.
  write('place', lines('some code'));
  commitAll('Add files');
  git('switch', '-q', '-c', 'other', 'main');
  write('place/file.txt', lines('else'));
  commitAll('Add a folder');
  git('switch', '-q', 'feature');

  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.files().length === 2, 'the branch is shown');
  await view.addComment(view.files().find(({ path: name }) => name === 'new.txt'), 0);
  await view.addComment(view.files().find(({ path: name }) => name === 'place'), 0);

  view.send({ type: 'target', targetBranch: 'other' });
  await view.waitFor(() => view.paths()[0] === 'place/file.txt', 'the other branch is shown');
  assert.equal(view.shown.comments.review.text, '2 comments');
  const outdated = () => view.threads.filter(({ label }) => label?.startsWith('Outdated'));
  assert.deepEqual(outdated().map(({ uri }) => path.basename(uri.path)).sort(), ['new.txt', 'place']);

  git('switch', '-q', 'other');
  view.send({ type: 'mode', mode: 'local' });
  await view.waitFor(() => view.shown.controls.mode === 'local' && view.shown.comments.review, 'the local changes are shown');
  assert.equal(view.shown.comments.review.text, '2 comments');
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
  const text = readFileSync(commentPath(root, 'a.txt-3.md'), 'utf8');
  assert.match(text, /^File: a\.txt:3\n\n```\n/);
  assert.match(text, /^> 3 \| gamma problem$/m);
  assert.equal(git('status', '--porcelain'), 'M a.txt');

  await view.comments.delete(thread);
  assert.equal(existsSync(commentPath(root, 'a.txt-3.md')), false);
  assert.equal(git('status', '--porcelain'), 'M a.txt');
  assert.equal(view.files()[0].threads.length, 0);
  assert.deepEqual(view.threads, []);
});

test('a reply that an agent writes in the file appears in the open diff', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');

  writeReply(view, root, 'a.txt-3.md', 'Because `gamma`.');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
  assert.deepEqual(bodies(thread), ['Why?', 'Because `gamma`.']);
  assert.equal(view.shown.comments.review.text, '1 comment');
  assert.equal(view.files()[0].threads[0].lastAuthor, 'Agent');
  assert.equal(thread.comments[1].author.name, 'Agent');

  await view.comments.addComment({ thread, text: 'Fine' });
  assert.deepEqual(bodies(thread), ['Why?', 'Because `gamma`.', 'Fine']);
  writeReply(view, root, 'a.txt-3.md', 'Thanks');
  await view.waitFor(() => thread.comments.length === 4, 'the second reply is shown');
  assert.equal(view.threads.length, 1);
  assert.deepEqual(view.errors, []);
});

test('copies a path that an agent can use in the folder that is open', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2);
  await view.comments.copyPath(view.comments.getReference(thread));
  assert.equal(view.copied(), '`.review-git-changes/comments/a.txt-3.md`');
  view.send({ type: 'copyCommentsPath' });
  await view.waitFor(() => view.copied() === '`.review-git-changes/comments/`', 'the path of the folder is copied');

  view.openFolders(path.join(root, 'src'));
  await view.comments.copyPath(view.comments.getReference(thread));
  assert.equal(view.copied(), `\`${commentPath(root, 'a.txt-3.md')}\``);
  view.openFolders(root, path.join(root, '..', 'other'));
  await view.comments.copyPath(view.comments.getReference(thread));
  assert.equal(view.copied(), `\`${commentPath(root, 'a.txt-3.md')}\``);
});

test('an agent that only gets the path of the folder can write the first comment', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  assert.equal(view.shown.comments.review, undefined, 'the view says nothing about comments yet');
  await view.provider.copyCommentsPath();
  assert.match(view.shown.comments.copied.text, /^Path copied\. .*Review my changes/);
  assert.deepEqual(view.questions, []);
  assert.equal(view.copied(), '`.review-git-changes/comments/`');
  assert.match(readFileSync(commentPath(root, 'README.md'), 'utf8'), /Write a new comment/);

  writeFileSync(commentPath(root, 'a.txt-2.md'), '# A *problem*\n\nFile: a.txt:2\n\n```\ngamma problem\n```\n\n## Agent\n\nIs this a *problem*?\n');
  view.commentFileChanged();
  await view.waitFor(() => view.threads.length === 1, 'the comment is shown');
  const [thread] = view.threads;
  assert.equal(thread.range.start.line, 2, 'the code counts more than the line number');
  assert.equal(view.shown.comments.copied, undefined, 'the agent used the path');
  await view.provider.copyCommentsPath();
  assert.match(view.shown.comments.copied.text, /Respond to these comments/);
  view.send({ type: 'dismissCopied' });
  await view.waitFor(() => !view.shown.comments.copied, 'it is dismissed');
  assert.equal(thread.label, 'A *problem*');
  assert.equal(view.files()[0].threads[0].title, 'A *problem*');
  assert.equal(view.shown.comments.review.text, '1 comment');
  assert.equal(view.files()[0].threads.length, 1);

  await view.comments.addComment({ thread, text: 'No' });
  assert.deepEqual(bodies(thread), ['Is this a *problem*?', 'No']);
  writeReply(view, root, 'a.txt-2.md', 'Fine');
  await view.waitFor(() => view.files()[0].threads[0].lastAuthor === 'Agent', 'the reply is noticed');
  assert.deepEqual(view.errors, []);
});

test('a comment of an agent on a file without text does not get in the way of the others', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  write('data.bin', Buffer.from([1, 0, 2]));
  write('same.bin', Buffer.from([1, 0, 2]));
  git('add', 'same.bin');
  git('commit', '-qm', 'Add a file');
  write('nested/file.txt', 'nested\n');
  git('init', '-q', 'nested');
  const view = await openView(t, root);
  view.send({ type: 'copyCommentsPath' });
  await view.waitFor(() => view.copied(), 'the folder exists');
  for (const name of ['data.bin', 'same.bin', 'nested', 'src', 'missing.txt', 'a.txt']) {
    writeFileSync(commentPath(root, `${name}-3.md`), `File: ${name}:3\n\n\`\`\`\ngamma problem\n\`\`\`\n\n## Agent\n\nOn ${name}\n`);
  }
  view.commentFileChanged();
  await view.waitFor(() => view.threads.length === 6, 'all comments are listed');
  assert.equal(view.shown.comments.review.text, '6 comments');
  await view.waitFor(() => view.shown.otherThreads.length === 3, 'those on other files are apart');
  assert.deepEqual(view.shown.otherThreads.map(({ path: name }) => name), ['missing.txt', 'same.bin', 'src']);
  const thread = view.threads.find(({ uri }) => uri.path.endsWith('a.txt'));
  assert.equal(thread.label, undefined);
  assert.equal(thread.range.start.line, 2);
  view.repositoryChanged();
  const again = await openView(t, root);
  await again.waitFor(() => again.threads.length === 6, 'they are listed after a restart');
  assert.deepEqual([...view.errors, ...again.errors], []);
});

test('only the user resolves a comment, and its file says so', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  writeReply(view, root, 'a.txt-3.md', 'Fixed');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
  const [{ id, resolved }] = view.files()[0].threads;
  assert.deepEqual([resolved, thread.state, thread.contextValue], [false, 0, 'unresolved']);

  view.send({ type: 'resolveThread', id, resolved: true });
  await view.waitFor(() => view.files()[0].threads[0].resolved, 'it is resolved');
  assert.equal(view.shown.comments.review.text, '1 comment, 1 resolved');
  assert.deepEqual([thread.state, thread.contextValue, thread.collapsibleState], [1, 'resolved', 0]);
  assert.match(readFileSync(commentPath(root, 'a.txt-3.md'), 'utf8'), /^File: a\.txt:3\nStatus: resolved\n/);
  const restarted = await openView(t, root);
  assert.equal(restarted.files()[0].threads[0].resolved, true);

  // The button in the diff does the same, and another reply does not reopen it.
  await view.comments.addComment({ thread, text: 'Thanks' });
  assert.equal(view.files()[0].threads[0].resolved, true);
  await view.comments.setResolved(view.comments.getReference(thread), false);
  assert.equal(view.files()[0].threads[0].resolved, false);
  assert.deepEqual([thread.state, thread.contextValue, thread.collapsibleState], [0, 'unresolved', 1]);
  assert.doesNotMatch(readFileSync(commentPath(root, 'a.txt-3.md'), 'utf8'), /Status/);
  assert.deepEqual(view.errors, []);
});

test('the row of a comment copies its path and deletes it', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 1);
  await view.addComment(view.files()[0], 2);
  assert.deepEqual(view.files()[0].threads.map(({ line }) => line), [2, 3]);
  const [{ id }] = view.files()[0].threads;
  view.send({ type: 'copyThreadPath', id });
  await view.waitFor(() => view.copied() === '`.review-git-changes/comments/a.txt-2.md`', 'the path is copied');
  view.send({ type: 'deleteThread', id });
  await view.waitFor(() => view.files()[0].threads.length === 1, 'it is deleted');
  assert.equal(view.shown.comments.deleted.text, '1 comment deleted.');
});

test('a comment opens at its lines, on its own side of the diff', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2, 'After');
  writeFileSync(commentPath(root, 'before.md'), 'File: a.txt:2\nSide: before the change\n\n```\nbeta\n```\n\n## Agent\n\nBefore\n');
  view.commentFileChanged();
  await view.waitFor(() => view.files()[0].threads.length === 2, 'both are listed');
  const open = async (title, pinned) => {
    view.commands.length = 0;
    view.send({ type: 'openThread', id: view.files()[0].threads.find((row) => row.title === title).id, pinned });
    await view.waitFor(() => view.commands.length > 0, 'the diff is opened');
    const [[command, , , , options]] = view.commands;
    assert.equal(command, 'vscode.diff');
    return options;
  };
  const after = await open('After', true);
  assert.deepEqual([after.preview, after.selection.start.line], [false, 2]);
  assert.equal(view.editors()[1].revealed, undefined);

  await open('Before', false);
  await view.waitFor(() => view.editors()[0].revealed, 'the before side is scrolled');
  assert.equal(view.editors()[0].revealed.start.line, 1);
  assert.equal(view.commands.length, 1, 'does not go to the first comment');
  assert.deepEqual(view.errors, []);
});

test('a comment on a file that is not changed opens that file, or else its own text', async (t) => {
  const { root, git, write } = createChangedRepository(t);
  write('same.txt', lines('one', 'two'));
  git('add', 'same.txt');
  git('commit', '-qm', 'Add a file', '--', 'same.txt');
  const view = await openView(t, root);
  view.send({ type: 'copyCommentsPath' });
  await view.waitFor(() => view.copied(), 'the folder exists');
  for (const name of ['same.txt', 'missing.txt']) {
    writeFileSync(commentPath(root, `${name}-2.md`), `File: ${name}:2\n\n\`\`\`\ntwo\n\`\`\`\n\n## Agent\n\nOn ${name}\n`);
  }
  view.commentFileChanged();
  await view.waitFor(() => view.shown.otherThreads.length === 2, 'both are listed');
  await view.waitFor(() => view.threads.length === 2, 'the files are read');

  view.commands.length = 0;
  view.send({ type: 'openThread', id: 'same.txt-2', pinned: false });
  await view.waitFor(() => view.commands.length > 0, 'the file is opened');
  const [[command, uri, options]] = view.commands;
  assert.deepEqual([command, path.relative(uri.fsPath, path.join(root, 'same.txt')), options.selection.start.line], ['vscode.open', '', 1]);

  view.send({ type: 'openThread', id: 'missing.txt-2', pinned: false });
  await view.waitFor(() => view.shownDocuments.length > 0, 'the text is opened');
  assert.equal(view.shownDocuments[0].fsPath, commentPath(root, 'missing.txt-2.md'));
  assert.deepEqual(view.errors, []);
});

test('a reply does not disturb the user who is editing a comment', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  view.comments.startEdit(thread.comments[0]);
  const [editing] = thread.comments;
  assert.equal(editing.contextValue, 'editing');

  writeReply(view, root, 'a.txt-3.md', 'Because');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
  assert.equal(thread.comments[0], editing);

  // VS Code puts the new text in the same object.
  editing.body = 'Why so?';
  await view.comments.saveEdit(editing);
  assert.deepEqual(bodies(thread), ['Why so?', 'Because']);
  assert.match(readFileSync(commentPath(root, 'a.txt-3.md'), 'utf8'), /Why so\?\n\n## Agent\n\nBecause/);

  view.comments.startEdit(thread.comments[0]);
  thread.comments[0].body = 'Never mind';
  view.comments.cancelEdit(thread.comments[0]);
  assert.deepEqual(bodies(thread), ['Why so?', 'Because']);
});

test('uses a reply that was not noticed yet, instead of overwriting it', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  const file = commentPath(root, 'a.txt-3.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace(hint, 'Because'));
  await view.comments.addComment({ thread, text: 'Any news?' });
  assert.deepEqual(bodies(thread), ['Why?', 'Because', 'Any news?']);
});

test('says that a file cannot be read, and does not overwrite it', async (t) => {
  const { root } = createChangedRepository(t);
  const view = await openView(t, root);
  const thread = await view.addComment(view.files()[0], 2, 'Why?');
  const file = commentPath(root, 'a.txt-3.md');
  const text = readFileSync(file, 'utf8');
  const damaged = text.replace('```', 'Status: fixed\n\n```');
  writeFileSync(file, damaged);
  await assert.rejects(view.comments.addComment({ thread, text: 'More' }), /Cannot read .*a\.txt-3\.md/);
  assert.equal(readFileSync(file, 'utf8'), damaged);

  view.commentFileChanged();
  await view.waitFor(() => view.shown.comments.unreadable.length > 0, 'the problem is shown');
  const [unreadable] = view.shown.comments.unreadable;
  assert.deepEqual(unreadable, {
    path: '.review-git-changes/comments/a.txt-3.md', name: 'a.txt-3.md', canOpen: true,
  });
  view.send({ type: 'openUnreadableComment', path: unreadable.path });
  await view.waitFor(() => view.shownDocuments.length > 0, 'the file is opened');
  assert.equal(view.shownDocuments[0].fsPath, file);
  // Deleting the others does not touch it.
  view.send({ type: 'deleteAll' });
  writeFileSync(file, text);
  view.commentFileChanged();
  await view.waitFor(() => view.shown.comments.unreadable.length === 0 && view.files()[0].threads.length === 1, 'it is readable again');
});

test('a comment stays after a commit and in a new branch, and is outdated where its code is gone', async (t) => {
  const { root, git, write, commitAll } = createChangedRepository(t);
  const view = await openView(t, root);
  await view.addComment(view.files()[0], 2);

  git('switch', '-q', '-c', 'feature');
  await refresh(view, () => view.shown.controls.activeBranch === 'feature', 'the branch is active');
  assert.equal(view.files()[0].threads.length, 1);

  commitAll('Commit the change');
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.shown.controls.mode === 'branch' && view.files().length === 1, 'the branch is shown');
  assert.equal(view.files()[0].threads.length, 1);

  write('a.txt', lines('something else'));
  commitAll('Replace the code');
  await refresh(view, () => view.files()[0]?.addedLines === 1, 'the new commit is shown');
  assert.equal(view.files()[0].threads.length, 1);
  assert.match(view.threads.at(-1).label, /^Outdated/);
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

  writeReply(view, root, 'a.txt-3.md', 'Because');
  await view.waitFor(() => thread.comments.length === 2, 'the reply is shown');
});
