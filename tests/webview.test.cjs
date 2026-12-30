const assert = require('node:assert/strict');
const test = require('node:test');
const { openPage } = require('./helpers/webviewPage.cjs');

const controls = {
  type: 'controls',
  mode: 'local',
  targetBranch: 'feature',
  targetBranchName: 'feature',
  base: { ref: 'refs/remotes/origin/main', name: 'origin/main' },
};

function file(path, properties = {}) {
  return {
    kind: 'file',
    id: `file:${path}`,
    label: path.split('/').at(-1),
    path,
    checked: false,
    status: 'modified',
    showStagingState: false,
    canOpenFile: true,
    threads: [],
    ...properties,
  };
}

function directory(path, ...children) {
  return { kind: 'directory', id: `directory:${path}`, label: path || 'All changes', path, checked: false, children };
}

function group(label, properties, ...children) {
  return { kind: 'group', id: `group:${label}`, label, collapsed: false, fileCount: children.length, checked: false, children, ...properties };
}

function row(path) {
  return `.file-row[data-id="file:${path}"]`;
}

function summary(path) {
  return `summary[data-tree-key="directory:${path}"]`;
}

/** Opens a page that shows these nodes, and forgets the first message. */
function openTree(t, nodes, savedState) {
  const page = openPage(t, savedState);
  page.receive({ type: 'nodes', nodes, otherThreads: [] });
  page.takeSent();
  return page;
}

test('asks for the review when it starts', (t) => {
  assert.deepEqual(openPage(t).takeSent(), [{ type: 'ready' }]);
});

test('only shows the controls of the chosen mode', (t) => {
  const page = openPage(t);
  const visible = () => ['target-branch', 'branch-base']
    .filter((id) => !page.find(`#${id}`).hidden);

  page.receive(controls);
  assert.deepEqual(visible(), []);
  page.receive({ ...controls, mode: 'branch' });
  assert.deepEqual(visible(), ['target-branch', 'branch-base']);
  assert.equal(page.find('#target-branch span').textContent, 'feature');
  assert.equal(page.find('#base-name').textContent, 'vs origin/main');
});

test('reports what is chosen', (t) => {
  const page = openPage(t);
  page.receive(controls);
  page.takeSent();

  page.choose('#mode', 'branch');
  assert.equal(page.find('#target-branch').hidden, false);
  page.click('#target-branch');
  page.click('#change-base');
  assert.deepEqual(page.takeSent(), [
    { type: 'mode', mode: 'branch' },
    { type: 'listBranches', purpose: 'review', signIn: false },
    { type: 'listBranches', purpose: 'base', signIn: false },
  ]);
});

/** Opens the list of branches to review, and returns what a test needs to use it. */
function openBranches(t, branches, properties) {
  const page = openPage(t);
  const search = page.find('#branch-search');
  const rows = () => [...page.document.querySelectorAll('#branch-list > *')];
  const list = {
    page,
    search,
    isOpen: () => !page.find('#branch-picker').hidden,
    /** All rows, with their indentation. Folders end with a slash. */
    rows: () => rows().map((row) => {
      const label = row.querySelector('.branch-label').textContent;
      return row.className === 'branch-heading'
        ? `[${label}]`
        : '  '.repeat(Number(row.getAttribute('aria-level')) - 1) + label + (row.hasAttribute('aria-expanded') ? '/' : '');
    }),
    row: (label) => `#${rows().find((row) => row.querySelector('.branch-label').textContent === label).id}`,
    active: () => page.document.querySelector('.branch-row[aria-selected="true"] .branch-label')?.textContent,
    status: () => (page.find('#branch-status').hidden ? '' : page.find('#branch-status span').textContent),
    receive: (items, more) => page.receive({ type: 'branchList', purpose: 'review', branches: items, fetching: false, ...more }),
    type: (text) => {
      search.value = text;
      search.dispatchEvent(new page.window.Event('input', { bubbles: true }));
    },
    press: (key) => page.document.activeElement.dispatchEvent(
      new page.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    ),
  };
  page.receive({ ...controls, mode: 'branch', ...properties });
  page.click('#target-branch');
  list.receive(branches);
  page.takeSent();
  return list;
}

const branch = (name, isRemote) => ({
  ref: `refs/${isRemote ? 'remotes' : 'heads'}/${name}`, name, isRemote, lastAuthor: 'Ann', lastCommitAge: '2 days ago',
});
const local = (name) => branch(name, false);
const remote = (name) => branch(name, true);
const someBranches = [
  remote('origin/main'), remote('origin/kv/login'), local('main'), local('kv/zoom'), local('kv/api'), local('feature'),
];

