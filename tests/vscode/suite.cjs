// Runs inside VS Code. The tests build on each other, in this order.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { choose, openCommentBox, runSteps, submitComment, user, waitFor, waitForComment } = require('./client.cjs');

const extensionId = 'kristofverbiest.review-git-changes';
const row = `view.querySelector('.file-row[data-tree-key$="src/a.txt"]')`;

const threadRow = `view.querySelector('.thread-row')`;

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

  async 'a click on an image shows both sides, and an empty one when it is deleted'() {
    const getWidth = (file) => readFileSync(path.join(__dirname, '..', '..', file)).readUInt32BE(16);
    const oldWidth = getWidth('media/icon.png');
    for (const [name, widths] of [
      ['edited.png', [oldWidth, getWidth('docs/images/groups.png')]],
      ['deleted.png', [oldWidth, 1]],
    ]) {
      const open = () => user('evaluateInView', `view.querySelector('.file-row[data-tree-key$="src/${name}"] .file').click() ?? true`);
      await open();
      let openedAt = Date.now();
      await waitFor(`${name} is shown`, async () => {
        if (vscode.window.tabGroups.activeTabGroup.activeTab?.label.startsWith(name)
          && (await user('getImageWidths')).join() === widths.join()) {
          return true;
        }
        // The oldest supported version sometimes leaves an image blank, until it is opened again. It is not
        // known why. It does not happen with a document of the Git extension on the before side.
        if (vscode.version.startsWith('1.100.') && Date.now() - openedAt > 4000) {
          console.log(`  ${name} stayed blank, so it is opened again`);
          await vscode.commands.executeCommand('workbench.action.closeAllEditors');
          await open();
          openedAt = Date.now();
        }
        return false;
      });
    }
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

  async 'Enter adds a line to a comment, and Ctrl+Enter submits it'() {
    await openCommentBox();
    await user('typeText', 'First');
    await user('pressEnter');
    await user('typeText', 'Second');
    await waitForComment('First\nSecond');
    await submitComment();
    const file = await waitFor('the comment is stored', findCommentFile);
    assert.match(readFileSync(file, 'utf8'), /^File: src\/a\.txt:2\n[^]*\n## You\n\nFirst\nSecond\n\n## Agent\n/);
    await waitFor('the comment is below its file', () =>
      user('evaluateInView', `${threadRow}?.querySelector('.thread-title').textContent === 'First'`));
  },

  async 'a reply that is written in the file of a comment appears in the diff'() {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = findCommentFile();
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('.review-git-changes'), false);

    // Two paragraphs with a list and code show that it is drawn as Markdown.
    writeFileSync(file, readFileSync(file, 'utf8').replace(/<!--.*-->/, 'Because of `this`:\n\n- one\n- two'));
    const comments = `[...document.querySelectorAll('.review-widget .review-comment')]`;
    await waitFor('the reply is shown as Markdown', () => user('evaluateInWindow', `
      ${comments}.length === 2 && ${comments}[1].querySelectorAll('.comment-body li').length === 2
        && ${comments}[1].querySelector('.comment-body code')?.textContent === 'this'`));

    // Both authors have their own icon, which is loaded in the diff and in the view.
    await waitFor('the icons are shown', () => user('evaluateInWindow', `[...document.querySelectorAll('.review-widget .review-comment img.avatar')]
      .map((image) => image.naturalWidth > 0 && image.src.match(/author-(\\w+)/)?.[1]).join() === 'you,agent'`));
    await waitFor('the view shows who wrote last', () => user('evaluateInView', `${threadRow}.querySelector('.author-icon').dataset.author === 'Agent'`));

    // Clicking it would replace what the user has on the clipboard.
    await waitFor('the path can be copied', () => user('evaluateInWindow', `Boolean(document.querySelector('.review-widget .head .codicon-link'))`));

    await user('evaluateInWindow', `${comments}[0].querySelector('.codicon-edit').click() ?? true`);
    await waitFor('the comment can be edited', async () => (await user('getFocusedComment'))?.startsWith('First'));
    // The cursor is at the end of the comment.
    await user('typeText', ', changed');
    await user('evaluateInWindow', `[...document.querySelectorAll('.review-widget .edit-container .monaco-button')].find((button) => button.textContent === 'Save').click() ?? true`);
    await waitFor('the change is stored', () => readFileSync(file, 'utf8').includes('Second, changed'));
    assert.match(readFileSync(file, 'utf8'), /## Agent\n\nBecause of `this`:/);
  },

  async 'the lines about comments delete them all, and undo that'() {
    const file = findCommentFile();
    const text = readFileSync(file, 'utf8');
    const line = (id) => `view.querySelector('#${id}:not([hidden])')`;
    await waitFor('the comment is counted', () => user('evaluateInView',
      `${line('review-comments')}?.querySelector('.comment-text').textContent === '1 comment'`));
    await user('evaluateInView', `${line('review-comments')}.querySelector('[title="Delete All"]').click() ?? true`);
    await waitFor('the comment is gone from the diff', async () => !findCommentFile()
      && await user('evaluateInWindow', `!document.querySelector('.review-widget .review-comment')`));

    await waitFor('it can be undone', () => user('evaluateInView', `Boolean(${line('deleted-comments')})`));
    await user('evaluateInView', `${line('deleted-comments')}.querySelector('button').click() ?? true`);
    await waitFor('the comment is back in the diff', () => user('evaluateInWindow',
      `document.querySelectorAll('.review-widget .review-comment').length === 2`));
    assert.equal(findCommentFile(), file);
    assert.equal(readFileSync(file, 'utf8'), text);
  },

  async 'a comment is resolved in the view and reopened in the diff'() {
    const click = (icon) => user('evaluateInWindow', `document.querySelector('.review-widget .head .codicon-${icon}').click() ?? true`);
    const isShown = `(document.querySelector('.review-widget .review-comment')?.getBoundingClientRect().height > 0)`;
    await user('evaluateInView', `${threadRow}.querySelector('[data-action="resolve"]').click() ?? true`);
    await waitFor('the view says that it is resolved', () => user('evaluateInView',
      `${threadRow}.dataset.resolved === 'true' && view.querySelector('#review-comments .comment-text').textContent === '1 comment, 1 resolved'`));
    assert.match(readFileSync(findCommentFile(), 'utf8'), /^Status: resolved$/m);
    await waitFor('it is closed in the diff', async () => !await user('evaluateInWindow', isShown));

    await user('evaluateInView', `${threadRow}.querySelector('.thread').click() ?? true`);
    await waitFor('it is open again', () => user('evaluateInWindow', isShown));
    await waitFor('it can be reopened', () => user('evaluateInWindow', `Boolean(document.querySelector('.review-widget .head .codicon-issue-reopened'))`));
    await click('issue-reopened');
    await waitFor('it is not resolved', () => user('evaluateInView', `${threadRow}.dataset.resolved === 'false'`));
    assert.doesNotMatch(readFileSync(findCommentFile(), 'utf8'), /^Status/m);
  },

  async 'next and previous open the comments, on both sides of the diff'() {
    const folder = path.dirname(findCommentFile());
    const added = path.join(folder, 'before.md');
    writeFileSync(added, '# Old text\n\nFile: src/a.txt:3\nSide: before the change\n\n```\nthree\n```\n\n## Agent\n\nOn the old side\n');
    await waitFor('both comments are listed', () => user('evaluateInView', `view.querySelectorAll('.thread-row').length === 2`));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const go = (title) => user('evaluateInView', `view.querySelector('#review-comments [title="${title} Comment"]').click() ?? true`);
    const getEditors = () => {
      const { input } = vscode.window.tabGroups.activeTabGroup.activeTab ?? {};
      return input instanceof vscode.TabInputTextDiff && [input.original, input.modified].map((uri) =>
        vscode.window.visibleTextEditors.find(({ document }) => document.uri.toString() === uri.toString()));
    };
    await user('evaluateInView', `${threadRow}.querySelector('.thread').click() ?? true`);
    await waitFor('the first comment is open', () => getEditors()?.[1]?.selection.active.line === 1);
    await go('Next');
    await waitFor('the comment on the old side is open', () => getEditors()?.[0]?.selection.active.line === 2);
    await waitFor('its title is shown', () => user('evaluateInWindow',
      `[...document.querySelectorAll('.review-widget .head')].some((head) => head.textContent.includes('Old text'))`));
    await go('Previous');
    await waitFor('the first comment is open again', () => getEditors()?.[1]?.selection.active.line === 1);
    rmSync(added);
    await waitFor('one comment is left', () => user('evaluateInView', `view.querySelectorAll('.thread-row').length === 1`));
  },

  async 'the Comments panel lists comments of files that are not open'() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('workbench.action.focusCommentsPanel');
    await waitFor('the panel has the focus', () => user('evaluateInWindow', `Boolean(document.activeElement.closest('.comments-panel'))`));
    const comment = `[...document.querySelectorAll('.comments-panel .monaco-list-row')].find((row) => row.textContent.includes('First'))`;
    await waitFor('the comment is listed', () => user('evaluateInWindow', `Boolean(${comment})`));

    await user('evaluateInWindow', `(() => {
      const row = ${comment};
      const { x, y } = row.getBoundingClientRect();
      for (const type of ['mousedown', 'mouseup', 'click']) {
        row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: x + 60, clientY: y + 8, view: window }));
      }
      return true;
    })()`);
    await waitFor('the file is open with the comment', async () =>
      vscode.window.activeTextEditor?.document.uri.fsPath.endsWith('a.txt')
        && await user('evaluateInWindow', `document.querySelectorAll('.review-widget .review-comment').length === 2`));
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

    const file = path.join(root, '.review-git-changes', 'views', 'Custom view.jsonc');
    await waitFor('the file is open', () =>
      path.relative(vscode.window.activeTextEditor?.document.uri.fsPath ?? '', file) === '');
    assert.match(readFileSync(file, 'utf8'), /Specs/);
    await waitFor('the groups are shown', async () => await groups() === 'Specs,Domain model,Generated code,Other');

    writeFileSync(file, '{ "groups": [{ "name": "Source", "include": ["src/**"] }] }');
    await waitFor('the groups follow the file', async () => await groups() === 'Source');
  },

  async 'the count of comments follows files that are added and deleted outside VS Code'() {
    const source = findCommentFile();
    const text = readFileSync(source, 'utf8');
    const folder = path.dirname(source);
    const shows = (count) => () => user('evaluateInView',
      `view.querySelector('#review-comments .comment-text').textContent.startsWith('${count}')`);
    writeFileSync(path.join(folder, 'a.txt-3.md'), '# Third line\n\nFile: src/a.txt:3\n\n```\nthree\n```\n\n## Agent\n\nWritten by an agent\n');
    await waitFor('the comment of an agent is counted', shows('2 comments'));
    await waitFor('the comment of an agent is in the panel', () => user('evaluateInWindow',
      `[...document.querySelectorAll('.comments-panel .monaco-list-row')].some((row) => row.textContent.includes('Written by an agent') && row.textContent.includes('[Ln 3]'))`));

    // Deleting the folder is noticed too.
    rmSync(folder, { recursive: true });
    await waitFor('nothing is said about comments', () => user('evaluateInView', `view.querySelector('#review-comments').hidden`));
    mkdirSync(folder, { recursive: true });
    writeFileSync(source, text);
    await waitFor('the first comment is counted again', shows('1 comment'));
  },

  async 'copying the path of the comments says in the view what to do with it'() {
    const clipboard = await vscode.env.clipboard.readText();
    try {
      await vscode.commands.executeCommand('reviewGitChanges.copyCommentsPath');
      await waitFor('the message is shown', () => user('evaluateInView', `view.querySelector('#copied-path:not([hidden])')?.textContent.includes('Paste it')`));
    } finally {
      await vscode.env.clipboard.writeText(clipboard);
    }
    await user('evaluateInView', `view.querySelector('#copied-path button').click() ?? true`);
    await waitFor('the message is gone', () => user('evaluateInView', `view.querySelector('#copied-path').hidden`));
  },

  async 'the Get Started page opens, with its steps and pictures'() {
    await vscode.commands.executeCommand('reviewGitChanges.getStarted');
    const page = `document.querySelector('.gettingStartedContainer')`;
    await waitFor('the steps are shown', () => user('evaluateInWindow',
      `${page}?.querySelectorAll('.getting-started-step').length === 5 && ${page}.textContent.includes('Work with an AI agent')`));
    await waitFor('the picture is shown', () => user('evaluateInWindow',
      `[...${page}.querySelectorAll('.getting-started-media img')].some((image) => image.naturalWidth > 0)`));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  },

  async 'the review follows a checkout'() {
    const shows = (name) => () => user('evaluateInView', `(() => {
      const [label, active] = view.querySelector('#target-branch').children;
      return label.textContent === '${name}' && !active.hidden;
    })()`);
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true });
    const checkOut = async (...args) => {
      git('switch', '-q', ...args);
      // The Git extension only notices this by itself while the window really has the focus.
      await vscode.commands.executeCommand('git.refresh');
    };
    await choose('mode', 'branch');
    await waitFor('the active branch is shown', shows('main'));
    await checkOut('-c', 'another');
    await waitFor('the new branch is shown', shows('another'));
    await waitFor('the comments may be out of context', () => user('evaluateInView', `Boolean(view.querySelector('#switched-comments:not([hidden])'))`));
    await user('evaluateInView', `view.querySelector('#switched-comments button').click() ?? true`);
    await waitFor('that is dismissed', () => user('evaluateInView', `view.querySelector('#switched-comments').hidden`));
    await waitFor('the uncommitted changes are mentioned', () => user('evaluateInView', `(() => {
      const notice = view.querySelector('#workspace-notice');
      return !notice.hidden && notice.textContent.includes('Uncommitted') && !notice.querySelector('button').hidden;
    })()`));
    await user('evaluateInView', `view.querySelector('#workspace-notice button').click() ?? true`);
    await waitFor('the local changes are shown', () => user('evaluateInView', `view.querySelector('#mode').value === 'local' && Boolean(${row})`));
    await choose('mode', 'branch');
    await waitFor('the new branch is shown again', shows('another'));
    await checkOut('main');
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
    assert.match(await user('evaluateInView', `view.querySelector('#workspace-notice').innerText`), /not on this branch/);

    await user('evaluateInView', `${published}.querySelector('.file').click()`);
    const input = await waitFor('the diff is open', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return active instanceof vscode.TabInputTextDiff && active.modified.path.endsWith('published.txt') && active;
    });
    assert.equal((await vscode.workspace.openTextDocument(input.modified)).getText(), 'published\n');
  },
};

/** Returns the path of the only comment, or undefined when there is none yet. */
function findCommentFile() {
  const folder = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.review-git-changes', 'comments');
  const name = existsSync(folder) && readdirSync(folder).find((file) => /-\d+\.md$/.test(file));
  return name ? path.join(folder, name) : undefined;
}

/** Called by VS Code. */
module.exports = { run: () => runSteps(tests) };
