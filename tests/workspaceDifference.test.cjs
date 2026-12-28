const assert = require('node:assert/strict');
const test = require('node:test');
const {
  describeWorkspaceForAgent, findWorkspaceDifference, getWorkspaceNotice,
} = require('../out/review/workspaceDifference.js');

/** Reviews commit `c2`, and returns what the user and an agent are told. */
function review(target, workspace) {
  const comparison = { targetRevision: 'c2', files: [], ...target };
  const difference = findWorkspaceDifference(comparison, workspace && { uncommittedFiles: 0, ...workspace });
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

test('says what is checked out when that is something else', () => {
  const text = (target, workspace) => review(target, workspace).notice.text;
  assert.equal(text(feature, { commit: 'c1', branch: 'main' }), 'Your workspace is on main, not on this branch.');
  assert.equal(text(remote, { commit: 'c1', branch: 'main' }), 'Your workspace is on main, not on this branch.');
  assert.equal(text(remote, { commit: 'c1', branch: 'feature' }), 'Your workspace is on feature, which differs from origin/feature.');
  assert.equal(text(feature, { commit: 'c1' }), 'No branch is checked out. Your workspace can differ from this review.');
});

test('another branch is more important than uncommitted changes', () => {
  assert.match(review(feature, { commit: 'c1', branch: 'main', uncommittedFiles: 2 }).notice.text, /on main/);
});

test('counts the files with uncommitted changes', () => {
  const workspace = { commit: 'c2', branch: 'feature' };
  assert.deepEqual(review(feature, { ...workspace, uncommittedFiles: 1 }).notice,
    { text: '1 file with uncommitted changes is not included.', offerLocalChanges: true });
  const { notice, agent } = review(feature, { ...workspace, uncommittedFiles: 3 });
  assert.equal(notice.text, '3 files with uncommitted changes are not included.');
  assert.match(agent, /in 3 files/);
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
