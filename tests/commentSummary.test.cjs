const assert = require('node:assert/strict');
const test = require('node:test');
const { describeDeleted, describeReviewComments } = require('../out/review/commentSummary.js');

const open = { id: 'a', comments: [{ author: 'You', body: 'Text' }, { author: 'Agent', body: 'Done' }] };
const resolved = { ...open, resolved: true };

test('counts the comments, and those that the user resolved', () => {
  assert.deepEqual(describeReviewComments([]), { text: '0 comments', isEmpty: true, hasUnresolved: false });
  assert.deepEqual(describeReviewComments([open]), { text: '1 comment', isEmpty: false, hasUnresolved: true });
  assert.equal(describeReviewComments([open, resolved, open]).text, '3 comments, 1 resolved');
  assert.equal(describeReviewComments([resolved]).hasUnresolved, false);
});

test('says which comments were deleted last', () => {
  assert.equal(describeDeleted([]), undefined);
  assert.deepEqual(describeDeleted(['a.ts-1', 'b.ts-2']), { text: '2 comments deleted.', details: 'a.ts-1\nb.ts-2' });
});
