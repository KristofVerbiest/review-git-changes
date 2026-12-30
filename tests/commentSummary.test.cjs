const assert = require('node:assert/strict');
const test = require('node:test');
const { describeCopiedPath, describeDeleted, describeReviewComments } = require('../out/review/commentSummary.js');

const open = { id: 'a', comments: [{ author: 'You', body: 'Text' }, { author: 'Agent', body: 'Done' }] };
const resolved = { ...open, resolved: true };

test('counts the comments, and those that the user resolved', () => {
  assert.deepEqual(describeReviewComments([]), undefined);
  assert.deepEqual(describeReviewComments([open]), { text: '1 comment', hasUnresolved: true });
  assert.equal(describeReviewComments([open, resolved, open]).text, '3 comments, 1 resolved');
  assert.equal(describeReviewComments([resolved]).hasUnresolved, false);
});

test('says what to ask an agent after copying the path', () => {
  assert.match(describeCopiedPath([]), /Review my changes/);
  assert.match(describeCopiedPath([resolved]), /Review my changes/);
  assert.match(describeCopiedPath([resolved, open]), /Respond to these comments/);
});

test('says which comments were deleted last', () => {
  assert.equal(describeDeleted([]), undefined);
  assert.deepEqual(describeDeleted(['a.ts-1', 'b.ts-2']), { text: '2 comments deleted.', details: 'a.ts-1\nb.ts-2' });
});
