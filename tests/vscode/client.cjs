// Helpers for suites that run inside VS Code. See launch.cjs.
const vscode = require('vscode');

/** Does something in the window, as a user would. See devtools.cjs. */
async function user(method, ...args) {
  const response = await fetch(process.env.REVIEW_TEST_RELAY, {
    method: 'POST',
    body: JSON.stringify({ method, args }),
  });
  const { result, error } = await response.json();
  if (error) {
    throw new Error(error);
  }
  return result;
}

/** Chooses a value in a list of the view. */
function choose(id, value) {
  return user('evaluateInView', `(() => {
    const select = view.querySelector('#${id}');
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new view.defaultView.Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function openCommentBox() {
  await waitFor('a comment box has the focus', async () => {
    // Does nothing until VS Code knows which lines can have comments.
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('workbench.action.addComment');
    await new Promise((resolve) => setTimeout(resolve, 500));
    return typeof await user('getFocusedComment') === 'string';
  });
}

async function waitForComment(text) {
  await waitFor(`the comment box contains ${JSON.stringify(text)}`, async () =>
    await user('getFocusedComment') === text);
}

async function waitFor(description, check) {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) {
        return result;
      }
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting until ${description}.`, { cause: lastError });
}

/** Runs steps that build on each other, in this order. */
async function runSteps(steps) {
  await user('focusWindow');
  for (const [name, step] of Object.entries(steps)) {
    try {
      await step();
      console.log(`✔ ${name}`);
    } catch (error) {
      console.error(`✖ ${name}`);
      throw error;
    }
  }
}

module.exports = { choose, openCommentBox, runSteps, user, waitFor, waitForComment };
