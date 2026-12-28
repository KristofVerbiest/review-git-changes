// Runs inside VS Code. The tests build on each other, in this order.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { choose, openCommentBox, runSteps, user, waitFor, waitForComment } = require('./client.cjs');

const extensionId = 'kristofverbiest.review-git-changes';
const row = `view.querySelector('.file-row[data-tree-key$="src/a.txt"]')`;

const tests = {
  async 'the extension starts'() {
    const extension = vscode.extensions.getExtension(extensionId);
    assert.ok(extension, 'The extension is not installed.');
    await extension.activate();
  },

  async 'the view shows the changed file'() {
    await vscode.commands.executeCommand('reviewGitChanges.changes.focus');
    await waitFor('the file is listed', () => user('evaluateInView', `Boolean(${row})`));
    assert.equal(await user('evaluateInView', `${row}.querySelector('.file-name').textContent`), 'a.txt');
    // Shows that the styles are loaded.
    assert.equal(await user('evaluateInView', `view.defaultView.getComputedStyle(${row}).display`), 'flex');
    assert.match(
      await user('evaluateInView', `view.defaultView.getComputedStyle(view.querySelector('.codicon'), '::before').fontFamily`),
      /codicon/,
    );
  },

  async 'a click opens the diff'() {
    await user('evaluateInView', `${row}.querySelector('.file').click()`);
    const input = await waitFor('the diff is open', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return active instanceof vscode.TabInputTextDiff && active;
    });
    assert.equal((await vscode.workspace.openTextDocument(input.original)).getText(), 'one\ntwo\nthree\n');
    assert.equal((await vscode.workspace.openTextDocument(input.modified)).getText(), 'one\nchanged\nthree\n');
  },

  async 'Shift+Enter adds a line to a comment, and Enter submits it'() {
    await openCommentBox();
    await user('typeText', 'First');
    await user('pressEnter', { shift: true });
    await user('typeText', 'Second');
    await waitForComment('First\nSecond');
    await user('pressEnter');
    const [thread] = await waitFor('the comment is stored', async () => {
      const { threads } = await getComments();
      return threads.length > 0 && threads;
    });
    assert.equal(thread.path, 'src/a.txt');
    // The comment box uses the line endings of the system.
    assert.deepEqual(thread.comments.map(({ body }) => body.replaceAll('\r\n', '\n')), ['First\nSecond']);
    await waitFor('the comment is counted in the view', () =>
      user('evaluateInView', `Boolean(${row}.querySelector('.comment-count.unresolved'))`));
  },

  async 'Enter does not submit the comments of other extensions'() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const controller = vscode.comments.createCommentController('other-extension', 'Other');
    try {
      controller.commentingRangeProvider = {
        provideCommentingRanges: (document) => [new vscode.Range(0, 0, document.lineCount - 1, 0)],
      };
      const [folder] = vscode.workspace.workspaceFolders;
      // This extension does not offer comments in a file outside the review.
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder.uri.fsPath, 'unchanged.txt')));
      await openCommentBox();
      await user('typeText', 'First');
      await user('pressEnter');
      await user('typeText', 'Second');
      await waitForComment('First\nSecond');
    } finally {
      controller.dispose();
    }
  },

  async 'a new view config is opened, and its groups follow the file, also when Git ignores it'() {
    const [folder] = vscode.workspace.workspaceFolders;
    const root = folder.uri.fsPath;
    const groups = () => user('evaluateInView', `[...view.querySelectorAll('.group .directory-label')].map((label) => label.textContent).join()`);
    appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\n.review-git-changes/\n');

    const isMenuOpen = () => user('evaluateInView', `!view.querySelector('#view-config-menu').hidden`);
    await user('clickTitleIcon', 'Select View Config');
    await waitFor('the menu is open', isMenuOpen);
    await user('clickTitleIcon', 'Select View Config');
    await waitFor('the menu is closed', async () => !await isMenuOpen());
    // A second click must not close the menu and open it again.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(await isMenuOpen(), false);
    await user('clickTitleIcon', 'Select View Config');
    await waitFor('the menu is open again', isMenuOpen);
    await user('evaluateInView', `view.querySelector('#view-config-menu .menu-row:last-child button').click()`);
    await waitFor('a name is proposed', async () => await user('getQuickInput') === 'Custom view');
    await user('pressEnter');

    const file = path.join(root, '.review-git-changes', 'Custom view.jsonc');
    await waitFor('the file is open', () =>
      path.relative(vscode.window.activeTextEditor?.document.uri.fsPath ?? '', file) === '');
    assert.match(readFileSync(file, 'utf8'), /Specs/);
    await waitFor('the groups are shown', async () => await groups() === 'Specs,Domain model,Generated code,Other');

    writeFileSync(file, '{ "groups": [{ "name": "Source", "include": ["src/**"] }] }');
    await waitFor('the groups follow the file', async () => await groups() === 'Source');
  },

  async 'the review follows a checkout'() {
    const shows = (name) => () => user('evaluateInView', `(() => {
      const [label, active] = view.querySelector('#target-branch').children;
      return label.textContent === '${name}' && !active.hidden;
    })()`);
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true });
    await choose('mode', 'branch');
    await waitFor('the active branch is shown', shows('main'));
    git('switch', '-q', '-c', 'another');
    await waitFor('the new branch is shown', shows('another'));
    await waitFor('the uncommitted changes are mentioned', () => user('evaluateInView', `(() => {
      const notice = view.querySelector('#workspace-notice');
      return !notice.hidden && notice.textContent.includes('uncommitted') && !notice.querySelector('button').hidden;
    })()`));
    await user('evaluateInView', `view.querySelector('#workspace-notice button').click() ?? true`);
    await waitFor('the local changes are shown', () => user('evaluateInView', `view.querySelector('#mode').value === 'local' && Boolean(${row})`));
    await choose('mode', 'branch');
    await waitFor('the new branch is shown again', shows('another'));
    git('switch', '-q', 'main');
    await waitFor('the first branch is shown again', shows('main'));
    git('branch', '-q', '-D', 'another');
  },

  async 'a remote branch is fetched, picked and reviewed without checking it out'() {
    const published = `view.querySelector('.file-row[data-tree-key$="src/published.txt"]')`;

    await choose('mode', 'branch');
    await waitFor('the branch is shown', () => user('evaluateInView', `view.querySelector('#target-branch span').textContent === 'main'`));
    await user('evaluateInView', `view.querySelector('#target-branch').click() ?? true`);
    const remoteBranch = `view.querySelector('.branch-row[title^="origin/feature"]')`;
    await waitFor('the branch is fetched and listed', () => user('evaluateInView', `Boolean(${remoteBranch})`));
    // The list lies over the files, inside the view. Its rows can be scrolled when the view is short.
    assert.equal(await user('evaluateInView', `(() => {
      const list = view.querySelector('#branch-list');
      list.scrollTop = list.scrollHeight;
      const box = ${remoteBranch}.getBoundingClientRect();
      const top = view.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.left >= 0 && box.right <= view.defaultView.innerWidth && ${remoteBranch}.contains(top);
    })()`), true);
    await user('evaluateInView', `${remoteBranch}.click()`);
    await waitFor('the new file is listed', () => user('evaluateInView', `Boolean(${published})`));
    assert.equal(
      await user('evaluateInView', `view.querySelector('#target-branch span').textContent`),
      'origin/feature',
    );
    assert.match(await user('evaluateInView', `view.querySelector('#workspace-notice').innerText`), /on main, not on this branch/);

    await user('evaluateInView', `${published}.querySelector('.file').click()`);
    const input = await waitFor('the diff is open', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return active instanceof vscode.TabInputTextDiff && active.modified.path.endsWith('published.txt') && active;
    });
    assert.equal((await vscode.workspace.openTextDocument(input.modified)).getText(), 'published\n');
  },
};

async function getComments() {
  const { content } = await vscode.lm.invokeTool(
    'review-git-changes_get_review_comments',
    { input: {}, toolInvocationToken: undefined },
  );
  return JSON.parse(content[0].value);
}

/** Called by VS Code. */
module.exports = { run: () => runSteps(tests) };
