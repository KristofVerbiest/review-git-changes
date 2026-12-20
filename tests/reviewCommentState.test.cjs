const assert = require('node:assert/strict');
const test = require('node:test');
const {
  appendReviewComment,
  findStoredCommentIndex,
  getReviewCommentCounts,
  getLastUserCommentIndex,
  getReviewCommentsStorageKey,
  getUnresolvedReviewCommentCount,
  removeReviewCommentThread,
} = require('../out/reviewCommentState.js');

function thread(overrides = {}) {
  return {
    id: 'thread',
    path: 'src/file.ts',
    side: 'after',
    startLine: 0,
    endLine: 0,
    resolved: false,
    comments: [{ body: 'Review this', author: 'You', timestamp: 0 }],
    ...overrides,
  };
}

test('stores comments separately for each review comparison', () => {
  assert.notEqual(
    getReviewCommentsStorageKey('review-a'),
    getReviewCommentsStorageKey('review-b'),
  );
});

test('counts only unresolved comment threads on the matching file and layer', () => {
  const threads = [
    thread(),
    thread({ id: 'resolved', resolved: true }),
    thread({ id: 'empty', comments: [] }),
    thread({ id: 'other-file', path: 'src/other.ts' }),
    thread({ id: 'staged', layer: 'staged' }),
  ];

  assert.equal(getUnresolvedReviewCommentCount(threads, 'src/file.ts'), 1);
  assert.equal(getUnresolvedReviewCommentCount(threads, 'src/file.ts', 'staged'), 1);
  assert.deepEqual(getReviewCommentCounts(threads, 'src/file.ts'), {
    unresolved: 1,
    resolved: 1,
  });
});

test('adding a reply appends it and reopens a resolved thread', () => {
  const resolved = thread({ resolved: true });
  const reply = { body: 'Fixed in the next commit', author: 'Coding Agent', timestamp: 1 };

  assert.deepEqual(appendReviewComment(resolved, reply), {
    ...resolved,
    resolved: false,
    comments: [...resolved.comments, reply],
  });
});

test('only the latest user-authored comment in a thread is editable', () => {
  assert.equal(getLastUserCommentIndex([
    { body: 'Initial review', author: 'You', timestamp: 0 },
    { body: 'Agent response', author: 'Coding Agent', timestamp: 1 },
    { body: 'Follow-up', author: 'You', timestamp: 2 },
    { body: 'Agent response 2', author: 'Coding Agent', timestamp: 3 },
  ]), 2);
  assert.equal(getLastUserCommentIndex([
    { body: 'Agent only', author: 'Coding Agent', timestamp: 0 },
  ]), -1);
});

test('finds a copied comment object by author and timestamp after its text changes', () => {
  const comments = [
    { body: 'Initial comment', author: 'You', timestamp: 10 },
    { body: 'Agent reply', author: 'Coding Agent', timestamp: 11 },
  ];

  assert.equal(findStoredCommentIndex(comments, 'You', 10, 'Edited text'), 0);
});

test('uses the comment body when an object has no timestamp', () => {
  const comments = [
    { body: 'Initial comment', author: 'You', timestamp: 10 },
    { body: 'Agent reply', author: 'Coding Agent', timestamp: 11 },
  ];

  assert.equal(findStoredCommentIndex(comments, 'Coding Agent', undefined, 'Agent reply'), 1);
});

test('deleting a discussion removes the entire thread and preserves other threads', () => {
  const threads = [thread(), thread({ id: 'other', path: 'src/other.ts' })];

  assert.deepEqual(removeReviewCommentThread(threads, 'thread'), [threads[1]]);
  assert.throws(
    () => removeReviewCommentThread(threads, 'missing'),
    /discussion is no longer available/,
  );
});
