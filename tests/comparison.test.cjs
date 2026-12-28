const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtemp, mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ComparisonError, GitComparisonEngine } = require('../out/git/comparison.js');

const main = { ref: 'refs/heads/main', name: 'main' };

async function createRepository(t) {
  const repositoryPath = await mkdtemp(path.join(os.tmpdir(), 'review-git-changes-'));
  t.after(() => rm(repositoryPath, { recursive: true, force: true }));

  git(repositoryPath, ['init', '--initial-branch=main']);
  git(repositoryPath, ['config', 'user.name', 'Review Git Changes Tests']);
  git(repositoryPath, ['config', 'user.email', 'tests@example.invalid']);
  git(repositoryPath, ['config', 'core.autocrlf', 'false']);
  return repositoryPath;
}

function git(repositoryPath, args) {
  return execFileSync('git', args, {
    cwd: repositoryPath,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function commitFiles(repositoryPath, message) {
  git(repositoryPath, ['add', '--all']);
  git(repositoryPath, ['commit', '-m', message]);
  return git(repositoryPath, ['rev-parse', 'HEAD']);
}

async function writeRepositoryFile(repositoryPath, filePath, contents) {
  const absolutePath = path.join(repositoryPath, filePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, contents);
}

function findChange(comparison, filePath, stagingState) {
  return comparison.files.find(
    (file) => file.path === filePath && (stagingState === undefined || file.stagingState === stagingState),
  );
}

/** Reads both sides of all changes, and adds them to the changes. */
async function withContents(engine, comparison) {
  const contents = await engine.readContents(comparison.files);
  return { ...comparison, files: comparison.files.map((file) => ({ ...file, ...contents.get(file) })) };
}

async function getLocalChanges(repositoryPath) {
  const engine = new GitComparisonEngine(repositoryPath);
  return withContents(engine, await engine.getLocalChanges());
}

test('compares a branch from its merge base and reads both revisions', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'shared.txt', 'base\n');
  await writeRepositoryFile(repositoryPath, 'delete-me.txt', 'delete\n');
  await writeRepositoryFile(repositoryPath, 'rename-old.txt', 'rename content\n');
  const mergeBase = await commitFiles(repositoryPath, 'base');

  git(repositoryPath, ['switch', '-c', 'feature']);
  await writeRepositoryFile(repositoryPath, 'shared.txt', 'feature\n');
  await writeRepositoryFile(repositoryPath, 'added.txt', 'added\n');
  await rm(path.join(repositoryPath, 'delete-me.txt'));
  await rename(
    path.join(repositoryPath, 'rename-old.txt'),
    path.join(repositoryPath, 'rename-new.txt'),
  );
  const featureRevision = await commitFiles(repositoryPath, 'feature changes');

  git(repositoryPath, ['switch', 'main']);
  await writeRepositoryFile(repositoryPath, 'base-only.txt', 'base branch change\n');
  await commitFiles(repositoryPath, 'base branch changes');

  const engine = new GitComparisonEngine(repositoryPath);
  const comparison = await withContents(engine, await engine.compareBranches('feature', main));

  assert.equal(comparison.mode, 'branch');
  assert.equal(comparison.baseRevision, mergeBase);
  assert.equal(comparison.targetRevision, featureRevision);
  assert.equal(findChange(comparison, 'shared.txt').beforeContent.toString(), 'base\n');
  assert.equal(findChange(comparison, 'shared.txt').afterContent.toString(), 'feature\n');
  assert.equal(findChange(comparison, 'added.txt').beforeContent, undefined);
  assert.equal(findChange(comparison, 'added.txt').afterContent.toString(), 'added\n');
  assert.equal(findChange(comparison, 'delete-me.txt').afterContent, undefined);
  assert.equal(findChange(comparison, 'rename-new.txt').previousPath, 'rename-old.txt');
  assert.equal(findChange(comparison, 'base-only.txt'), undefined);
});

test('reports branches with no merge base', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'main.txt', 'main\n');
  await commitFiles(repositoryPath, 'main root');

  git(repositoryPath, ['switch', '--orphan', 'unrelated']);
  await rm(path.join(repositoryPath, 'main.txt'), { force: true });
  await writeRepositoryFile(repositoryPath, 'unrelated.txt', 'unrelated\n');
  await commitFiles(repositoryPath, 'unrelated root');

  await assert.rejects(
    () => new GitComparisonEngine(repositoryPath).compareBranches('unrelated', main),
    (error) => error instanceof ComparisonError && error.code === 'no-merge-base',
  );
});

