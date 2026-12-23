const assert = require('node:assert/strict');
const test = require('node:test');
const { getNextVersion } = require('../scripts/version.cjs');

test('pre-releases use odd minor versions', () => {
  assert.equal(getNextVersion('0.2.0', 'pre-release'), '0.3.0');
  assert.equal(getNextVersion('0.4.1', 'pre-release'), '0.5.0');
  assert.equal(getNextVersion('0.5.9', 'pre-release'), '0.5.10');
});

test('releases use even minor versions', () => {
  assert.equal(getNextVersion('0.5.1', 'release'), '0.6.0');
  assert.equal(getNextVersion('0.9.3', 'release'), '0.10.0');
  assert.equal(getNextVersion('0.4.0', 'release'), '0.4.1');
});

test('rejects versions and channels the policy does not cover', () => {
  assert.throws(() => getNextVersion('1.0.0-beta', 'release'), /major\.minor\.patch/);
  assert.throws(() => getNextVersion('1.0.0', 'beta'), /Unknown release channel/);
});
