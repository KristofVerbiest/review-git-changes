const assert = require('node:assert/strict');
const test = require('node:test');
const { getReviewKey } = require('../out/storage/reviewIdentity.js');

test('a review keeps its key after new commits', () => {
  const local = (baseRevision) => getReviewKey('/repo', { mode: 'local', baseRevision });
  const branch = (targetRevision, baseBranch = 'main') => getReviewKey('/repo', {
    mode: 'branch', baseRevision: 'base', targetRevision, baseBranch, targetBranch: 'feature',
  });

  assert.equal(local('one'), local('two'));
  assert.equal(branch('one'), branch('two'));
  assert.equal(branch('one'), branch('one', 'origin/main'));
});

test('different reviews have different keys', () => {
  const keys = [
    getReviewKey('/repo', { mode: 'local' }),
    getReviewKey('/other', { mode: 'local' }),
    getReviewKey('/repo', { mode: 'branch', targetBranch: 'a' }),
    getReviewKey('/repo', { mode: 'branch', targetBranch: 'b' }),
    getReviewKey('/repo', { mode: 'branch', targetBranch: 'refs/remotes/origin/a' }),
    getReviewKey('/repo', { mode: 'commit', commit: 'one' }),
    getReviewKey('/repo', { mode: 'commit', commit: 'two' }),
  ];
  assert.equal(new Set(keys).size, keys.length);
});
