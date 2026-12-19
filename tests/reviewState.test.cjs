const assert = require('node:assert/strict');
const test = require('node:test');
const { getReviewStateStorageKey } = require('../out/reviewState.js');

test('local review state is stable when file contents change', () => {
  const base = {
    mode: 'uncommitted',
    baseRevision: 'HEAD',
  };
  const first = getReviewStateStorageKey('C:\\repo', {
    ...base,
    files: [{ path: 'file.ts' }],
  });
  const second = getReviewStateStorageKey('C:\\repo', {
    ...base,
    files: [{ path: 'other.ts' }],
  });

  assert.equal(first, second);
});

test('branch and commit reviews use their comparison identity', () => {
  const branch = getReviewStateStorageKey('/repo', {
    mode: 'branch',
    baseRevision: 'base',
    targetRevision: 'target',
  });
  const commit = getReviewStateStorageKey('/repo', {
    mode: 'commit',
    baseRevision: 'parent',
    targetRevision: 'commit',
    commit: 'commit',
  });

  assert.notEqual(branch, commit);
});