test('lists local branches before remote ones, in folders and in alphabetical order', (t) => {
  const { page, rows, active, row, status } = openBranches(t, someBranches);
  assert.deepEqual(rows(), [
    '[Local]', 'kv/', '  api', '  zoom', 'feature', 'main', '[Remote]', 'origin/', '  kv/', '  main',
  ]);
  assert.equal(status(), '');
  assert.equal(active(), 'feature');
  assert.equal(page.find(row('feature')).getAttribute('aria-current'), 'true');
  assert.equal(page.find(`${row('feature')} .branch-details`).textContent, 'Ann, 2 days ago');

  page.click(row('kv'));
  assert.deepEqual(rows().slice(0, 3), ['[Local]', 'kv/', 'feature']);
  assert.deepEqual(page.takeSent(), []);
  page.click(row('kv'));
  assert.deepEqual(rows().slice(0, 4), ['[Local]', 'kv/', '  api', '  zoom']);
});

test('only the innermost folders of remote branches start closed', (t) => {
  const names = ['team/an/login', 'team/bo/fix', 'team/plan', 'kv/api', 'main'];
  const { rows } = openBranches(t, [...names.map(local), ...names.map((name) => remote(`origin/${name}`)), remote('fork/main')]);
  assert.deepEqual(rows(), [
    '[Local]', 'kv/', '  api', 'team/', '  an/', '    login', '  bo/', '    fix', '  plan', 'main',
    '[Remote]', 'fork/', '  main', 'origin/', '  kv/', '  team/', '    an/', '    bo/', '    plan', '  main',
  ]);
});

test('opens the folder of the chosen branch', (t) => {
  const { rows, active } = openBranches(t, someBranches, {
    targetBranch: 'refs/remotes/origin/kv/login', targetBranchName: 'origin/kv/login',
  });
  assert.deepEqual(rows().slice(6), ['[Remote]', 'origin/', '  kv/', '    login', '  main']);
  assert.equal(active(), 'login');
});

test('marks the active branch in the list and on the button, or else its closed folder', (t) => {
  const { page, row } = openBranches(t, someBranches, { activeBranch: 'kv/api' });
  const marked = () => [...page.document.querySelectorAll('.branch-row:has(.active-branch) .branch-label')]
    .map((label) => label.textContent);
  const isButtonMarked = () => !page.find('#target-branch .active-branch').hidden;
  assert.deepEqual(marked(), ['api']);
  assert.match(page.find(row('api')).getAttribute('aria-label'), /^kv\/api, Active branch, /);
  assert.equal(isButtonMarked(), false);

  page.click(row('kv'));
  assert.deepEqual(marked(), ['kv']);

  // The list is still open when another branch is checked out.
  page.receive({ ...controls, mode: 'branch', activeBranch: 'feature' });
  assert.deepEqual(marked(), ['feature']);
  assert.equal(isButtonMarked(), true);
  assert.match(page.find('#target-branch').getAttribute('aria-label'), /feature, active branch$/);

  page.receive({ ...controls, mode: 'branch', activeBranch: undefined });
  assert.deepEqual(marked(), []);
  assert.equal(isButtonMarked(), false);
});

test('shows how local branches differ from their remote', (t) => {
  const linked = (upstream, ahead, behind, hasSameName = true) =>
    ({ kind: 'linked', upstream, hasSameName, ahead, behind });
  const cases = {
    ahead: [linked('origin/ahead', 1, 0), '↑1', '1 commit ahead of origin/ahead'],
    behind: [linked('origin/behind', 0, 7), '↓7', '7 commits behind origin/behind'],
    both: [linked('origin/both', 2, 4), '↑2 ↓4', '2 commits ahead of and 4 commits behind origin/both'],
    gone: [{ kind: 'gone', upstream: 'origin/gone' }, 'gone', 'origin/gone was deleted'],
    none: [{ kind: 'none' }, 'no remote', 'No remote branch'],
    other: [linked('origin/main', 3, 0, false), '↑3 origin/main', '3 commits ahead of origin/main'],
    otherSame: [linked('origin/main', 0, 0, false), 'origin/main', 'Same as origin/main'],
    same: [linked('origin/same', 0, 0), '', 'Same as origin/same'],
    unlinked: [{ kind: 'unlinked' }, 'no upstream', 'Not linked to the remote branch with this name'],
  };
  const { page, row } = openBranches(t, [
    ...Object.entries(cases).map(([name, [remoteStatus]]) => ({ ...local(name), remoteStatus })),
    remote('origin/theirs'),
  ]);
  for (const [name, [, shown, description]] of Object.entries(cases)) {
    const texts = [...page.document.querySelectorAll(`${row(name)} :is(.remote-status, .upstream)`)];
    assert.equal(texts.map(({ textContent }) => textContent).join(' '), shown);
    assert.equal(page.find(row(name)).getAttribute('aria-label'), `${name}, Ann, 2 days ago, ${description}`);
  }
  assert.equal(page.document.querySelector(`${row('theirs')} .remote-status`), null);
});

test('chooses a local branch by its name, and a remote one by its full name', (t) => {
  const { page, row, isOpen, type } = openBranches(t, someBranches);
  page.click(`${row('main')} .branch-label`);
  assert.deepEqual(page.takeSent(), [{ type: 'target', targetBranch: 'main' }]);
  assert.equal(isOpen(), false);
  assert.equal(page.document.activeElement, page.find('#target-branch'));

  page.click('#target-branch');
  page.takeSent();
  type('login');
  page.click(row('login'));
  assert.deepEqual(page.takeSent(), [{ type: 'target', targetBranch: 'refs/remotes/origin/kv/login' }]);
});

