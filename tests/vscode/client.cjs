// Helpers for suites that run inside VS Code. See launch.cjs.
const path = require('node:path');
const vscode = require('vscode');

// Ignored by Git, and emptied by each compile. Also used in .github/workflows/test.yml.
const failures = path.join(__dirname, '..', '..', 'out', 'test-failures');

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

/** Gives the view the whole height of the side bar. */
function collapseOtherViews() {
  return waitFor('the other views are collapsed', () => user('evaluateInWindow', `(() => {
    const others = [...document.querySelectorAll('.sidebar .pane-header[aria-expanded="true"]')]
      .filter((header) => !header.textContent.includes('Review Git Changes'));
    others.forEach((header) => header.click());
    return others.length === 0;
  })()`));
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

/** Submits the new comment that has the focus, with the keyboard. */
async function submitComment() {
  // VS Code enables the button a moment after the text changed, and ignores the shortcut until then.
  await waitFor('the comment can be submitted', () => user('evaluateInWindow',
    `Boolean(document.querySelector('.review-widget .form-actions .monaco-button:not(.disabled)'))`));
  await user('pressCtrlEnter');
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

/** Runs steps that build on each other, in this order. Saves a picture of the window when one fails. */
async function runSteps(steps) {
  await user('focusWindow');
  for (const [name, step] of Object.entries(steps)) {
    try {
      await step();
      console.log(`✔ ${name}`);
    } catch (error) {
      console.error(`✖ ${name}`);
      await captureFailure(name);
      throw error;
    }
  }
}

/** Never throws, because that would hide why the step failed. */
async function captureFailure(name) {
  const file = path.join(failures, `${name.replace(/[^a-z0-9]+/gi, '-')}.png`);
  try {
    await user('captureNow', file);
    console.error(`  Picture of the window: ${file}`);
  } catch (error) {
    console.error(`  No picture of the window: ${error.message}`);
  }
}

module.exports = { choose, collapseOtherViews, openCommentBox, runSteps, submitComment, user, waitFor, waitForComment };
