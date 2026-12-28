const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRepository } = require('./helpers/gitRepository.cjs');
const { Range, createContext, openView } = require('./helpers/vscodeStub.cjs');

function createCommittedRepository(t) {
  const repository = createRepository(t);
  repository.write('a.txt', 'one\ntwo\n');
  repository.write('b.txt', 'one\n');
  repository.commitAll('Initial');
  return repository;
}

async function openFolder(view, id) {
  view.commands.length = 0;
  view.send({ type: 'openDirectory', id });
  await view.waitFor(
    () => view.commands.some(([command]) => command === 'vscode.changes'),
    'the folder diff is opened',
  );
  const [, , entries] = view.commands.find(([command]) => command === 'vscode.changes');
  return entries.map(([uri]) => path.posix.basename(uri.path));
}

const openAllChanges = (view) => openFolder(view, 'directory:all-changes');

test('shows no tree when there are no changes', async (t) => {
  const { root } = createCommittedRepository(t);
  const view = await openView(t, root);

  assert.deepEqual(view.shown.nodes, []);
  assert.equal(view.shown.status, 'No changes');
});

test('clears the empty message when changes appear', async (t) => {
  const { root, write } = createCommittedRepository(t);
  const view = await openView(t, root);

  write('a.txt', 'changed\n');
  view.repositoryChanged();
  await view.waitFor(() => view.paths().length === 1, 'the change is shown');

  assert.equal(view.shown.status, '');
});

test('clears the tree after everything is committed', async (t) => {
  const { root, write, commitAll } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const view = await openView(t, root);
  assert.deepEqual(view.paths(), ['a.txt']);

  commitAll('Commit everything');
  view.repositoryChanged();
  await view.waitFor(() => view.shown.status !== '', 'the refresh is done');

  assert.deepEqual(view.shown.nodes, []);
  assert.equal(view.shown.status, 'No changes');
});

test('a folder diff opens only the files in that folder, with its name', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('src/deep/c.txt', 'new\n');
  write('src/d.txt', 'new\n');
  write('src-other/e.txt', 'new\n');
  const view = await openView(t, root);

  assert.deepEqual(await openFolder(view, 'directory:src'), ['c.txt', 'd.txt']);
  assert.match(view.commands.find(([command]) => command === 'vscode.changes')[1], /^src: /);
});

test('says so when a folder is no longer in the review', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const view = await openView(t, root);

  view.send({ type: 'openDirectory', id: 'directory:src' });
  await view.waitFor(() => view.errors.length > 0, 'the error is shown');

  assert.match(view.errors[0], /no longer in the review/);
});

test('a folder diff opens each current file once after refreshes', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  write('b.txt', 'changed\n');
  const view = await openView(t, root);

  write('a.txt', 'changed\n');
  view.repositoryChanged();
  await view.waitFor(() => view.paths().length === 2, 'both changes are shown');
  assert.deepEqual(await openAllChanges(view), ['a.txt', 'b.txt']);

  git('checkout', '--', 'b.txt');
  view.repositoryChanged();
  await view.waitFor(() => view.paths().length === 1, 'the reverted file is gone');
  assert.deepEqual(await openAllChanges(view), ['a.txt']);
});

test('warns when a refresh fails and recovers afterwards', async (t) => {
  const { root, git, write, commitAll } = createCommittedRepository(t);
  git('checkout', '-b', 'other');
  write('b.txt', 'other\n');
  commitAll('Other');
  git('checkout', 'main');
  write('b.txt', 'main\n');
  commitAll('Main');
  write('a.txt', 'changed\n');
  const view = await openView(t, root);

  assert.throws(() => git('merge', 'other'));
  view.repositoryChanged();
  await view.waitFor(() => view.shown.status !== '', 'a warning is shown');
  assert.match(view.shown.status, /^Resolve merge conflicts first\. List may be outdated\.$/);
  assert.deepEqual(view.paths(), ['a.txt']);
  assert.deepEqual(view.errors, []);

  git('merge', '--abort');
  view.repositoryChanged();
  await view.waitFor(() => view.shown.status === '', 'the warning is gone');
  assert.deepEqual(view.paths(), ['a.txt']);
});