test('searches any part of the name, also in closed folders', (t) => {
  const { page, rows, active, status, type, press } = openBranches(t, someBranches);
  type('v/');
  assert.deepEqual(rows(), ['[Local]', 'kv/', '  api', '  zoom', '[Remote]', 'origin/', '  kv/', '    login']);
  assert.equal(active(), 'api');
  type('OGI');
  assert.deepEqual(rows(), ['[Remote]', 'origin/', '  kv/', '    login']);
  type('main or');
  assert.deepEqual(rows(), ['[Remote]', 'origin/', '  main']);
  type('Ann');
  assert.equal(status(), 'No matching branches.');
  press('Enter');
  assert.deepEqual(page.takeSent(), []);

  type('kv');
  press('ArrowDown');
  press('ArrowDown');
  assert.equal(active(), 'login');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'target', targetBranch: 'refs/remotes/origin/kv/login' }]);
});

test('opens and closes folders with the keyboard', (t) => {
  const { rows, active, press } = openBranches(t, someBranches);
  press('ArrowUp');
  assert.equal(active(), 'zoom');
  press('ArrowLeft');
  assert.equal(active(), 'kv');
  press('ArrowLeft');
  assert.equal(rows()[2], 'feature');
  press('ArrowRight');
  assert.deepEqual(rows().slice(0, 4), ['[Local]', 'kv/', '  api', '  zoom']);
  press('ArrowDown');
  assert.equal(active(), 'api');
  press('ArrowLeft');
  assert.equal(active(), 'kv');
  press('ArrowLeft');
  assert.equal(rows()[2], 'feature');
  press('Enter');
  assert.equal(rows()[2], '  api');
  // A branch outside a folder has nowhere to go.
  press('ArrowUp');
  press('ArrowDown');
  press('ArrowDown');
  press('ArrowDown');
  press('ArrowDown');
  assert.equal(active(), 'feature');
  press('ArrowLeft');
  assert.equal(active(), 'feature');
});

test('fetched branches are added without losing the search or the active row', (t) => {
  const { search, rows, active, status, receive, type, press } = openBranches(t, someBranches);
  receive(someBranches, { fetching: true });
  assert.equal(status(), 'Fetching…');
  type('kv');
  press('ArrowDown');
  receive([local('kv/new'), ...someBranches]);
  assert.equal(search.value, 'kv');
  assert.deepEqual(rows().slice(0, 5), ['[Local]', 'kv/', '  api', '  new', '  zoom']);
  assert.equal(active(), 'zoom');
  assert.equal(status(), '');
});

test('the list of branches closes with Escape, a second click, and when the focus goes elsewhere', (t) => {
  const { page, isOpen, press } = openBranches(t, someBranches);
  press('Escape');
  assert.equal(isOpen(), false);
  assert.equal(page.document.activeElement, page.find('#target-branch'));

  press('ArrowDown');
  assert.equal(isOpen(), true);
  // A click first moves the focus to the button.
  page.find('#target-branch').focus();
  page.click('#target-branch');
  assert.equal(isOpen(), false);
});

test('the base is chosen in the same list, which also has an automatic choice', (t) => {
  const { page, rows, active, status, receive, type, press, isOpen } = openBranches(t, someBranches);
  press('Escape');
  page.click('#change-base');
  assert.deepEqual(page.takeSent(), [{ type: 'listBranches', purpose: 'base', signIn: false }]);
  // The other list is not shown, also when it still arrives.
  receive([local('late')]);
  assert.deepEqual(rows(), []);
  assert.equal(status(), 'Fetching…');

  receive(someBranches, { purpose: 'base' });
  assert.deepEqual(rows().slice(0, 3), ['Automatic', '[Local]', 'kv/']);
  // This is origin/main, which is the base now.
  assert.equal(active(), 'main');
  type('auto');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'chooseBase', ref: undefined }]);
  assert.equal(isOpen(), false);
  assert.equal(page.document.activeElement, page.find('#change-base'));

  page.click('#change-base');
  page.takeSent();
  type('zoom');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'chooseBase', ref: 'refs/heads/kv/zoom' }]);
});

test('fetching branches can be tried again, and stays open while signing in', (t) => {
  const { page, search, isOpen, status, receive } = openBranches(t, someBranches);
  assert.equal(page.find('#fetch-again').hidden, true);
  receive(someBranches, { error: 'No access.' });
  assert.equal(status(), '⚠ Could not fetch.');
  assert.equal(page.find('#branch-status').title, 'No access.');

  page.click('#fetch-again');
  assert.deepEqual(page.takeSent(), [{ type: 'listBranches', purpose: 'review', signIn: true }]);
  receive(someBranches, { fetching: true });
  search.blur();
  assert.equal(isOpen(), true);
  receive(someBranches);
  search.focus();
  search.blur();
  assert.equal(isOpen(), false);
});

