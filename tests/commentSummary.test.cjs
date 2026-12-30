const assert = require('node:assert/strict');
const test = require('node:test');
const { describeDeleted, describeReviewComments } = require('../out/review/commentSummary.js');

const thread = (id, ...authors) =>
  ({ id, comments: ['You', ...authors].map((author) => ({ author, body: 'Text' })) });

test('a comment is answered when the last message is from the agent', () => {
  assert.deepEqual([describeReviewComments([]).text, describeReviewComments([]).isEmpty], ['0 comments', true]);
  assert.equal(describeReviewComments([thread('a')]).text, '1 comment');
  assert.equal(
    describeReviewComments([thread('a', 'Agent'), thread('b', 'Agent', 'You'), thread('c')]).text,
    '3 comments, 1 answered',
  );
  const started = { ...thread('d'), comments: [{ author: 'Agent', body: 'Text' }] };
  assert.equal(describeReviewComments([started]).text, '1 comment', 'an agent started it');
});

test('says which comments were deleted last', () => {
  assert.equal(describeDeleted([]), undefined);
  assert.deepEqual(describeDeleted(['a.ts-1', 'b.ts-2']), { text: '2 comments deleted.', details: 'a.ts-1\nb.ts-2' });
});
