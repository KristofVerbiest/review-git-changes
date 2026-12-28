const assert = require('node:assert/strict');
const test = require('node:test');
const {
  describeWorkspaceForAgent, findWorkspaceDifference, getWorkspaceNotice,
} = require('../out/review/workspaceDifference.js');

/** Reviews commit `c2`, and returns what the user and an agent are told. */
function review(target, workspace) {
  const comparison = { targetRevision: 'c2', files: [], ...target };
  const difference = findWorkspaceDifference(comparison, workspace && { hasUncommittedChanges: false, ...workspace });
  return {
    notice: getWorkspaceNotice(target, difference),
    agent: describeWorkspaceForAgent(target, difference),
  };
}

const feature = { mode: 'branch', targetBranch: 'feature' };
const remote = { mode: 'branch', targetBranch: 'refs/remotes/origin/feature' };
const nothing = { notice: undefined, agent: undefined };

test('says nothing when the workspace has the reviewed code', () => {
  assert.deepEqual(review(feature, { commit: 'c2', branch: 'feature' }), nothing);
  assert.deepEqual(review(remote, { commit: 'c2', branch: 'feature' }), nothing);
  assert.deepEqual(review(feature, { commit: 'c2', branch: 'other' }), nothing);
  assert.deepEqual(review(feature, { commit: 'c2' }), nothing);
});

test('says that something else is checked out, and tells agents what', () => {
  const notice = { text: 'Your workspace is not on this branch.', offerLocalChanges: false };
  const onMain = review(feature, { commit: 'c1', branch: 'main' });
  assert.deepEqual(onMain.notice, notice);
  assert.match(onMain.agent, /on main, not on the reviewed branch/);
  assert.deepEqual(review(remote, { commit: 'c1', branch: 'feature' }).notice, notice);
  const withoutBranch = review(feature, { commit: 'c1' });
  assert.deepEqual(withoutBranch.notice, notice);
  assert.match(withoutBranch.agent, /No branch is checked out/);
});

test('another branch is more important than uncommitted changes', () => {
  assert.match(review(feature, { commit: 'c1', branch: 'main', hasUncommittedChanges: true }).notice.text, /not on this branch/);
});

test('says that uncommitted changes are not in the review', () => {
  const { notice, agent } = review(feature, { commit: 'c2', branch: 'feature', hasUncommittedChanges: true });
  assert.deepEqual(notice, { text: 'Uncommitted changes are not included.', offerLocalChanges: true });
  assert.match(agent, /uncommitted changes that are not in the review/);
});

test('a new commit on the reviewed branch is not another branch', () => {
  assert.deepEqual(review(feature, { commit: 'c3', branch: 'feature' }), nothing);
});

test('only agents are told about the workspace in a review of a commit', () => {
  const { notice, agent } = review({ mode: 'commit' }, { commit: 'c3', branch: 'main' });
  assert.equal(notice, undefined);
  assert.match(agent, /on main, at another commit than the reviewed one/);
});

test('says nothing about local changes, or when the workspace cannot be read', () => {
  assert.deepEqual(review({ mode: 'local' }, undefined), nothing);
  assert.deepEqual(review(feature, undefined), nothing);
});