test('compares a commit to its parent even when it is not checked out', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'parent\n');
  const parent = await commitFiles(repositoryPath, 'parent');

  git(repositoryPath, ['switch', '-c', 'feature']);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'commit content\n');
  const selectedCommit = await commitFiles(repositoryPath, 'selected commit');
  git(repositoryPath, ['switch', 'main']);

  const engine = new GitComparisonEngine(repositoryPath);
  const comparison = await withContents(engine, await engine.compareCommit(selectedCommit));

  assert.equal(comparison.mode, 'commit');
  assert.equal(comparison.baseRevision, parent);
  assert.equal(comparison.targetRevision, selectedCommit);
  assert.equal(findChange(comparison, 'file.txt').beforeContent.toString(), 'parent\n');
  assert.equal(findChange(comparison, 'file.txt').afterContent.toString(), 'commit content\n');
});

test('compares the first commit with an empty tree', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'root.txt', 'one\ntwo\n');
  const rootCommit = await commitFiles(repositoryPath, 'root');

  const comparison = await new GitComparisonEngine(repositoryPath).compareCommit(rootCommit);
  assert.equal(comparison.baseRevision, undefined);
  const [file] = comparison.files;
  assert.equal(file.status, 'added');
  assert.deepEqual(file.lineChanges, { added: 2, removed: 0 });
});

test('returns staged, unstaged, and untracked content without altering the index', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'tracked.txt', 'committed\n');
  const base = await commitFiles(repositoryPath, 'base');
  await writeRepositoryFile(repositoryPath, 'tracked.txt', 'staged\n');
  git(repositoryPath, ['add', '--', 'tracked.txt']);
  await writeRepositoryFile(repositoryPath, 'tracked.txt', 'working tree\n');
  await writeRepositoryFile(repositoryPath, 'new file.txt', 'untracked\n');

  const indexBefore = await readFile(path.join(repositoryPath, '.git', 'index'));
  const comparison = await getLocalChanges(repositoryPath);
  const indexAfter = await readFile(path.join(repositoryPath, '.git', 'index'));

  assert.equal(comparison.mode, 'local');
  assert.equal(comparison.baseRevision, base);
  assert.equal(findChange(comparison, 'tracked.txt', 'staged').beforeContent.toString(), 'committed\n');
  assert.equal(findChange(comparison, 'tracked.txt', 'staged').afterContent.toString(), 'staged\n');
  assert.equal(findChange(comparison, 'tracked.txt', 'unstaged').beforeContent.toString(), 'staged\n');
  assert.equal(findChange(comparison, 'tracked.txt', 'unstaged').afterContent.toString(), 'working tree\n');
  assert.equal(findChange(comparison, 'new file.txt', 'untracked').beforeContent, undefined);
  assert.equal(findChange(comparison, 'new file.txt', 'untracked').afterContent.toString(), 'untracked\n');
  assert.equal(
    createHash('sha256').update(indexAfter).digest('hex'),
    createHash('sha256').update(indexBefore).digest('hex'),
  );
});

test('returns staged additions and deletions accurately', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'remove.txt', 'remove\n');
  await commitFiles(repositoryPath, 'base');

  await rm(path.join(repositoryPath, 'remove.txt'));
  await writeRepositoryFile(repositoryPath, 'add.txt', 'add\n');
  git(repositoryPath, ['add', '--all']);

  const comparison = await getLocalChanges(repositoryPath);

  assert.equal(findChange(comparison, 'add.txt', 'staged').status, 'added');
  assert.equal(findChange(comparison, 'add.txt', 'staged').beforeContent, undefined);
  assert.equal(findChange(comparison, 'add.txt', 'staged').afterContent.toString(), 'add\n');
  assert.equal(findChange(comparison, 'remove.txt', 'staged').status, 'deleted');
  assert.equal(findChange(comparison, 'remove.txt', 'staged').beforeContent.toString(), 'remove\n');
  assert.equal(findChange(comparison, 'remove.txt', 'staged').afterContent, undefined);
});

test('supports staged changes in a repository with no commits', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'first.txt', 'first commit content\n');
  git(repositoryPath, ['add', '--', 'first.txt']);

  const comparison = await getLocalChanges(repositoryPath);

  assert.equal(comparison.baseRevision, undefined);
  assert.equal(findChange(comparison, 'first.txt', 'staged').status, 'added');
  assert.equal(findChange(comparison, 'first.txt', 'staged').afterContent.toString(), 'first commit content\n');
});

