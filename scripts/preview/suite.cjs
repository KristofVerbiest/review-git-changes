// Runs inside VS Code. Shows a made-up tree in the real view, and takes pictures of it.
const path = require('node:path');
const vscode = require('vscode');
const { collapseOtherViews, runSteps, user, waitFor } = require('../../tests/vscode/client.cjs');
const { nodes } = require('./tree.cjs');

const folder = path.join(__dirname, '..', '..', 'out', 'preview');

const steps = {
  async 'show the made-up tree'() {
    await user('resizeWindow', 1200, 800, 2);
    await vscode.commands.executeCommand('reviewGitChanges.changes.focus');
    // From then on, the extension only sends something when the repository changes.
    await waitFor('the real tree is shown', async () => await countFiles() === 1);
    await collapseOtherViews();
    const message = JSON.stringify({ type: 'nodes', nodes });
    await user('evaluateInView',
      `view.defaultView.dispatchEvent(new view.defaultView.MessageEvent('message', { data: ${message} }))`);
    await waitFor('the made-up tree is shown', async () => await countFiles() > 1);
  },

  async 'normal.png'() {
    await capture('normal.png');
  },

  async 'narrow.png'() {
    await setWidth('200px');
    await capture('narrow.png');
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
