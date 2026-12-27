const assert = require('node:assert/strict');
const test = require('node:test');
const { openPage } = require('./helpers/webviewPage.cjs');

const controls = {
  type: 'controls',
  mode: 'local',
  branches: ['feature', 'main'],
  targetBranch: 'feature',
  base: { ref: 'refs/remotes/origin/main', name: 'origin/main' },
  commits: [{ revision: '2222222222', subject: 'Two' }, { revision: '1111111111', subject: 'One' }],
  hasMoreCommits: true,
  selectedCommit: '2222222222',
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
    unresolvedComments: 0,
    resolvedComments: 0,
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
  page.receive({ type: 'nodes', nodes });
  page.takeSent();
  return page;
}

test('asks for the review when it starts', (t) => {
  assert.deepEqual(openPage(t).takeSent(), [{ type: 'ready' }]);
});

test('only shows the controls of the chosen mode', (t) => {
  const page = openPage(t);
  const visible = () => ['target-branch', 'branch-base', 'commit']
    .filter((id) => !page.find(`#${id}`).hidden);

  page.receive(controls);
  assert.deepEqual(visible(), []);
  page.receive({ ...controls, mode: 'branch' });
  assert.deepEqual(visible(), ['target-branch', 'branch-base']);
  assert.equal(page.find('#target-branch').value, 'feature');
  assert.equal(page.find('#base-name').textContent, 'vs origin/main');
  page.receive({ ...controls, mode: 'commit' });
  assert.deepEqual(visible(), ['commit']);
  assert.equal(page.find('#commit').value, '2222222222');
});

test('reports what is chosen', (t) => {
  const page = openPage(t);
  page.receive(controls);
  page.takeSent();

  page.choose('#mode', 'branch');
  assert.equal(page.find('#target-branch').hidden, false);
  page.choose('#target-branch', 'main');
  page.click('#change-base');
  page.choose('#commit', '1111111111');
  assert.deepEqual(page.takeSent(), [
    { type: 'mode', mode: 'branch' },
    { type: 'target', targetBranch: 'main', commit: '2222222222' },
    { type: 'listBranches', purpose: 'base', signIn: false },
    { type: 'target', targetBranch: 'main', commit: '1111111111' },
  ]);
});

test('the list of branches opens the remote ones, and shows the one that is chosen', (t) => {
  const page = openPage(t);
  const select = () => page.find('#target-branch');
  const labels = () => [...select().options].map(({ textContent }) => textContent);
  page.receive({ ...controls, mode: 'branch' });
  page.takeSent();
  assert.deepEqual(labels(), ['feature', 'main', 'Remote branch…']);

  page.choose('#target-branch', select().options[2].value);
  assert.deepEqual(page.takeSent(), [{ type: 'listBranches', purpose: 'review', signIn: false }]);
  assert.equal(page.find('#branch-picker').hidden, false);
  assert.equal(select().value, 'feature');

  const targetBranch = 'refs/remotes/origin/feature';
  page.receive({ ...controls, mode: 'branch', targetBranch, remoteBranchName: 'origin/feature' });
  assert.equal(select().value, targetBranch);
  assert.deepEqual(labels(), ['feature', 'main', 'origin/feature', 'Remote branch…']);
});

/** Opens the list of remote branches, and returns what a test needs to use it. */
function openRemoteBranches(t, branches) {
  const page = openPage(t);
  const search = page.find('#branch-search');
  const list = {
    page,
    search,
    isOpen: () => !page.find('#branch-picker').hidden,
    names: () => [...page.document.querySelectorAll('.branch-row')].map((row) => row.firstChild.textContent),
    active: () => page.document.querySelector('.branch-row[aria-selected="true"]')?.title,
    status: () => (page.find('#branch-status').hidden ? '' : page.find('#branch-status span').textContent),
    receive: (items, properties) => page.receive({ type: 'branchList', purpose: 'review', branches: items, fetching: false, ...properties }),
    type: (text) => {
      search.value = text;
      search.dispatchEvent(new page.window.Event('input', { bubbles: true }));
    },
    press: (key) => page.document.activeElement.dispatchEvent(
      new page.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    ),
  };
  page.receive({ ...controls, mode: 'branch' });
  page.choose('#target-branch', page.find('#target-branch').options[2].value);
  list.receive(branches);
  page.takeSent();
  return list;
}