test('many local branches do not push out the remote ones', (t) => {
  const many = Array.from({ length: 400 }, (_, index) => local(`branch-${index}`));
  const { rows, status, type } = openBranches(t, [...many, ...someBranches]);
  assert.deepEqual(rows().slice(-4), ['[Remote]', 'origin/', '  kv/', '  main']);
  assert.equal(status(), 'Some branches are not shown. Search to find them.');
  type('branch-399');
  assert.deepEqual(rows(), ['[Local]', 'branch-399']);
  assert.equal(status(), '');
});

test('a branch can be chosen when none is chosen yet', (t) => {
  const { page, active } = openBranches(t, [remote('origin/main')], { targetBranch: undefined, targetBranchName: undefined });
  assert.equal(page.find('#target-branch span').textContent, 'Choose a branch');
  assert.equal(active(), 'origin');
});

test('shows messages and warnings', (t) => {
  const page = openPage(t);
  page.receive({ type: 'status', message: 'No changes', warning: { text: 'Old', details: 'Offline' } });
  assert.equal(page.find('#status').textContent, 'No changes');
  assert.equal(page.find('#warning').hidden, false);
  assert.match(page.find('#warning').textContent, /Old/);
  assert.equal(page.find('#warning').title, 'Offline');

  page.receive({ type: 'status', message: '' });
  assert.equal(page.find('#warning').hidden, true);
});

test('a click opens a diff, and a double click pins it', (t) => {
  const page = openTree(t, [directory('', file('a.txt'))]);
  page.click(`${row('a.txt')} .file-name`);
  page.click(`${row('a.txt')} .file-name`, 2);
  assert.deepEqual(page.takeSent(), [
    { type: 'open', id: 'file:a.txt', pinned: false },
    { type: 'open', id: 'file:a.txt', pinned: true },
  ]);
  assert.ok(page.find(row('a.txt')).classList.contains('selected'));
});

test('the button of a file opens the file and not its diff', (t) => {
  const page = openTree(t, [directory('', file('a.txt'), file('b.txt', { canOpenFile: false }))]);
  page.click(`${row('a.txt')} .open-file .codicon`);
  assert.deepEqual(page.takeSent(), [{ type: 'openFile', id: 'file:a.txt' }]);
  assert.equal(page.document.querySelector(`${row('b.txt')} .open-file`), null);
});

test('a file without a diff shows why, and does not open', (t) => {
  const page = openTree(t, [directory('', file('a.bin', { warning: 'Binary file' }))]);
  assert.equal(page.find(`${row('a.bin')} .unsupported-warning`).title, 'Binary file');
  page.click(`${row('a.bin')} .file`);
  assert.deepEqual(page.takeSent(), []);
});

test('a checkbox reports its new state, and opens nothing', (t) => {
  const page = openTree(t, [directory('', file('a.txt'), file('b.txt', { checked: true }))]);
  page.click('[data-check-id="file:a.txt"]');
  page.click('[data-check-id="file:b.txt"]');
  page.click('[data-check-id="directory:"]');
  assert.deepEqual(page.takeSent(), [
    { type: 'check', id: 'file:a.txt', checked: true },
    { type: 'check', id: 'file:b.txt', checked: false },
    { type: 'check', id: 'directory:', checked: true },
  ]);
});

test('the name of a folder opens its changes, and the chevron or keyboard folds it', (t) => {
  const page = openTree(t, [directory('', directory('src', file('src/a.txt')))]);
  const details = page.find(summary('src')).parentElement;
  page.click(`${summary('src')} .directory-label`);
  assert.deepEqual(page.takeSent(), [{ type: 'openDirectory', id: 'directory:src' }]);
  assert.equal(details.open, true);

  page.click(`${summary('src')} .chevron`);
  assert.equal(details.open, false);
  page.click(summary('src'), 0);
  assert.equal(details.open, true);
  assert.deepEqual(page.takeSent(), []);

  page.click(summary(''));
  assert.deepEqual(page.takeSent(), [{ type: 'openDirectory', id: 'directory:' }]);
});

test('remembers the selected row and closed folders', async (t) => {
  const nodes = [directory('', directory('src', file('src/a.txt')), file('b.txt'))];
  const first = openTree(t, nodes);
  first.click(`${row('b.txt')} .file`);
  const details = first.find(summary('src')).parentElement;
  const toggled = new Promise((resolve) => { details.addEventListener('toggle', resolve, { once: true }); });
  first.click(`${summary('src')} .chevron`);
  await toggled;
  assert.deepEqual(first.state, { selectedKey: 'file:b.txt', collapsedKeys: ['directory:src'], expandedKeys: [] });

  const second = openTree(t, nodes, first.state);
  assert.ok(second.find(row('b.txt')).classList.contains('selected'));
  assert.equal(second.find(summary('src')).parentElement.open, false);
  assert.equal(second.find(summary('')).parentElement.open, true);
});