test('a refresh never shows an empty tree in between', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const view = await openView(t, root);

  view.posted.length = 0;
  write('b.txt', 'changed\n');
  view.repositoryChanged();
  await view.waitFor(() => view.paths().length === 2, 'the new change is shown');

  assert.equal(view.posted.filter(({ type }) => type === 'nodes').length, 1);
  assert.equal(view.isProgressShown(), false);
});

test('shows a progress bar until another review is loaded', async (t) => {
  const { root } = createCommittedRepository(t);
  const view = await openView(t, root);
  await view.waitFor(() => !view.isProgressShown(), 'the progress bar of the first review is gone');

  view.send({ type: 'mode', mode: 'commit' });
  assert.equal(view.isProgressShown(), true);
  assert.deepEqual(view.shown.nodes, []);
  assert.equal(view.shown.status, '');

  await view.waitFor(() => view.paths().length === 2, 'the commit is shown');
  await view.waitFor(() => !view.isProgressShown(), 'the progress bar is gone');
});

test('ends the progress bar when the view closes while loading', async (t) => {
  const { root } = createCommittedRepository(t);
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'commit' });
  assert.equal(view.isProgressShown(), true);

  view.provider.dispose();
  await view.waitFor(() => !view.isProgressShown(), 'the progress bar is gone');
});

test('offers a new commit for review after a refresh', async (t) => {
  const { root, write, commitAll } = createCommittedRepository(t);
  const view = await openView(t, root);

  write('a.txt', 'changed\n');
  commitAll('Second');
  view.repositoryChanged();
  await view.waitFor(() => view.shown.controls.commits.length === 2, 'the new commit is offered');

  assert.equal(view.shown.controls.commits[0].subject, 'Second');
});

test('a branch review leaves out what others already pushed', async (t) => {
  const remote = createCommittedRepository(t);
  const { root, git, write, commitAll } = createCommittedRepository(t);
  git('remote', 'add', 'origin', remote.root);
  git('fetch', '-q', 'origin');
  git('reset', '-q', '--hard', 'origin/main');
  // Someone else pushes a change, and this branch starts from it, but origin/main is behind.
  remote.write('b.txt', 'by someone else\n');
  remote.commitAll('Other work');
  git('fetch', '-q', 'origin', 'main:refs/other');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  git('switch', '-q', '-c', 'feature', 'refs/other');
  write('a.txt', 'mine\n');
  commitAll('My work');

  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.paths().join() === 'a.txt', 'origin/main is fetched');
  assert.equal(view.shown.warning, undefined);

  git('remote', 'set-url', 'origin', `${remote.root}-missing`);
  await view.provider.refresh();
  assert.match(view.shown.warning.text, /Could not fetch origin\/main/);
  assert.match(view.shown.warning.details, /does not appear to be a git repository|not exist/);
  assert.deepEqual(view.paths(), ['a.txt']);
  assert.deepEqual(view.errors, []);
});

test('lists a renamed file once, with its old and new name', async (t) => {
  const { root } = createCommittedRepository(t);
  fs.renameSync(path.join(root, 'a.txt'), path.join(root, 'c.txt'));
  const view = await openView(t, root);

  const [file, ...others] = view.files();
  assert.deepEqual(others, []);
  assert.equal(file.status, 'renamed');
  assert.deepEqual(file.rename, {
    before: { start: '', changed: 'a', end: '.txt' },
    after: { start: '', changed: 'c', end: '.txt' },
    action: 'renamed',
    oldName: 'a.txt',
    edited: false,
    onlyEditsUnstaged: false,
  });
});

test('lists a file once that was moved with git mv and then edited', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  fs.mkdirSync(path.join(root, 'lib'));
  git('mv', 'a.txt', 'lib/a.txt');
  write('lib/a.txt', 'one\ntwo\nthree\n');
  const view = await openView(t, root);

  const [file, ...others] = view.files();
  assert.deepEqual(others, []);
  assert.equal(file.path, 'lib/a.txt');
  assert.equal(file.status, 'renamed');
  assert.equal(file.stagingState, 'unstaged');
  assert.equal(file.addedLines, 1);
  assert.equal(file.rename.action, 'moved');
  assert.equal(file.rename.edited, true);
  assert.equal(file.rename.onlyEditsUnstaged, true);

  git('add', '--all');
  write('lib/a.txt', 'one\ntwo\nthree\nfour\n');
  view.repositoryChanged();
  await view.waitFor(() => view.files().length === 2, 'staged and unstaged edits are separate');
});