test('reports invalid branch, commit, and repository inputs', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'base\n');
  await commitFiles(repositoryPath, 'base');
  const engine = new GitComparisonEngine(repositoryPath);

  await assert.rejects(
    () => engine.compareBranches('missing', main),
    (error) => error instanceof ComparisonError && error.code === 'invalid-branch',
  );
  await assert.rejects(
    () => engine.compareCommit('not-a-commit'),
    (error) => error instanceof ComparisonError && error.code === 'invalid-commit',
  );

  const nonRepository = await mkdtemp(path.join(os.tmpdir(), 'not-a-git-repository-'));
  t.after(() => rm(nonRepository, { recursive: true, force: true }));
  await assert.rejects(
    () => new GitComparisonEngine(nonRepository).compareCommit('HEAD'),
    (error) => error instanceof ComparisonError && error.code === 'git-command',
  );
});

test('lists local branches and recent commits for review selection', async (t) => {
  const repositoryPath = await createRepository(t);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'base\n');
  const firstCommit = await commitFiles(repositoryPath, 'initial commit');
  git(repositoryPath, ['switch', '-c', 'feature/selector-test']);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'feature\n');
  const secondCommit = await commitFiles(repositoryPath, 'second commit');
  git(repositoryPath, ['switch', 'main']);
  await writeRepositoryFile(repositoryPath, 'file.txt', 'main-only\n');
  const mainOnlyCommit = await commitFiles(repositoryPath, 'main-only commit');

  const engine = new GitComparisonEngine(repositoryPath);
  const branches = await engine.listLocalBranches();
  const { commits, hasMore } = await engine.listCommitsOnBranch('feature/selector-test', 2);
  assert.equal(hasMore, false);

  assert.deepEqual(branches, ['feature/selector-test', 'main']);
  assert.deepEqual(
    commits.map((commit) => commit.revision),
    [secondCommit, firstCommit],
  );
  assert.equal(commits[0].subject, 'second commit');
  assert.equal(commits.some((commit) => commit.revision === mainOnlyCommit), false);

  const limited = await engine.listCommitsOnBranch('feature/selector-test', 1);
  assert.deepEqual(limited.commits.map(({ revision }) => revision), [secondCommit]);
  assert.equal(limited.hasMore, true);
  assert.deepEqual(
    await engine.findCommitOnBranch(firstCommit, 'feature/selector-test'),
    { revision: firstCommit, subject: 'initial commit' },
  );
  assert.equal(await engine.findCommitOnBranch(mainOnlyCommit, 'feature/selector-test'), undefined);
  assert.equal(await engine.findCommitOnBranch('0'.repeat(40), 'feature/selector-test'), undefined);
});

test('reads what is checked out, and counts each uncommitted file once', async (t) => {
  const repositoryPath = await createRepository(t);
  const engine = new GitComparisonEngine(repositoryPath);
  assert.deepEqual(await engine.readWorkspaceState(), { commit: undefined, branch: 'main', uncommittedFiles: 0 });

  await writeRepositoryFile(repositoryPath, '.gitignore', 'ignored.txt\n');
  await writeRepositoryFile(repositoryPath, 'partial.txt', 'one\n');
  await writeRepositoryFile(repositoryPath, 'old.txt', 'a file that is renamed\n');
  const commit = await commitFiles(repositoryPath, 'Initial');
  assert.deepEqual(await engine.readWorkspaceState(), { commit, branch: 'main', uncommittedFiles: 0 });

  await writeRepositoryFile(repositoryPath, 'partial.txt', 'staged\n');
  git(repositoryPath, ['add', '--all']);
  await writeRepositoryFile(repositoryPath, 'partial.txt', 'unstaged\n');
  git(repositoryPath, ['mv', 'old.txt', '1 new.txt']);
  await writeRepositoryFile(repositoryPath, 'folder/untracked 1.txt', 'new\n');
  await writeRepositoryFile(repositoryPath, 'folder/untracked 2.txt', 'new\n');
  await writeRepositoryFile(repositoryPath, 'ignored.txt', 'ignored\n');
  assert.equal((await engine.readWorkspaceState()).uncommittedFiles, 4);

  git(repositoryPath, ['checkout', '--detach']);
  const detached = await engine.readWorkspaceState();
  assert.equal(detached.branch, undefined);
  assert.equal(detached.commit, commit);
});
