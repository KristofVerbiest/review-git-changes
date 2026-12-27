// Runs suite.cjs inside a real VS Code. Usage: node tests/vscode/run.cjs [version]
const path = require('node:path');
const { launch } = require('./launch.cjs');

function prepare(createRepository) {
  const repository = createRepository();
  repository.write('src/a.txt', 'one\ntwo\nthree\n');
  repository.write('unchanged.txt', 'text\n');
  repository.commitAll('First');
  // Someone else published a branch that was not fetched yet.
  const remote = createRepository();
  remote.git('fetch', repository.root, 'main');
  remote.git('switch', '-c', 'feature', 'FETCH_HEAD');
  remote.write('src/published.txt', 'published\n');
  remote.commitAll('Published');
  repository.git('remote', 'add', 'origin', remote.root);
  repository.write('src/a.txt', 'one\nchanged\nthree\n');
  return repository.root;
}

launch({ suite: path.join(__dirname, 'suite.cjs'), prepare, version: process.argv[2] }).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
