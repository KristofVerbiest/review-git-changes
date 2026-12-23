'use strict';

// Sets the next version, runs the tests, builds the VSIX, then commits and tags.
// It never pushes or publishes. Use through `npm run release` or `npm run release:pre`.
const { execFileSync } = require('node:child_process');
const { existsSync, rmSync } = require('node:fs');
const path = require('node:path');
const { getNextVersion, isPreRelease } = require('./version.cjs');

const root = path.resolve(__dirname, '..');
const versionFiles = ['package.json', 'package-lock.json'];

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function runNode(script, ...args) {
  execFileSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit' });
}

function main() {
  const options = process.argv.slice(2);
  const unknown = options.find((option) => !['--pre-release', '--dry-run'].includes(option));
  if (unknown) {
    throw new Error(`Unknown option "${unknown}".`);
  }
  const npm = process.env.npm_execpath;
  if (!npm) {
    throw new Error('Run this script with "npm run release" or "npm run release:pre".');
  }

  const channel = options.includes('--pre-release') ? 'pre-release' : 'release';
  const { name, version: current } = require('../package.json');
  const next = getNextVersion(current, channel);
  const tag = `v${next}`;
  const vsix = `${name}-${next}.vsix`;
  console.log(`Next ${channel}: ${current} -> ${next}`);
  if (options.includes('--dry-run')) {
    return;
  }

  if (git('status', '--porcelain')) {
    throw new Error('Commit or stash your changes first.');
  }
  const branch = git('branch', '--show-current');
  const isUrgentFix = channel === 'release' && !isPreRelease(current);
  if (branch !== 'master' && !isUrgentFix) {
    throw new Error(`Switch to master first; you are on "${branch || 'no branch'}".`);
  }
  if (git('tag', '--list', tag)) {
    throw new Error(`Tag ${tag} already exists.`);
  }
  if (existsSync(path.join(root, vsix))) {
    throw new Error(`${vsix} already exists. Move or delete it first.`);
  }

  try {
    runNode(npm, 'version', next, '--no-git-tag-version');
    // vsce runs the tests through the vscode:prepublish script.
    runNode(
      path.join(root, 'node_modules', '@vscode', 'vsce', 'vsce'),
      'package',
      ...(channel === 'pre-release' ? ['--pre-release'] : []),
      '--out',
      vsix,
    );
    git('commit', '-m', `Release ${tag}${channel === 'pre-release' ? ' (pre-release)' : ''}`, '--', ...versionFiles);
  } catch (error) {
    // The working tree was clean, so this only undoes the version change.
    git('restore', '--staged', '--worktree', '--', ...versionFiles);
    rmSync(path.join(root, vsix), { force: true });
    throw error;
  }
  git('tag', '-a', tag, '-m', tag);

  console.log(`\nBuilt ${vsix} and created tag ${tag}. Next:`);
  console.log('1. Install the VSIX and check that it works.');
  console.log(`2. git push --follow-tags origin ${branch}`);
  console.log('3. Upload the VSIX to the Marketplace.');
}

try {
  main();
} catch (error) {
  console.error(`\nRelease failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