test('keeps the focus when the tree is drawn again', (t) => {
  const nodes = [directory('', file('a.txt'), file('b.txt'))];
  const page = openTree(t, nodes);
  for (const selector of [`${row('b.txt')} .file`, '[data-check-id="file:b.txt"]', summary('')]) {
    const before = page.find(selector);
    before.focus();
    page.receive({ type: 'nodes', nodes, otherThreads: [] });
    assert.notEqual(page.find(selector), before);
    assert.equal(page.document.activeElement, page.find(selector), selector);
  }
});

test('shows the status, staging state and lines of a file', (t) => {
  const page = openTree(t, [directory(
    '',
    file('a.txt', { status: 'added', stagingState: 'untracked', addedLines: 3, removedLines: 0 }),
    file('b.txt', { stagingState: 'staged', showStagingState: true, removedLines: 2 }),
  )]);
  const text = (selector) => [...page.document.querySelectorAll(selector)].map((element) => element.textContent);

  assert.deepEqual(text(`${row('a.txt')} .status`), ['U']);
  assert.deepEqual(text(`${row('a.txt')} .line-count`), ['↑ 3']);
  assert.deepEqual(text(`${row('a.txt')} .staging-badge`), []);
  assert.deepEqual(text(`${row('b.txt')} .status`), ['M']);
  assert.deepEqual(text(`${row('b.txt')} .line-count`), ['↓ 2']);
  assert.deepEqual(text(`${row('b.txt')} .staging-badge`), ['staged']);
});

test('shows names as text, not as HTML', (t) => {
  const label = '<img src=x>.txt';
  const page = openTree(t, [directory('', file('a.txt', { label }))]);
  assert.equal(page.find(`${row('a.txt')} .file-name`).textContent, label);
  assert.equal(page.document.querySelector('#tree img'), null);
});

test('shows both paths of a renamed file in a tooltip', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rename = {
    before: { start: 'src/', changed: 'old', end: '.txt' },
    after: { start: 'src/', changed: 'new', end: '.txt' },
    action: 'renamed',
    oldName: 'old.txt',
    edited: true,
    onlyEditsUnstaged: false,
  };
  const page = openTree(t, [directory('', file('src/new.txt', { status: 'renamed', rename }))]);
  // The script uses the timers of the page, which are replaced by the ones of the test.
  page.window.setTimeout = setTimeout;
  page.window.clearTimeout = clearTimeout;
  const tooltip = page.find('#tooltip');

  assert.equal(page.find('.old-name').textContent, 'old: old.txt');
  assert.deepEqual([...page.document.querySelectorAll('.status')].map(({ textContent }) => textContent), ['R', 'M']);
  page.find('.file-name').dispatchEvent(new page.window.MouseEvent('mouseover', { bubbles: true }));
  assert.equal(tooltip.hidden, true);
  t.mock.timers.tick(500);
  assert.equal(tooltip.hidden, false);
  assert.deepEqual([...tooltip.children].map(({ textContent }) => textContent), ['Oldsrc/old.txt', 'Newsrc/new.txt']);
  assert.deepEqual([...tooltip.querySelectorAll('strong')].map(({ textContent }) => textContent), ['old', 'new']);

  page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(tooltip.hidden, true);
});

const groupSummary = (label) => `summary[data-tree-key="group:${label}"]`;

test('a group shows its number of files, and can be opened and ticked', (t) => {
  const page = openTree(t, [group('Specs', {}, file('a.md'), file('b.md'))]);
  const summaryRow = page.find(groupSummary('Specs'));
  assert.equal(summaryRow.querySelector('.directory-label').textContent, 'Specs');
  assert.equal(summaryRow.querySelector('.group-count').textContent, '2');

  page.click(`${groupSummary('Specs')} .directory-label`);
  page.click('[data-check-id="group:Specs"]');
  assert.deepEqual(page.takeSent(), [
    { type: 'openDirectory', id: 'group:Specs' },
    { type: 'check', id: 'group:Specs', checked: true },
  ]);
});

test('a group without files is shown, but does nothing', (t) => {
  const page = openTree(t, [group('Specs', { collapsed: true }), group('Other', {}, file('a.txt'))]);
  assert.equal(page.find('.group.empty .directory-label').textContent, 'Specs');
  assert.equal(page.document.querySelector('[data-check-id="group:Specs"]'), null);
  page.click('.group.empty .directory-label');
  assert.deepEqual(page.takeSent(), []);
});

test('a group can start closed, and stays open after the user opened it', async (t) => {
  const nodes = [group('Generated', { collapsed: true }, file('a.ts'))];
  const toggle = async (page) => {
    const details = page.find(groupSummary('Generated')).parentElement;
    const toggled = new Promise((resolve) => { details.addEventListener('toggle', resolve, { once: true }); });
    page.click(`${groupSummary('Generated')} .chevron`);
    await toggled;
  };
  const isOpen = (page) => page.find(groupSummary('Generated')).parentElement.open;

  const first = openTree(t, nodes);
  assert.equal(isOpen(first), false);
  await toggle(first);

  const second = openTree(t, nodes, first.state);
  assert.equal(isOpen(second), true);
  await toggle(second);
  assert.equal(isOpen(openTree(t, nodes, second.state)), false);
});