test('names the staging state only when a file is listed twice', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  write('a.txt', 'staged\n');
  write('b.txt', 'staged\n');
  git('add', '--all');
  write('b.txt', 'unstaged\n');
  const view = await openView(t, root);

  assert.deepEqual(
    view.files().map(({ path: file, stagingState, showStagingState }) => [file, stagingState, showStagingState]).sort(),
    [['a.txt', 'staged', false], ['b.txt', 'staged', true], ['b.txt', 'unstaged', true]],
  );
});

test('marks a renamed file as edited in a commit review too', async (t) => {
  const { root, git, write, commitAll } = createCommittedRepository(t);
  git('mv', 'a.txt', 'c.txt');
  git('mv', 'b.txt', 'd.txt');
  write('c.txt', 'one\ntwo\nthree\n');
  commitAll('Rename');
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'commit' });
  await view.waitFor(() => view.files().length === 2, 'the commit is shown');

  assert.deepEqual(view.files().map(({ path: file, rename }) => [file, rename.edited]), [
    ['c.txt', true],
    ['d.txt', false],
  ]);
});

test('shows an error in the view only, and not also in a message', async (t) => {
  const { root, git, write, commitAll } = createCommittedRepository(t);
  git('switch', '-q', '--orphan', 'other');
  write('c.txt', 'other\n');
  commitAll('Other');
  const view = await openView(t, root);

  // The branches have no commit in common.
  view.send({ type: 'mode', mode: 'branch' });
  view.send({ type: 'chooseBase', ref: 'refs/heads/main' });
  await view.waitFor(() => /no common history/.test(view.shown.status), 'the error is shown');
  assert.deepEqual(view.errors, []);

  view.send({ type: 'open', id: 'missing', pinned: false });
  await view.waitFor(() => view.errors.length > 0, 'an error without a place in the view');
  assert.match(view.errors[0], /no longer in the review/);
});

test('reviews the first commit', async (t) => {
  const { root } = createCommittedRepository(t);
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'commit' });
  await view.waitFor(() => view.files().length === 2, 'the commit is shown');
  assert.match((await view.provider.getReviewComments()).comparison, /first commit/);
  const { before, after } = await view.open(view.files()[0]);
  assert.equal(await view.read(before), '');
  assert.equal(await view.read(after), 'one\ntwo\n');
});

test('one file that cannot be read does not block the others', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  write('a.txt', 'damaged\n');
  write('b.txt', 'good\n');
  write('nested/file.txt', 'nested\n');
  git('add', 'a.txt', 'b.txt');
  git('init', '-q', 'nested');
  git('-C', 'nested', 'add', '.');
  git('-C', 'nested', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'Nested');
  const objectId = git('rev-parse', ':a.txt');
  fs.rmSync(path.join(root, '.git/objects', objectId.slice(0, 2), objectId.slice(2)), { force: true });
  // Git would read the staged file from the working tree if they were the same.
  write('a.txt', 'newer\n');

  const view = await openView(t, root);
  const byPath = Object.fromEntries(view.files().map((file) => [file.path, file]));
  assert.equal(view.shown.status, '');
  assert.match(byPath['a.txt'].warning, /cannot read/);
  assert.match(byPath.nested.warning, /Nested Git repository/);
  assert.equal(byPath.nested.canOpenFile, false);
  assert.equal(byPath['b.txt'].warning, undefined);
  assert.equal(byPath['b.txt'].addedLines, 1);
  assert.deepEqual(await openAllChanges(view), ['b.txt']);

  view.send({ type: 'check', id: 'directory:all-changes', checked: true });
  await view.waitFor(() => view.files().every(({ checked }) => checked), 'all files are ticked');
  assert.deepEqual(view.errors, []);
});

