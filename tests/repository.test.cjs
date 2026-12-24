const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { findRepositoryRoot } = require('../out/git/repository.js');

test('finds a repository when the workspace is its root', () => {
  const repository = path.resolve('sample-repository');

  assert.equal(findRepositoryRoot(repository, [repository]), repository);
});

test('finds a repository when the workspace is a subdirectory', () => {
  const repository = path.resolve('sample-repository');
  const workspace = path.join(repository, 'src', 'feature');

  assert.equal(findRepositoryRoot(workspace, [repository]), repository);
});

test('returns no repository when the workspace is outside all repositories', () => {
  const repository = path.resolve('sample-repository');
  const workspace = path.resolve('another-directory');

  assert.equal(findRepositoryRoot(workspace, [repository]), undefined);
});

test('does not match a sibling directory with a repository path prefix', () => {
  const repository = path.resolve('sample-repository');
  const workspace = path.resolve('sample-repository-copy');

  assert.equal(findRepositoryRoot(workspace, [repository]), undefined);
});

test('selects the nearest repository when repositories are nested', () => {
  const parentRepository = path.resolve('sample-repository');
  const nestedRepository = path.join(parentRepository, 'nested');
  const workspace = path.join(nestedRepository, 'src');

  assert.equal(
    findRepositoryRoot(workspace, [parentRepository, nestedRepository]),
    nestedRepository,
  );
});

test('finds a single repository nested in the workspace folder', () => {
  const workspace = path.resolve('workspace');
  const repository = path.join(workspace, 'project');

  assert.equal(findRepositoryRoot(workspace, [repository]), repository);
});

test('does not guess between multiple repositories nested in the workspace folder', () => {
  const workspace = path.resolve('workspace');
  const repositories = [
    path.join(workspace, 'project-a'),
    path.join(workspace, 'project-b'),
  ];

  assert.equal(findRepositoryRoot(workspace, repositories), undefined);
});
