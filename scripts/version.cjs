'use strict';

/** Returns the next version for a channel. See "Version policy" in docs/releasing.md. */
function getNextVersion(current, channel) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) {
    throw new Error(`Version "${current}" is not in the form major.minor.patch.`);
  }
  if (channel !== 'release' && channel !== 'pre-release') {
    throw new Error(`Unknown release channel "${channel}".`);
  }

  const [major, minor, patch] = match.slice(1).map(Number);
  return isPreRelease(current) === (channel === 'pre-release')
    ? `${major}.${minor}.${patch + 1}`
    : `${major}.${minor + 1}.0`;
}

/** An odd minor number is a pre-release; an even one is a release. */
function isPreRelease(version) {
  return Number(version.split('.')[1]) % 2 === 1;
}

module.exports = { getNextVersion, isPreRelease };