test('shows which commit of a submodule changed', async (t) => {
  const { root, git } = createCommittedRepository(t);
  const commitInSubmodule = () => {
    git('-C', 'sub', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Change');
    return git('-C', 'sub', 'rev-parse', 'HEAD');
  };
  git('init', '-q', 'sub');
  const first = commitInSubmodule();
  git('-c', 'advice.addEmbeddedRepo=false', 'add', 'sub');
  git('commit', '-qm', 'Add submodule');
  const second = commitInSubmodule();

  const view = await openView(t, root);
  const { before, after } = await view.open(view.files()[0]);
  assert.equal(await view.read(before), `Subproject commit ${first}\n`);
  assert.equal(await view.read(after), `Subproject commit ${second}\n`);
  assert.equal(view.files()[0].canOpenFile, false);

  view.send({ type: 'check', id: view.files()[0].id, checked: true });
  await view.waitFor(() => view.files()[0].checked, 'the submodule is ticked');
  git('add', 'sub');
  view.repositoryChanged();
  await view.waitFor(() => view.files()[0].stagingState === 'staged', 'the submodule is staged');
  assert.equal(view.files()[0].checked, true);
});

test('says why a file with another encoding cannot be opened', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', Buffer.from([0x61, 0xe9, 0x0a]));
  const view = await openView(t, root);
  view.send({ type: 'open', id: view.files()[0].id, pinned: false });
  await view.waitFor(() => view.errors.length > 0, 'the reason is shown');
  assert.match(view.errors[0], /not UTF-8/);
});

test('reviews a repository without commits', async (t) => {
  const { root, write } = createRepository(t);
  write('a.txt', 'new\n');
  const view = await openView(t, root);

  assert.deepEqual(view.paths(), ['a.txt']);
  assert.deepEqual(view.errors, []);
});

test('ticks and comments stay visible when another file is committed', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  write('b.txt', 'changed\n');
  const view = await openView(t, root);
  const [file] = view.files();

  view.send({ type: 'check', id: file.id, checked: true });
  view.send({ type: 'open', id: file.id });
  await view.waitFor(() => view.commands.some(([command]) => command === 'vscode.diff'), 'the diff is opened');
  const [, , uri] = view.commands.find(([command]) => command === 'vscode.diff');
  await view.comments.addComment({
    text: 'Please fix',
    thread: { uri, range: new Range(0, 0, 0, 0), comments: [] },
  });

  git('commit', '-m', 'Only b', '--', 'b.txt');
  view.repositoryChanged();
  await view.waitFor(() => view.paths().length === 1, 'the committed file is gone');

  const [remaining] = view.files();
  assert.equal(remaining.checked, true);
  assert.equal(remaining.unresolvedComments, 1);
  assert.equal((await view.provider.getReviewComments()).threads.length, 1);
});

test('restores ticks when the view is opened again', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const context = createContext();
  const first = await openView(t, root, context);
  first.send({ type: 'check', id: first.files()[0].id, checked: true });
  await first.waitFor(() => first.files()[0].checked, 'the tick is shown');

  const second = await openView(t, root, context);
  assert.equal(second.files()[0].checked, true);
});

test('follows a checkout, also after a restart, and keeps the comments and diffs of each branch', async (t) => {
  const { root, git, write, commitAll } = createCommittedRepository(t);
  for (const name of ['first', 'second']) {
    git('switch', '-q', '-c', name, 'main');
    write(`${name}.txt`, `${name}\n`);
    commitAll(name);
  }
  git('switch', '-q', 'first');
  const context = createContext();
  const view = await openView(t, root, context);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.paths()[0] === 'first.txt', 'the active branch is shown');
  await view.addComment(view.files()[0], 1);
  const { after } = await view.open(view.files()[0]);

  git('switch', '-q', 'second');
  view.repositoryChanged();
  await view.waitFor(() => view.paths()[0] === 'second.txt', 'the new active branch is shown');
  assert.equal(view.shown.controls.targetBranch, 'second');
  assert.equal(view.shown.controls.activeBranch, 'second');
  assert.equal(await view.read(after), 'first\n');

  git('switch', '-q', 'first');
  const restarted = await openView(t, root, context);
  await restarted.waitFor(() => restarted.paths()[0] === 'first.txt', 'the active branch is shown');
  assert.equal(restarted.files()[0].unresolvedComments, 1);
  assert.deepEqual([...view.errors, ...restarted.errors], []);
});

