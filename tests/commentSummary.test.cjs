const assert = require('node:assert/strict');
const test = require('node:test');
const {
  describeOtherComments, describeResolved, describeReviewComments, divideThreads,
} = require('../out/review/commentSummary.js');

const thread = (id, branch, ...authors) =>
  ({ id, branch, comments: ['You', ...authors].map((author) => ({ author, body: 'Text' })) });

test('a comment is in the review because of its branch, or because it is shown', () => {
  const threads = [thread('own', 'main'), thread('shown', 'feature'), thread('other', 'feature'), thread('none')];
  const { review, others } = divideThreads(threads, new Set(['main']), new Set(['shown']));
  assert.deepEqual(review.map(({ id }) => id), ['own', 'shown']);
  assert.deepEqual(others.map(({ id }) => id), ['other', 'none']);
});

test('a comment is answered when the last message is from the agent', () => {
  assert.equal(describeReviewComments([]), undefined);
  assert.deepEqual(describeReviewComments([thread('a')]), { text: '1 comment' });
  assert.deepEqual(
    describeReviewComments([thread('a', 'main', 'Agent'), thread('b', 'main', 'Agent', 'You'), thread('c')]),
    { text: '3 comments, 1 answered' },
  );
});

test('says on which other branches there are comments', () => {
  assert.equal(describeOtherComments([]), undefined);
  assert.deepEqual(
    describeOtherComments([thread('a', 'old'), thread('b', 'refs/remotes/origin/old'), thread('c', 'old'), thread('d')]),
    { text: '4 comments on other branches', details: 'old: 2\norigin/old: 1\nWithout a branch: 1' },
  );
});

test('says which comments were resolved last', () => {
  assert.equal(describeResolved([]), undefined);
  assert.deepEqual(describeResolved(['a.ts-1', 'b.ts-2']), { text: '2 comments resolved.', details: 'a.ts-1\nb.ts-2' });
});
