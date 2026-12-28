const assert = require('node:assert/strict');
const test = require('node:test');
const { findWorkspaceDifference, getWorkspaceNotice } = require('../out/review/workspaceDifference.js');

/** Reviews commit `c2`, and returns what the user is told. */
function review(target, workspace) {
  const comparison = { targetRevision: 'c2', files: [], ...target };
  return getWorkspaceNotice(
    findWorkspaceDifference(comparison, workspace && { hasUncommittedChanges: false, ...workspace }),
  );
}

const feature = { mode: 'branch', targetBranch: 'feature' };
const remote = { mode: 'branch', targetBranch: 'refs/remotes/origin/feature' };

test('says nothing when the workspace has the reviewed code', () => {
  assert.equal(review(feature, { commit: 'c2', branch: 'feature' }), undefined);
  assert.equal(review(remote, { commit: 'c2', branch: 'feature' }), undefined);
  assert.equal(review(feature, { commit: 'c2', branch: 'other' }), undefined);
  assert.equal(review(feature, { commit: 'c2' }), undefined);
});

test('says that something else is checked out', () => {
  const notice = { text: 'Your workspace is not on this branch.', offerLocalChanges: false };
  assert.deepEqual(review(feature, { commit: 'c1', branch: 'main' }), notice);
  assert.deepEqual(review(remote, { commit: 'c1', branch: 'feature' }), notice);
  assert.deepEqual(review(feature, { commit: 'c1' }), notice);
});

test('another branch is more important than uncommitted changes', () => {
  assert.match(review(feature, { commit: 'c1', branch: 'main', hasUncommittedChanges: true }).text, /not on this branch/);
});

test('says that uncommitted changes are not in the review', () => {
  const notice = review(feature, { commit: 'c2', branch: 'feature', hasUncommittedChanges: true });
  assert.deepEqual(notice, { text: 'Uncommitted changes are not included.', offerLocalChanges: true });
});

test('a new commit on the reviewed branch is not another branch', () => {
  assert.equal(review(feature, { commit: 'c3', branch: 'feature' }), undefined);
});

test('says nothing about local changes, or when the workspace cannot be read', () => {
  assert.equal(review({ mode: 'local' }, undefined), undefined);
  assert.equal(review(feature, undefined), undefined);
});