test('agent tools can read comments before the view is opened', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const view = await openView(t, root);
  const { ChangeReviewViewProvider } = require('../out/vscode/reviewProvider.js');
  const provider = new ChangeReviewViewProvider(createContext(), view.comments, view.storage, view.documents);
  t.after(() => provider.dispose());

  const [first, second] = await Promise.all([
    provider.getReviewComments(),
    provider.getReviewComments(),
  ]);
  assert.equal(first.comparison, 'Local changes');
  assert.deepEqual(second.threads, []);
});

test('shows files in groups, and a folder of a group only stands for its own files', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('.review-git-changes/Custom view.jsonc', JSON.stringify({
    groups: [
      { name: 'Specs', include: ['specs/**'] },
      { name: 'Generated', include: ['**/*.g.ts'], collapsed: true },
      { name: 'Source', include: ['src/**'] },
    ],
  }));
  write('src/a.ts', 'new\n');
  write('src/a.g.ts', 'new\n');
  const view = await openView(t, root);
  view.send({ type: 'useViewConfig', name: 'Custom view' });
  await view.waitFor(() => view.shown.nodes[0].kind === 'group', 'the groups are shown');

  const groups = view.shown.nodes;
  assert.deepEqual(groups.map(({ kind, label, fileCount, collapsed }) => [kind, label, fileCount, collapsed]), [
    ['group', 'Specs', 0, false],
    ['group', 'Generated', 1, true],
    ['group', 'Source', 1, false],
    ['group', 'Other', 1, false],
  ]);
  const [folder] = groups[2].children;
  assert.equal(folder.path, 'src');
  assert.deepEqual(await openFolder(view, folder.id), ['a.ts']);
  assert.deepEqual(await openFolder(view, groups[1].id), ['a.g.ts']);
  assert.match(view.commands.find(([command]) => command === 'vscode.changes')[1], /^Generated: /);

  view.send({ type: 'check', id: folder.id, checked: true });
  await view.waitFor(() => view.files().some(({ checked }) => checked), 'the folder is ticked');
  assert.deepEqual(view.files().filter(({ checked }) => checked).map((file) => file.path), ['src/a.ts']);
});

const rows = (view) => view.shown.nodes.map(({ kind, label }) => `${kind} ${label}`).join();
const textGroup = '{ "groups": [{ "name": "Text", "include": ["*.txt"] }] }';

test('creates a view config with the proposed name, uses it and opens it', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  const context = createContext();
  const view = await openView(t, root, context);
  const file = path.join(root, '.review-git-changes', 'Custom view.jsonc');
  assert.equal(rows(view), 'directory All changes');

  view.send({ type: 'createViewConfig' });
  await view.waitFor(() => view.commands.some(([command]) => command === 'vscode.open'), 'the file is opened');
  assert.equal(view.commands.find(([command]) => command === 'vscode.open')[1].fsPath, file);
  assert.equal(view.inputs[0].value, 'Custom view');
  assert.equal(rows(view), 'group Specs,group Domain model,group Generated code,group Other');

  // Still used after a restart, and the next proposal has another name.
  const restarted = await openView(t, root, context);
  assert.equal(rows(restarted), 'group Specs,group Domain model,group Generated code,group Other');
  restarted.enter(null);
  restarted.send({ type: 'createViewConfig' });
  await restarted.waitFor(() => restarted.inputs.length > 0, 'the name is asked');
  assert.equal(restarted.inputs[0].value, 'Custom view 2');
  assert.match(restarted.inputs[0].validateInput('custom VIEW'), /already exists/);
});

test('lists the view configs, and switches between them', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  write('.review-git-changes/Text.jsonc', textGroup);
  const view = await openView(t, root);
  const getList = () => [view.shown.viewConfigs.names, view.shown.viewConfigs.active];
  assert.deepEqual(getList(), [['Text'], undefined]);

  view.send({ type: 'useViewConfig', name: 'Text' });
  await view.waitFor(() => rows(view) === 'group Text,group Other', 'the groups are shown');
  assert.deepEqual(getList(), [['Text'], 'Text']);

  write('.review-git-changes/Another.jsonc', textGroup);
  view.viewConfigChanged();
  await view.waitFor(() => view.shown.viewConfigs.names.length === 2, 'the new file is listed');
  assert.deepEqual(getList(), [['Another', 'Text'], 'Text']);

  view.send({ type: 'useViewConfig' });
  await view.waitFor(() => rows(view) === 'directory All changes', 'the folders are shown again');
  assert.equal(view.shown.viewConfigs.active, undefined);
});

