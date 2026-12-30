const assert = require('node:assert/strict');
const { cpSync, mkdtempSync, realpathSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { listFiles } = require('@vscode/vsce');
require('./helpers/vscodeModule.cjs');
const manifest = require('../package.json');

const root = path.join(__dirname, '..');
const dependencies = Object.keys(manifest.dependencies);

/** The files that vsce puts in the VSIX. Unlike building it, this does not run the tests again. */
const listPackage = () => listFiles({ cwd: root });

test('the extension loads with only the files of the package', async (t) => {
  // Outside the repository, because Node.js also looks for dependencies in the folders above.
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'review-git-changes-package-')));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const file of await listPackage()) {
    cpSync(path.join(root, file), path.join(folder, file));
  }

  const loadedBefore = new Set(Object.keys(require.cache));
  const extension = require(path.join(folder, manifest.main));
  assert.equal(typeof extension.activate, 'function');

  const loadedElsewhere = Object.keys(require.cache)
    .filter((file) => !loadedBefore.has(file) && !file.startsWith(folder + path.sep));
  assert.deepEqual(loadedElsewhere, [], 'Files were loaded from outside the package');
});

test('the package has the files of the view', async () => {
  const files = await listPackage();
  // The view loads these by URL, so loading the extension does not show that they are missing.
  const viewFiles = [
    'media/review.js',
    'media/review.css',
    'media/author-you.svg',
    'media/author-agent.svg',
    'node_modules/@vscode/codicons/dist/codicon.css',
    'node_modules/@vscode/codicons/dist/codicon.ttf',
  ];
  assert.deepEqual(viewFiles.filter((file) => !files.includes(file)), []);
});

test('the package has the changelog', async () => {
  // The Marketplace and VS Code show it on the Changelog tab.
  assert.ok((await listPackage()).includes('CHANGELOG.md'));
});

test('the package has nothing that users do not need', async () => {
  const rootFiles = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
  const folders = ['out/', 'media/', ...dependencies.map((name) => `node_modules/${name}/`)];
  const extra = (await listPackage()).filter((file) =>
    !rootFiles.includes(file) && !folders.some((folder) => file.startsWith(folder)));
  assert.deepEqual(extra, []);
});

test('the package has the license of each dependency', async () => {
  const files = await listPackage();
  const unlicensed = dependencies.filter((name) =>
    !files.some((file) => file.startsWith(`node_modules/${name}/LICENSE`)));
  assert.deepEqual(unlicensed, []);
});
