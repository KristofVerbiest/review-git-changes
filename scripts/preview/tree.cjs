// The made-up tree in the preview. Nothing checks it against SerializedTreeNode in
// src/vscode/webviewMessages.ts, so change it when that changes.

function file(path, properties = {}) {
  return {
    kind: 'file',
    id: `${path}:${properties.stagingState ?? ''}`,
    label: path.split('/').at(-1),
    path,
    checked: false,
    status: 'modified',
    showStagingState: false,
    addedLines: 2,
    removedLines: 1,
    canOpenFile: true,
    threads: [],
    ...properties,
  };
}

function thread(title, path, line, properties = {}) {
  return { id: `${path}-${line}`, title, path, line, resolved: false, outdated: false, lastAuthor: 'You', ...properties };
}

function directory(path, ...children) {
  return { kind: 'directory', id: `directory:${path}`, label: path.split('/').at(-1), path, checked: false, children };
}

function group(label, fileCount, ...children) {
  return { kind: 'group', id: `group:${label}`, label, collapsed: false, fileCount, checked: false, children };
}

const nodes = [
  group('Business logic with a long name', 5,
    directory('src',
      directory('src/features',
        directory('src/features/nested',
          // Everything that a row can have, with the least space for it.
          file('src/features/nested/discount.ts', {
            addedLines: 36, removedLines: 4,
            threads: [
              thread('Check that the percentage is between 0 and 100', 'src/features/nested/discount.ts', 7, { lastAuthor: 'Agent' }),
              thread('Rounding', 'src/features/nested/discount.ts', 1234),
            ],
          }),
          file('src/features/nested/new.ts', { status: 'added', checked: true, removedLines: 0, threads: [thread('A name that says what this returns', 'src/features/nested/new.ts', 2, { resolved: true })] }),
        ),
      ),
      file('src/calculateShippingCostsForInternationalOrders.ts', { addedLines: 1234, removedLines: 567 }),
      file('src/staged.ts', { stagingState: 'staged', showStagingState: true }),
      file('src/staged.ts', { stagingState: 'unstaged', showStagingState: true }),
    ),
  ),
  group('Tests', 0),
  group('Other', 3,
    directory('docs',
      file('docs/guide.md', { status: 'deleted', addedLines: 0, removedLines: 3, canOpenFile: false }),
      file('docs/review.md', {
        status: 'renamed',
        rename: {
          before: { start: 'docs/', changed: 'introduction', end: '.md' },
          after: { start: 'docs/', changed: 'review', end: '.md' },
          action: 'renamed',
          oldName: 'introduction.md',
          edited: true,
          onlyEditsUnstaged: false,
        },
      }),
    ),
    file('sample.bin', { addedLines: undefined, removedLines: undefined, warning: 'Binary files cannot be shown.' }),
  ),
];

const otherThreads = [
  thread('This still uses the old price', 'src/invoice.ts', 88),
  thread('Also applies to orders without a shipping address', 'src/calculateShippingCosts.ts', 12, { outdated: true }),
];

module.exports = { nodes, otherThreads };
