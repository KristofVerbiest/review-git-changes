// Makes the pictures in docs/images. Usage: node scripts/screenshots/run.cjs [version]
const path = require('node:path');
const { launch } = require('../../tests/vscode/launch.cjs');
const { createExample } = require('./example.cjs');

launch({
  suite: path.join(__dirname, 'suite.cjs'),
  prepare: (createRepository) => createExample(createRepository()),
  version: process.argv[2],
  settings: {
    'workbench.colorTheme': 'Default Dark Modern',
    // The Comments panel would cover the comment.
    'comments.openView': 'never',
  },
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