test('follows the file of the active view config, and shows folders when it is invalid or gone', async (t) => {
  const { root, write } = createCommittedRepository(t);
  write('a.txt', 'changed\n');
  write('.review-git-changes/Text.jsonc', '{ "groups": [');
  const view = await openView(t, root);
  view.send({ type: 'useViewConfig', name: 'Text' });
  await view.waitFor(() => view.shown.invalidViewConfig === 'Text', 'the file is reported');
  assert.equal(rows(view), 'directory All changes');
  view.send({ type: 'openViewConfig', name: 'Text' });
  await view.waitFor(() => view.commands.some(([command]) => command === 'vscode.open'), 'the file is opened');

  write('.review-git-changes/Text.jsonc', textGroup);
  view.viewConfigChanged();
  await view.waitFor(() => rows(view) === 'group Text,group Other', 'the groups are shown');
  assert.equal(view.shown.invalidViewConfig, undefined);

  fs.rmSync(path.join(root, '.review-git-changes'), { recursive: true });
  view.repositoryChanged();
  await view.waitFor(() => rows(view) === 'directory All changes', 'the folders are shown again');
  assert.equal(view.shown.invalidViewConfig, undefined);
  assert.deepEqual(view.shown.viewConfigs, { type: 'viewConfigs', names: [], active: undefined });
});

/** Creates a clone, after which someone else publishes `feature` with a changed and a new file. */
async function openClone(t) {
  const remote = createCommittedRepository(t);
  const local = createRepository(t);
  local.git('remote', 'add', 'origin', remote.root);
  local.git('fetch', 'origin');
  local.git('reset', '--hard', 'origin/main');
  remote.git('switch', '-c', 'feature');
  remote.write('a.txt', 'one\nby someone else\n');
  remote.write('new.txt', 'new\n');
  remote.commitAll('Feature');
  const view = await openView(t, local.root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.shown.controls.mode === 'branch' && view.shown.controls.base, 'the branch is shown');
  return { local, remote, view };
}

const listedNames = (view) => view.shown.branchList?.branches.map(({ name }) => name) ?? [];

async function pickRemoteBranch(view, name) {
  view.send({ type: 'listBranches', purpose: 'review', signIn: false });
  await view.waitFor(() => listedNames(view).includes(name), `${name} is listed`);
  view.send({ type: 'target', targetBranch: `refs/remotes/${name}` });
}

test('reviews a branch that someone else published, without checking it out', async (t) => {
  const { local, remote, view } = await openClone(t);
  await pickRemoteBranch(view, 'origin/feature');
  await view.waitFor(() => view.paths().length === 2, 'the review is shown');
  assert.deepEqual(view.paths(), ['a.txt', 'new.txt']);
  assert.equal(view.shown.controls.targetBranchName, 'origin/feature');
  assert.equal(view.shown.controls.base.name, 'origin/main');
  assert.equal(local.git('branch', '--show-current'), 'main');
  assert.equal(local.git('status', '--porcelain'), '');

  await view.addComment(view.files()[0], 1);
  const { after } = await view.open(view.files()[0]);
  assert.equal(await view.read(after), 'one\nby someone else\n');

  // The author replaces the commit, as after a rebase.
  remote.write('late.txt', 'late\n');
  remote.git('add', '--all');
  remote.git('commit', '--amend', '-m', 'Feature again');
  await view.provider.refresh();
  await view.waitFor(() => view.paths().includes('late.txt'), 'the new commit is shown');
  assert.equal(view.files().find(({ path: name }) => name === 'a.txt').unresolvedComments, 1);
  assert.deepEqual(view.errors, []);
});

test('opens a file as it is in the remote branch', async (t) => {
  const { view } = await openClone(t);
  await pickRemoteBranch(view, 'origin/feature');
  await view.waitFor(() => view.paths().length === 2, 'the review is shown');

  const find = () => view.commands.find(([command]) => command === 'vscode.open');
  view.send({ type: 'openFile', id: view.files().find(({ path: name }) => name === 'new.txt').id });
  await view.waitFor(find, 'the file is opened');
  assert.equal(await view.read(find()[1]), 'new\n');
});

