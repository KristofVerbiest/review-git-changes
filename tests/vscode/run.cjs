// Runs suite.cjs inside a real VS Code. Usage: node tests/vscode/run.cjs [version]
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { launch } = require('./launch.cjs');

function prepare(createRepository) {
  const repository = createRepository();
  repository.write('src/a.txt', 'one\ntwo\nthree\n');
  const [oldImage, newImage] = ['media/icon.png', 'docs/images/groups.png']
    .map((file) => readFileSync(path.join(__dirname, '..', '..', file)));
  repository.write('src/edited.png', oldImage);
  repository.write('src/deleted.png', oldImage);
  repository.commitAll('First');
  // Someone else published a branch that was not fetched yet.
  const remote = createRepository();
  remote.git('fetch', repository.root, 'main');
  remote.git('switch', '-c', 'feature', 'FETCH_HEAD');
  remote.write('src/published.txt', 'published\n');
  remote.commitAll('Published');
  repository.git('remote', 'add', 'origin', remote.root);
  repository.write('src/a.txt', 'one\nchanged\nthree\n');
  repository.write('src/edited.png', newImage);
  repository.git('rm', '-q', 'src/deleted.png');
  return repository.root;
}

launch({ suite: path.join(__dirname, 'suite.cjs'), prepare, version: process.argv[2] }).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
