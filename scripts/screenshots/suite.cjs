// Runs inside VS Code. The pictures build on each other, in this order.
const path = require('node:path');
const vscode = require('vscode');
const { choose, openCommentBox, runSteps, user, waitFor, waitForComment } = require('../../tests/vscode/client.cjs');

const images = path.join(__dirname, '..', '..', 'docs', 'images');
const comment = 'Check that the percentage is between 0 and 100.';

const pictures = {
  async 'open-view.png'(file) {
    await user('resizeWindow', 1433, 800, 1.5);
    // It blinks, also in the comment box, which ignores the setting for that.
    await user('evaluateInWindow', `document.head.append(Object.assign(document.createElement('style'), {
      textContent: '.monaco-editor .cursor { display: none !important; }',
    }))`);
    await vscode.commands.executeCommand('reviewGitChanges.changes.focus');
    await waitForFile('shipping.ts');
    await collapseOtherViews();
    const { side, view } = await getBoxes();
    await user('capture', file, { x: 0, y: side.y, width: side.x + side.width, height: view.y + view.height - side.y });
  },

  async 'choose-review.png'(file) {
    await choose('mode', 'branch');
    await waitForFile('cart.ts');
    await captureView(file);
  },

  async 'open-diff.png'(file) {
    await user('evaluateInView', `${row('cart.ts')}.querySelector('.file').click() ?? true`);
    await waitFor('the diff is shown', () => user('evaluateInWindow',
      `document.querySelectorAll('.monaco-diff-editor .line-insert').length > 0`));
    const { side } = await getBoxes();
    await user('capture', file, { x: 0, y: side.y, width: 1433, height: 460 });
  },

  async 'add-comment.png'(file) {
    const editor = vscode.window.activeTextEditor;
    const line = editor.document.getText().split('\n').findIndex((text) => text.includes('this.discount = percentage'));
    editor.selection = new vscode.Selection(line, 0, line, 0);
    await openCommentBox();
    await user('typeText', comment);
    await waitForComment(comment);
    const box = await user('evaluateInWindow', `(() => {
      const editor = document.querySelector('.monaco-diff-editor .editor.modified').getBoundingClientRect();
      const comment = document.querySelector('.review-widget').getBoundingClientRect();
      return { x: editor.x, y: editor.y, width: 514, height: comment.bottom - editor.y };
    })()`);
    await user('capture', file, box);
  },

  async 'tick-files.png'(file) {
    await user('pressEnter');
    await waitFor('the comment is counted', () =>
      user('evaluateInView', `Boolean(${row('cart.ts')}.querySelector('.comment-count'))`));
    for (const name of ['discounts.md', 'discount.ts']) {
      await tick(row(name));
    }
    await captureView(file);
  },

  async 'groups.png'(file) {
    await user('clickTitleIcon', 'Select View Config');
    const config = `[...view.querySelectorAll('#view-config-menu button')].find((button) => button.textContent === 'By impact')`;
    await waitFor('the view config is listed', () => user('evaluateInView', `Boolean(${config})`));
    await user('evaluateInView', `${config}.click() ?? true`);
    await waitFor('the groups are shown', () => user('evaluateInView', `view.querySelectorAll('.group-card').length === 4`));
    await captureView(file);
  },
};

function row(name) {
  return `view.querySelector('.file-row[data-tree-key$="/${name}"]')`;
}

function waitForFile(name) {
  return waitFor(`${name} is listed`, () => user('evaluateInView', `Boolean(${row(name)})`));
}

async function tick(element) {
  const checkbox = `${element}.querySelector('[data-check-id]')`;
  await user('evaluateInView', `${checkbox}.click() ?? true`);
  await waitFor('the file is ticked', () => user('evaluateInView', `${checkbox}.checked`));
}

function collapseOtherViews() {
  return waitFor('the other views are collapsed', () => user('evaluateInWindow', `(() => {
    const others = [...document.querySelectorAll('.sidebar .pane-header[aria-expanded="true"]')]
      .filter((header) => !header.textContent.includes('Review Git Changes'));
    others.forEach((header) => header.click());
    return others.length === 0;
  })()`));
}

async function captureView(file) {
  await user('capture', file, (await getBoxes()).view);
}

/** The position of the side bar, and of the view up to its last file. */
async function getBoxes() {
  const contentHeight = await user('evaluateInView', `view.querySelector('#tree > ul').getBoundingClientRect().bottom`);
  return user('evaluateInWindow', `(() => {
    const side = document.querySelector('.part.sidebar').getBoundingClientRect();
    const header = [...document.querySelectorAll('.pane-header')]
      .find((element) => element.textContent.includes('Review Git Changes')).getBoundingClientRect();
    return {
      side: { x: side.x, y: side.y, width: side.width, height: side.height },
      view: { x: side.x, y: header.y, width: side.width, height: header.height + ${contentHeight} + 8 },
    };
  })()`);
}

/** Called by VS Code. */
module.exports = {
  run: () => runSteps(Object.fromEntries(Object.entries(pictures).map(
    ([name, take]) => [name, () => take(path.join(images, name))],
  ))),
};
