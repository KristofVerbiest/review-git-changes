const assert = require('node:assert/strict');
const test = require('node:test');
const { GitComparisonEngine } = require('../out/git/comparison.js');
const { createRepository } = require('./helpers/gitRepository.cjs');

/** Creates a repository with one commit on `main`. */
function createProject(t) {
  const repository = createRepository(t);
  const { root, git } = repository;
  const commit = (message) => git('commit', '--allow-empty', '-m', message);
  const engine = new GitComparisonEngine(root);
  commit('first');
  return {
    ...repository,
    commit,
    addRemote: (name = 'origin') => git('remote', 'add', name, 'https://example.invalid/x.git'),
    /** Sets a remote branch, as a fetch would do. */
    setRemoteBranch: (name, revision = 'HEAD') =>
      git('update-ref', `refs/remotes/${name}`, revision),
    setDefaultBranch: (name) =>
      git('symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${name}`),
    record: (branch, base) => git('config', `branch.${branch}.vscode-merge-base`, base),
    findBase: async (branch, chosenRef) =>
      (await engine.findBranchBase(branch, chosenRef))?.name,
    engine,
  };
}

/** Adds `origin/main` (the default) and `origin/develop`, which is one commit ahead. */
function createProjectWithRemote(t) {
  const project = createProject(t);
  project.addRemote();
  project.setRemoteBranch('origin/main');
  project.setDefaultBranch('main');
  project.git('switch', '-c', 'develop');
  project.commit('develop');
  project.setRemoteBranch('origin/develop');
  return project;
}

test('uses the main branch from which the branch split off most recently', async (t) => {
  const { git, commit, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'feature');
  commit('feature');
  git('switch', '-c', 'hotfix', 'main');
  commit('hotfix');

  assert.equal(await findBase('feature'), 'origin/develop');
  assert.equal(await findBase('hotfix'), 'origin/main');
});

test('uses the remote branch when the local one is behind', async (t) => {
  const { git, commit, setRemoteBranch, engine } = createProjectWithRemote(t);
  git('switch', '-c', 'feature');
  commit('work of someone else');
  setRemoteBranch('origin/develop');
  commit('feature');

  assert.deepEqual(await engine.findBranchBase('feature'), {
    ref: 'refs/remotes/origin/develop',
    name: 'origin/develop',
  });
});

test('still finds the base after it was merged into the branch', async (t) => {
  const { git, commit, setRemoteBranch, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'feature');
  commit('feature');
  git('switch', 'develop');
  commit('more on develop');
  setRemoteBranch('origin/develop');
  git('switch', 'feature');
  git('merge', '--no-edit', 'develop');

  assert.equal(await findBase('feature'), 'origin/develop');
});

test('finds release branches', async (t) => {
  const { git, commit, setRemoteBranch, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'release/1.0');
  commit('release');
  setRemoteBranch('origin/release/1.0');
  git('switch', '-c', 'fix');
  commit('fix');

  assert.equal(await findBase('fix'), 'origin/release/1.0');
});

test('prefers the default branch when several are equally close', async (t) => {
  const { git, commit, setRemoteBranch, setDefaultBranch, findBase } = createProjectWithRemote(t);
  setRemoteBranch('origin/trunk');
  setDefaultBranch('trunk');
  git('switch', '-c', 'feature');
  commit('feature');

  assert.equal(await findBase('feature'), 'origin/trunk');
});

test('does not use other feature branches', async (t) => {
  const { git, commit, setRemoteBranch, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'feature-1');
  commit('feature 1');
  setRemoteBranch('origin/feature-1');
  git('switch', '-c', 'feature-2');
  commit('feature 2');

  assert.equal(await findBase('feature-2'), 'origin/develop');
});

test('uses the base that VS Code recorded', async (t) => {
  const { git, commit, setRemoteBranch, record, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'feature-1');
  commit('feature 1');
  setRemoteBranch('origin/feature-1');
  git('switch', '-c', 'feature-2');
  commit('feature 2');
  record('feature-2', 'origin/feature-1');

  assert.equal(await findBase('feature-2'), 'origin/feature-1');
});

test('ignores a recorded base that says nothing about the parent', async (t) => {
  const { git, commit, setRemoteBranch, record, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'team/feature');
  commit('feature');
  setRemoteBranch('origin/team/feature');

  for (const base of ['origin/main', 'origin/team/feature', 'origin/deleted']) {
    record('team/feature', base);
    assert.equal(await findBase('team/feature'), 'origin/develop', base);
  }
});

test('uses a recorded base whose name only ends like the branch', async (t) => {
  const { git, commit, setRemoteBranch, record, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'login');
  commit('login');
  setRemoteBranch('origin/team/login');
  record('login', 'origin/team/login');

  assert.equal(await findBase('login'), 'origin/team/login');
});

test('prefers the chosen base, as long as it exists', async (t) => {
  const { git, commit, setRemoteBranch, record, findBase } = createProjectWithRemote(t);
  git('switch', '-c', 'feature');
  commit('feature');
  setRemoteBranch('origin/other');
  record('feature', 'origin/other');

  assert.equal(await findBase('feature', 'refs/heads/main'), 'main');
  assert.equal(await findBase('feature', 'refs/heads/deleted'), 'origin/other');
});

test('compares a main branch with its own remote version', async (t) => {
  const { git, commit, setRemoteBranch, setDefaultBranch, findBase } = createProjectWithRemote(t);
  commit('not pushed');
  git('switch', '-c', 'trunk');
  setRemoteBranch('origin/trunk');
  setDefaultBranch('trunk');

  assert.equal(await findBase('develop'), 'origin/develop');
  assert.equal(await findBase('trunk'), 'origin/trunk');
});

test('uses another remote when there is no origin', async (t) => {
  const { git, commit, addRemote, setRemoteBranch, findBase } = createProject(t);
  addRemote('upstream');
  setRemoteBranch('upstream/main');
  git('switch', '-c', 'feature');
  commit('feature');

  assert.equal(await findBase('feature'), 'upstream/main');
});

test('uses local main branches when no remote branches are known', async (t) => {
  const { git, commit, addRemote, findBase } = createProject(t);
  git('switch', '-c', 'develop');
  commit('develop');
  git('switch', '-c', 'feature');
  commit('feature');

  assert.equal(await findBase('feature'), 'develop');
  addRemote();
  assert.equal(await findBase('feature'), 'develop');
});

test('returns nothing when there is nothing to compare with', async (t) => {
  const { findBase } = createProject(t);

  assert.equal(await findBase('main'), undefined);
  assert.equal(await findBase('missing'), undefined);
});