const remoteBranch = (name, lastAuthor = 'Ann') =>
  ({ ref: `refs/remotes/${name}`, name, lastAuthor, lastCommitAge: '2 days ago' });
const someBranches = [remoteBranch('origin/login'), remoteBranch('origin/fix', 'Bob'), remoteBranch('origin/logout', 'Bob')];

test('remote branches are searched by name and author, and chosen with the keyboard', (t) => {
  const { page, search, isOpen, names, active, status, type, press } = openRemoteBranches(t, someBranches);
  assert.equal(page.document.activeElement, search);
  assert.deepEqual(names(), ['origin/login', 'origin/fix', 'origin/logout']);
  assert.equal(status(), '');

  type('bob LOG');
  assert.deepEqual(names(), ['origin/logout']);
  type('missing');
  assert.equal(status(), 'No matching branches.');
  press('Enter');
  assert.deepEqual(page.takeSent(), []);

  type('');
  assert.equal(active(), 'origin/login');
  press('ArrowUp');
  assert.equal(active(), 'origin/logout');
  press('ArrowUp');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'target', targetBranch: 'refs/remotes/origin/fix' }]);
  assert.equal(isOpen(), false);
});

test('a remote branch is chosen with a click', (t) => {
  const { page, isOpen } = openRemoteBranches(t, someBranches);
  page.click('.branch-row[title="origin/fix"] div');
  assert.deepEqual(page.takeSent(), [{ type: 'target', targetBranch: 'refs/remotes/origin/fix' }]);
  assert.equal(isOpen(), false);
});

test('fetched branches are added without losing the search or the active row', (t) => {
  const { search, names, active, status, receive, type, press } = openRemoteBranches(t, someBranches);
  receive(someBranches, { fetching: true });
  assert.equal(status(), 'Fetching…');
  type('origin/log');
  press('ArrowDown');
  receive([remoteBranch('origin/log-new'), ...someBranches]);
  assert.equal(search.value, 'origin/log');
  assert.deepEqual(names(), ['origin/log-new', 'origin/login', 'origin/logout']);
  assert.equal(active(), 'origin/logout');
  assert.equal(status(), '');
});

test('the list of remote branches closes with Escape, and when the focus goes elsewhere', (t) => {
  const { page, isOpen, press } = openRemoteBranches(t, someBranches);
  press('Escape');
  assert.equal(isOpen(), false);
  assert.equal(page.document.activeElement, page.find('#target-branch'));

  page.choose('#target-branch', page.find('#target-branch').options[2].value);
  assert.equal(isOpen(), true);
  page.find('#mode').focus();
  assert.equal(isOpen(), false);
});

test('the base is chosen in the same list, which also has an automatic choice', (t) => {
  const { page, names, active, status, receive, type, press, isOpen } = openRemoteBranches(t, someBranches);
  press('Escape');
  page.click('#change-base');
  assert.deepEqual(page.takeSent(), [{ type: 'listBranches', purpose: 'base', signIn: false }]);
  // The other list is not shown, also when it still arrives.
  receive([remoteBranch('origin/late')]);
  assert.deepEqual(names(), ['Automatic']);
  assert.equal(status(), 'Fetching…');

  receive([remoteBranch('origin/main'), ...someBranches], { purpose: 'base' });
  assert.deepEqual(names().slice(0, 2), ['Automatic', 'origin/main']);
  assert.equal(page.find('.branch-row[title="origin/main"]').lastChild.textContent, 'Current, Ann, 2 days ago');
  assert.equal(active(), 'Automatic');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'chooseBase', ref: undefined }]);
  assert.equal(isOpen(), false);
  assert.equal(page.document.activeElement, page.find('#change-base'));

  page.click('#change-base');
  page.takeSent();
  type('fix');
  press('Enter');
  assert.deepEqual(page.takeSent(), [{ type: 'chooseBase', ref: 'refs/remotes/origin/fix' }]);
});

