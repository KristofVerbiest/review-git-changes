// Runs inside VS Code. Shows a made-up tree in the real view, and takes pictures of it.
const path = require('node:path');
const vscode = require('vscode');
const { collapseOtherViews, runSteps, user, waitFor } = require('../../tests/vscode/client.cjs');
const { allComments, branches, controls, copied, noComments, otherBranch, someComments, uncommitted } = require('./branches.cjs');
const { nodes, otherThreads } = require('./tree.cjs');

const folder = path.join(__dirname, '..', '..', 'out', 'preview');

const steps = {
  async 'show the made-up tree'() {
    await user('resizeWindow', 1200, 800, 2);
    await vscode.commands.executeCommand('reviewGitChanges.changes.focus');
    // From then on, the extension only sends something when the repository changes.
    await waitFor('the real tree is shown', async () => await countFiles() === 1);
    await collapseOtherViews();
    await receive({ type: 'nodes', nodes, otherThreads });
    await waitFor('the made-up tree is shown', async () => await countFiles() > 1);
  },

  async 'normal.png'() {
    await capture('normal.png');
  },

  async 'narrow.png'() {
    await setWidth('200px');
    await capture('narrow.png');
    // Its buttons are only there while it is used. A click would open the made-up comment.
    await user('evaluateInView', `view.querySelector('.thread-row').classList.add('selected') ?? true`);
    await capture('selected-comment-narrow.png');
    await setWidth('100%');
    await capture('selected-comment.png');
    await user('evaluateInView', `view.querySelector('.thread-row').classList.remove('selected') ?? true`);
    await setWidth('100%');
  },

  async 'branches.png'() {
    await receive(controls);
    await user('evaluateInView', `view.querySelector('#target-branch').click() ?? true`);
    await waitFor('the real branches are listed', () =>
      user('evaluateInView', `Boolean(view.querySelector('.branch-row')) && !view.querySelector('#branch-status').textContent.includes('Fetching')`));
    // A blinking cursor would keep changing the picture.
    await user('evaluateInView', `(view.querySelector('#branch-search').style.caretColor = 'transparent')`);
    await receive({ type: 'branchList', purpose: 'review', branches, fetching: false });
    await capture('branches.png');
  },

  async 'branches-narrow.png'() {
    await setWidth('200px');
    await capture('branches-narrow.png');
    await user('evaluateInView', `view.querySelector('#branch-search').dispatchEvent(
      new view.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await setWidth('100%');
  },

  async 'workspace.png'() {
    await receive(otherBranch);
    await capture('workspace.png');
  },

  async 'workspace-narrow.png'() {
    await setWidth('200px');
    await capture('workspace-narrow.png');
    await receive(uncommitted);
    await capture('uncommitted-narrow.png');
    await setWidth('100%');
  },

  async 'comments.png'() {
    await receive({ type: 'status', message: '' });
    await receive(noComments);
    await capture('comments-none.png');
    await receive({ ...noComments, copied });
    await capture('copied-path.png');
    await setWidth('200px');
    await capture('copied-path-narrow.png');
    await setWidth('100%');
    await receive(someComments);
    await capture('comments.png');
    await receive(uncommitted);
    await receive({ ...someComments, switched: allComments.switched });
    await capture('comments-switched.png');
    await receive({ type: 'status', message: '"main" and "unrelated-history" have no common history' });
    await receive({ type: 'nodes', nodes: [], otherThreads });
    await capture('comments-no-review.png');
    await receive({ type: 'status', message: '' });
    await receive({ type: 'nodes', nodes, otherThreads });
    await receive(allComments);
    await capture('comments-all.png');
  },

  async 'comments-narrow.png'() {
    await setWidth('200px');
    await capture('comments-narrow.png');
    await setWidth('100%');
  },

  async 'light.png'() {
    await setTheme('Default Light Modern', 'vscode-light');
    await capture('light.png');
  },

  async 'contrast.png'() {
    await setTheme('Default High Contrast', 'vscode-high-contrast');
    await capture('contrast.png');
  },
};

/** Sends a message to the view, as the extension does. */
function receive(message) {
  return user('evaluateInView',
    `view.defaultView.dispatchEvent(new view.defaultView.MessageEvent('message', { data: ${JSON.stringify(message)} }))`);
}

function countFiles() {
  return user('evaluateInView', `view.querySelectorAll('.file-row').length`);
}

/** Changes the width of the view inside the side bar, which keeps its own width. */
function setWidth(width) {
  return user('evaluateInView', `(view.defaultView.frameElement.style.width = '${width}')`);
}

async function setTheme(name, className) {
  await vscode.workspace.getConfiguration('workbench').update('colorTheme', name, vscode.ConfigurationTarget.Global);
  await waitFor(`the view uses ${name}`, () => user('evaluateInView', `view.body.classList.contains('${className}')`));
}

async function capture(name) {
  const box = await user('evaluateInWindow', `(() => {
    const { x, y, width, height } = document.querySelector('.part.sidebar').getBoundingClientRect();
    return { x, y, width, height };
  })()`);
  await user('capture', path.join(folder, name), box);
  const { visible, needed } = await user('evaluateInView', `(() => {
    const { clientWidth, scrollWidth } = view.documentElement;
    return { visible: clientWidth, needed: scrollWidth };
  })()`);
  console.log(needed > visible
    ? `  ${name}: scrolls horizontally, needs ${needed} of ${visible} pixels`
    : `  ${name}: fits in ${visible} pixels`);
}

/** Called by VS Code. */
module.exports = { run: () => runSteps(steps) };