test('opening a group clears the selection, and does not select the group', (t) => {
  const page = openTree(t, [group('Specs', {}, file('a.md')), group('Other', {}, file('b.txt'))]);
  page.click(`${row('b.txt')} .file`);
  assert.ok(page.find(row('b.txt')).classList.contains('selected'));

  page.click(`${groupSummary('Specs')} .directory-label`);
  assert.equal(page.document.querySelector('.selected'), null);
  assert.equal(page.state.selectedKey, undefined);
});

test('says that a view config cannot be used, and opens it', (t) => {
  const page = openPage(t);
  page.takeSent();
  page.receive({ type: 'status', message: '', invalidViewConfig: 'Impact' });
  assert.equal(page.find('#invalid-view-config').hidden, false);
  assert.match(page.find('#invalid-view-config').textContent, /"Impact"/);
  page.click('#invalid-view-config button');
  assert.deepEqual(page.takeSent(), [{ type: 'openViewConfig', name: 'Impact' }]);

  page.receive({ type: 'status', message: '' });
  assert.equal(page.find('#invalid-view-config').hidden, true);
});

/** Opens a page with view configs, and returns what a test needs to use their menu. */
function openViewConfigs(t, list) {
  const page = openPage(t);
  page.receive({ type: 'viewConfigs', ...list });
  page.takeSent();
  const toggle = () => page.receive({ type: 'toggleViewConfigMenu' });
  toggle();
  return {
    page,
    toggle,
    isOpen: () => !page.find('#view-config-menu').hidden,
    focused: () => page.document.activeElement.getAttribute('aria-label') ?? page.document.activeElement.textContent,
    press: (key) => page.document.activeElement.dispatchEvent(
      new page.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    ),
    choose: (label) => [...page.document.querySelectorAll('.menu-row button')]
      .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === label).click(),
  };
}

test('the menu lists the view configs, and marks the one that is used', (t) => {
  const { page, isOpen } = openViewConfigs(t, { names: ['Impact', 'Teams'], active: 'Teams' });
  assert.equal(isOpen(), true);
  assert.deepEqual(
    [...page.document.querySelectorAll('[role="menuitemradio"]')]
      .map((item) => [item.textContent, item.getAttribute('aria-checked')]),
    [['Default view', 'false'], ['Impact', 'false'], ['Teams', 'true']],
  );
});

test('the menu uses, edits and creates a view config, and closes', (t) => {
  for (const [label, message] of [
    ['Default view', { type: 'useViewConfig', name: undefined }],
    ['Impact', { type: 'useViewConfig', name: 'Impact' }],
    ['Edit Impact', { type: 'openViewConfig', name: 'Impact' }],
    ['New view config...', { type: 'createViewConfig' }],
  ]) {
    const { page, isOpen, choose } = openViewConfigs(t, { names: ['Impact'] });
    choose(label);
    assert.deepEqual(page.takeSent(), [message]);
    assert.equal(isOpen(), false);
  }
});

test('the menu works with the keyboard', (t) => {
  const { focused, isOpen, press } = openViewConfigs(t, { names: ['Impact'], active: 'Impact' });
  assert.equal(focused(), 'Impact');
  press('ArrowRight');
  assert.equal(focused(), 'Edit Impact');
  press('ArrowDown');
  assert.equal(focused(), 'New view config...');
  press('ArrowDown');
  assert.equal(focused(), 'Default view');
  press('ArrowUp');
  assert.equal(focused(), 'New view config...');
  press('Escape');
  assert.equal(isOpen(), false);
});

test('the menu stays open when the focus only leaves the view for a moment', async (t) => {
  const { page, isOpen, toggle } = openViewConfigs(t, { names: [] });
  const item = page.document.activeElement;
  item.blur();
  await new Promise((resolve) => setTimeout(resolve, 50));
  item.focus();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(isOpen(), true);

  item.blur();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(isOpen(), false);
  // The click that took the focus can be on the icon itself, and its message can come late.
  toggle();
  assert.equal(isOpen(), false);
  toggle();
  assert.equal(isOpen(), true);
});

test('the menu closes with a second click, and when the focus goes elsewhere', (t) => {
  const { page, isOpen, toggle } = openViewConfigs(t, { names: [] });
  toggle();
  assert.equal(isOpen(), false);
  toggle();
  assert.equal(isOpen(), true);
  page.find('#mode').focus();
  assert.equal(isOpen(), false);
  // The click that took the focus can be on the icon itself, and must not open the menu again.
  toggle();
  assert.equal(isOpen(), false);
});

