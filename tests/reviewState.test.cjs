const assert = require('node:assert/strict');
const test = require('node:test');
const { getReviewKey } = require('../out/storage/reviewState.js');

test('a review keeps its key after new commits', () => {
  const local = (baseRevision) => getReviewKey('/repo', { mode: 'uncommitted', baseRevision });
  const branch = (targetRevision, baseBranch = 'main') => getReviewKey('/repo', {
    mode: 'branch', baseRevision: 'base', targetRevision, baseBranch, targetBranch: 'feature',
  });

  assert.equal(local('one'), local('two'));
  assert.equal(branch('one'), branch('two'));
  assert.equal(branch('one'), branch('one', 'origin/main'));
});

test('different reviews have different keys', () => {
  const keys = [
    getReviewKey('/repo', { mode: 'uncommitted' }),
    getReviewKey('/other', { mode: 'uncommitted' }),
    getReviewKey('/repo', { mode: 'branch', targetBranch: 'a' }),
    getReviewKey('/repo', { mode: 'branch', targetBranch: 'b' }),
    getReviewKey('/repo', { mode: 'commit', commit: 'one' }),
    getReviewKey('/repo', { mode: 'commit', commit: 'two' }),
  ];
  assert.equal(new Set(keys).size, keys.length);
});
