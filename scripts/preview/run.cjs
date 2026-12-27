// Saves pictures of the view with difficult cases in out/preview. Usage: node scripts/preview/run.cjs [version]
const path = require('node:path');
const { launch } = require('../../tests/vscode/launch.cjs');

/** The view only needs something to show before it gets the made-up tree. */
function prepare(createRepository) {
  const repository = createRepository();
  repository.write('a.txt', 'one\n');
  repository.commitAll('First');
  repository.write('a.txt', 'changed\n');
  return repository.root;
}

launch({
  suite: path.join(__dirname, 'suite.cjs'),
  prepare,
  version: process.argv[2],
  settings: { 'workbench.colorTheme': 'Default Dark Modern' },
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