test('says how the workspace differs, and offers the local changes when these are missing', (t) => {
  const page = openPage(t);
  page.takeSent();
  const notice = page.find('#workspace-notice');
  const show = page.find('#workspace-notice button');
  assert.equal(notice.hidden, true);

  page.receive({ type: 'status', message: '', workspaceNotice: { text: 'On another branch.', offerLocalChanges: false } });
  assert.equal(notice.hidden, false);
  assert.equal(page.find('#workspace-notice > div > span').textContent, 'On another branch.');
  assert.equal(show.hidden, true);

  page.receive({ type: 'status', message: '', workspaceNotice: { text: 'Not included.', offerLocalChanges: true } });
  assert.equal(show.hidden, false);
  page.click('#workspace-notice button');
  assert.deepEqual(page.takeSent(), [{ type: 'mode', mode: 'local' }]);

  page.receive({ type: 'status', message: '' });
  assert.equal(notice.hidden, true);
});

const noComments = { type: 'comments', unreadable: [] };
const allComments = {
  ...noComments,
  review: { text: '3 comments, 1 resolved', isEmpty: false, hasUnresolved: true },
  switched: { text: 'May be about another branch.', details: 'You switched.' },
  deleted: { text: '1 comment deleted.', details: 'a.ts-1' },
};

test('only shows the lines about comments that have something to say', (t) => {
  const page = openPage(t);
  const shown = () => [...page.document.querySelectorAll('#comments > :not([hidden])')].map(({ id }) => id);
  assert.deepEqual(shown(), []);
  page.receive(noComments);
  assert.deepEqual(shown(), []);

  page.receive(allComments);
  assert.deepEqual(shown(), ['review-comments', 'switched-comments', 'deleted-comments']);
  assert.equal(page.find('#review-comments .comment-text').textContent, '3 comments, 1 resolved');
  assert.equal(page.find('#switched-comments .comment-text').textContent, 'May be about another branch.');
  assert.equal(page.find('#switched-comments .comment-text').title, 'You switched.');
  assert.equal(page.find('#deleted-comments .comment-text').title, '1 comment deleted.\na.ts-1');
});

test('the lines about comments copy, delete and undo, once for a double click', (t) => {
  const page = openPage(t);
  page.receive(allComments);
  page.takeSent();
  page.click('#review-comments [title="Copy Path for Your Agent"]');
  page.click('#review-comments [title="Delete All"]');
  page.click('#review-comments [title="Delete All"]', 2);
  page.click('#switched-comments button');
  page.click('#deleted-comments button', 0);
  page.click('#deleted-comments button', 2);
  page.click('#deleted-comments button:last-child');
  assert.deepEqual(page.takeSent(), [
    { type: 'copyCommentsPath' },
    { type: 'deleteAll' },
    { type: 'dismissSwitch' },
    { type: 'undoDelete' },
    { type: 'dismissDeleted' },
  ]);
});

test('without comments, the path can be copied but there is nothing to delete', (t) => {
  const page = openPage(t);
  page.receive({ ...noComments, review: { text: '0 comments', isEmpty: true, hasUnresolved: false } });
  assert.equal(page.find('#review-comments').hidden, false);
  assert.equal(page.find('#review-comments [title="Delete All"]').hidden, true);
  assert.equal(page.find('#review-comments [title="Copy Path for Your Agent"]').hidden, false);
  page.receive(allComments);
  assert.equal(page.find('#review-comments [title="Delete All"]').hidden, false);
});

test('the focus goes to Undo when its button disappears, but is not taken from elsewhere', (t) => {
  const page = openPage(t);
  const withoutReview = { ...allComments, review: { text: '0 comments', isEmpty: true, hasUnresolved: false } };
  page.receive(allComments);
  page.find('#mode').focus();
  page.receive(withoutReview);
  assert.equal(page.document.activeElement, page.find('#mode'));

  page.receive(allComments);
  page.find('#review-comments [title="Delete All"]').focus();
  page.receive(withoutReview);
  assert.equal(page.document.activeElement, page.find('#deleted-comments button'));
});

test('names the comment files that cannot be read, and opens them', (t) => {
  const page = openPage(t);
  page.takeSent();
  const unreadable = ['a.ts-1.md', 'b.ts-2.md'].map((name) => ({ path: `comments/${name}`, name, canOpen: true }));
  page.receive({ ...noComments, unreadable });
  assert.equal(page.find('#unreadable-comments').textContent, '⚠ Could not read a.ts-1.md, b.ts-2.md');
  page.click('#unreadable-comments button:last-child');
  assert.deepEqual(page.takeSent(), [{ type: 'openUnreadableComment', path: 'comments/b.ts-2.md' }]);

  page.receive({ ...noComments, unreadable: [{ path: 'comments', name: 'comments', canOpen: false }] });
  assert.equal(page.document.querySelector('#unreadable-comments button'), null);
});

const thread = (id, properties) =>
  ({ id, title: `About ${id}`, path: 'a.txt', line: 3, resolved: false, outdated: false, lastAuthor: 'You', ...properties });
const threadRow = (id) => `.thread-row[data-thread-id="${id}"]`;