test('fetching remote branches can be tried again, and stays open while signing in', (t) => {
  const { page, search, isOpen, status, receive } = openRemoteBranches(t, someBranches);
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

test('only draws the first remote branches when there are many', (t) => {
  const many = Array.from({ length: 150 }, (_, index) => remoteBranch(`origin/${index}`));
  const { names, status, type } = openRemoteBranches(t, many);
  assert.equal(names().length, 100);
  assert.equal(status(), 'First 100 of 150. Search to find others.');
  type('149');
  assert.deepEqual(names(), ['origin/149']);
});

test('a remote branch can be chosen when there are no local ones', (t) => {
  const page = openPage(t);
  page.receive({ ...controls, mode: 'branch', branches: [], targetBranch: undefined });
  assert.equal(page.find('#target-branch').value, '');
  assert.equal(page.find('#target-branch').options.length, 2);
});

test('loading more commits keeps the selected one', (t) => {
  const page = openPage(t);
  page.receive({ ...controls, mode: 'commit' });
  page.takeSent();

  page.choose('#commit', 'more');
  assert.deepEqual(page.takeSent(), [{ type: 'moreCommits' }]);
  assert.equal(page.find('#commit').value, '2222222222');

  page.receive({ ...controls, mode: 'commit', hasMoreCommits: false });
  assert.equal(page.document.querySelector('#commit option[value="more"]'), null);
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
    page.receive({ type: 'nodes', nodes });
    assert.notEqual(page.find(selector), before);
    assert.equal(page.document.activeElement, page.find(selector), selector);
  }
});

test('shows the status, staging state, lines and comments of a file', (t) => {
  const page = openTree(t, [directory(
    '',
    file('a.txt', { status: 'added', stagingState: 'untracked', addedLines: 3, removedLines: 0 }),
    file('b.txt', { stagingState: 'staged', showStagingState: true, removedLines: 2, unresolvedComments: 1, resolvedComments: 2 }),
  )]);
  const text = (selector) => [...page.document.querySelectorAll(selector)].map((element) => element.textContent);

  assert.deepEqual(text(`${row('a.txt')} .status`), ['U']);
  assert.deepEqual(text(`${row('a.txt')} .line-count`), ['↑ 3']);
  assert.deepEqual(text(`${row('a.txt')} .staging-badge, ${row('a.txt')} .comment-count`), []);
  assert.deepEqual(text(`${row('b.txt')} .status`), ['M']);
  assert.deepEqual(text(`${row('b.txt')} .line-count`), ['↓ 2']);
  assert.deepEqual(text(`${row('b.txt')} .staging-badge`), ['staged']);
  assert.deepEqual(text(`${row('b.txt')} .comment-count.unresolved`), ['1']);
  assert.deepEqual(text(`${row('b.txt')} .comment-count.resolved`), ['2']);
});

test('shows names as text, not as HTML', (t) => {
  const label = '<img src=x>.txt';
  const page = openTree(t, [directory('', file('a.txt', { label }))]);
  assert.equal(page.find(`${row('a.txt')} .file-name`).textContent, label);
  assert.equal(page.document.querySelector('#tree img'), null);
});

test('files with only comments cannot be ticked', (t) => {
  const page = openTree(t, [{ kind: 'comments', id: 'comments', label: 'Open comments', children: [file('a.txt', { status: 'unchanged' })] }]);
  assert.equal(page.document.querySelector('.review-checkbox'), null);
  page.click('summary[data-tree-key="comments"] .directory-label');
  assert.deepEqual(page.takeSent(), []);
  page.click(`${row('a.txt')} .file`);
  assert.deepEqual(page.takeSent(), [{ type: 'open', id: 'file:a.txt', pinned: false }]);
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