test('lists known remote branches when fetching fails, and can try again', async (t) => {
  const { local, remote, view } = await openClone(t);
  local.git('remote', 'set-url', 'origin', `${remote.root}-missing`);
  view.send({ type: 'listBranches', purpose: 'review', signIn: false });
  await view.waitFor(() => view.shown.branchList?.error, 'the failure is shown');
  assert.deepEqual(listedNames(view), ['main', 'origin/main']);
  assert.equal(view.shown.branchList.fetching, false);
  assert.deepEqual(view.errors, []);

  local.git('remote', 'set-url', 'origin', remote.root);
  view.send({ type: 'listBranches', purpose: 'review', signIn: true });
  await view.waitFor(() => listedNames(view).includes('origin/feature'), 'the branch is listed');
  assert.equal(view.shown.branchList.error, undefined);
  assert.equal(view.shown.controls.targetBranch, 'main');
});

test('compares with a branch that was just published', async (t) => {
  const { view } = await openClone(t);
  view.send({ type: 'listBranches', purpose: 'base', signIn: false });
  await view.waitFor(() => listedNames(view).includes('origin/feature'), 'the branch is listed');
  // Not the reviewed branch itself.
  assert.deepEqual(listedNames(view).sort(), ['origin/feature', 'origin/main']);

  view.send({ type: 'chooseBase', ref: 'refs/remotes/origin/feature' });
  await view.waitFor(() => view.shown.controls.base?.name === 'origin/feature', 'the base is used');
  assert.deepEqual(view.errors, []);
});

test('says that another branch is checked out, also to agents, and opens the reviewed files', async (t) => {
  const { root, git, write, commitAll } = createCommittedRepository(t);
  git('switch', '-c', 'feature');
  write('a.txt', 'feature\n');
  commitAll('Feature');
  const view = await openView(t, root);
  const open = async () => {
    view.commands.length = 0;
    view.send({ type: 'openFile', id: view.files()[0].id });
    const find = () => view.commands.find(([command]) => command === 'vscode.open');
    await view.waitFor(find, 'the file is opened');
    return find()[1];
  };

  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.paths().length === 1, 'the branch is shown');
  assert.equal(view.shown.workspaceNotice, undefined);
  assert.equal((await view.provider.getReviewComments()).workspace, undefined);
  assert.equal((await open()).scheme, 'file');

  // Follows a checkout, so choose the branch again.
  git('switch', 'main');
  view.repositoryChanged();
  await view.waitFor(() => view.shown.controls.targetBranch === 'main', 'the checkout is followed');
  view.send({ type: 'target', targetBranch: 'feature' });
  await view.waitFor(() => view.shown.workspaceNotice, 'the message is shown');
  assert.deepEqual(view.shown.workspaceNotice, {
    text: 'Your workspace is on main, not on this branch.', offerLocalChanges: false,
  });
  assert.match((await view.provider.getReviewComments()).workspace, /on main, not on the reviewed branch/);
  assert.equal(await view.read(await open()), 'feature\n');

  git('switch', 'feature');
  view.repositoryChanged();
  await view.waitFor(() => !view.shown.workspaceNotice, 'the message is gone');
});

test('says that uncommitted changes are not in a branch review', async (t) => {
  const { root, git, write } = createCommittedRepository(t);
  git('switch', '-c', 'feature');
  const view = await openView(t, root);
  view.send({ type: 'mode', mode: 'branch' });
  await view.waitFor(() => view.shown.status === 'No changes vs main', 'the branch is shown');
  assert.equal(view.shown.workspaceNotice, undefined);

  write('new.txt', 'new\n');
  view.repositoryChanged();
  await view.waitFor(() => view.shown.workspaceNotice, 'the message is shown');
  assert.deepEqual(view.shown.workspaceNotice, {
    text: '1 file with uncommitted changes is not included.', offerLocalChanges: true,
  });

  view.send({ type: 'mode', mode: 'local' });
  await view.waitFor(() => view.paths().includes('new.txt'), 'the local changes are shown');
  assert.equal(view.shown.workspaceNotice, undefined);
});