/** Shows two files with comments, one in a closed folder, and a comment on another file. */
function openThreads(t, threads = [thread('one', { lastAuthor: 'Agent' }), thread('done', { resolved: true })]) {
  const page = openPage(t, { collapsedKeys: ['directory:src'] });
  const show = (first) => page.receive({
    type: 'nodes',
    nodes: [directory('', file('a.txt', { threads: first }), directory('src', file('src/b.txt', { threads: [thread('two')] })))],
    otherThreads: [thread('three', { path: 'lib/c.txt', outdated: true })],
  });
  show(threads);
  page.receive(allComments);
  page.takeSent();
  return { page, show, selected: () => page.document.querySelector('.selected')?.dataset.treeKey };
}

test('shows each comment below its file, and those on other files at the end', (t) => {
  const { page } = openThreads(t);
  const rows = [...page.document.querySelectorAll('.file-row, .thread-row')]
    .map((element) => element.querySelector('.file-name, .thread-title').textContent);
  assert.deepEqual(rows, ['a.txt', 'About one', 'About done', 'b.txt', 'About two', 'About three']);
  assert.equal(page.document.querySelector(`${threadRow('one')} .thread-place`), null);
  assert.equal(page.find(`#other-threads ${threadRow('three')} .thread-place`).textContent, 'c.txt:3');
  assert.equal(page.find(`${threadRow('three')} .thread`).title, 'About three\nlib/c.txt:3\nLast comment: You, Outdated');
  assert.equal(page.find(`${threadRow('one')} .thread`).title, 'About one\na.txt:3\nLast comment: Agent');
  const author = (id) => page.document.querySelector(`${threadRow(id)} .author-icon`)?.dataset.author;
  assert.deepEqual(['one', 'two', 'done'].map(author), ['Agent', 'You', undefined]);
  assert.ok(page.find(`${threadRow('done')} .thread .codicon-check`));
});

test('a comment opens with a click, and has buttons to copy, resolve and delete', (t) => {
  const { page, selected } = openThreads(t);
  page.click(`${threadRow('one')} .thread`);
  assert.equal(selected(), 'thread:one');
  page.click(`${threadRow('one')} .thread`, 2);
  for (const action of ['copy', 'resolve', 'delete']) {
    page.click(`${threadRow('one')} [data-action="${action}"]`);
    page.click(`${threadRow('one')} [data-action="${action}"]`, 2);
  }
  assert.equal(page.find(`${threadRow('done')} [data-action="resolve"]`).title, 'Reopen');
  page.click(`${threadRow('done')} [data-action="resolve"]`);
  assert.deepEqual(page.takeSent(), [
    { type: 'openThread', id: 'one', pinned: false },
    { type: 'openThread', id: 'one', pinned: true },
    { type: 'copyThreadPath', id: 'one' },
    { type: 'resolveThread', id: 'one', resolved: true },
    { type: 'deleteThread', id: 'one' },
    { type: 'resolveThread', id: 'done', resolved: false },
  ]);
});

test('next and previous go through the comments that are not resolved, also in closed folders', (t) => {
  const { page } = openThreads(t);
  const go = (title) => {
    page.click(`#review-comments [title="${title} Comment"]`);
    return page.takeSent().map(({ type, id }) => `${type} ${id}`).join();
  };
  const folder = page.find(summary('src')).parentElement;
  assert.equal(folder.open, false);
  assert.equal(go('Next'), 'openThread one');
  assert.equal(go('Next'), 'openThread two');
  assert.equal(folder.open, true);
  assert.equal(go('Next'), 'openThread three');
  assert.equal(go('Next'), 'openThread one', 'starts again after the last one');
  assert.equal(go('Previous'), 'openThread three');
  assert.equal(go('Previous'), 'openThread two');

  // Starts at the row that is selected, whatever it is.
  page.click(`${row('src/b.txt')} .file`);
  page.takeSent();
  assert.equal(go('Previous'), 'openThread one');

  page.receive({ ...allComments, review: { text: '1 comment, 1 resolved', isEmpty: false, hasUnresolved: false } });
  assert.equal(page.find('#review-comments [title="Next Comment"]').hidden, true);
});

test('after deleting or resolving a comment, the keyboard and the next comment go on from there', (t) => {
  const first = [thread('one'), thread('one-b'), thread('one-c')];
  const { page, show, selected } = openThreads(t, first);
  page.click(`${threadRow('one-b')} [data-action="resolve"]`);
  page.find(`${threadRow('one-b')} [data-action="resolve"]`).focus();
  show([first[0], { ...first[1], resolved: true }, first[2]]);
  assert.equal(page.document.activeElement.title, 'Reopen');

  page.find(`${threadRow('one-b')} [data-action="delete"]`).focus();
  show([first[0], first[2]]);
  assert.equal(selected(), 'thread:one');
  assert.equal(page.document.activeElement.closest('.thread-row').dataset.threadId, 'one');
  page.takeSent();
  page.click('#review-comments [title="Next Comment"]');
  assert.equal(page.takeSent()[0].id, 'one-c');
});
