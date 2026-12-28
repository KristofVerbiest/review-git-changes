const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
// Also replaces the vscode module, which webview.js needs.
require('./vscodeStub.cjs');
const { getWebviewHtml } = require('../../out/vscode/webview.js');

const script = readFileSync(path.join(__dirname, '..', '..', 'media', 'review.js'), 'utf8');

/**
 * Runs the script of the view in its own HTML, and records the messages that it sends.
 * Pass a saved state to open the view again.
 */
function openPage(t, savedState) {
  const uri = { scheme: 'file', path: '/extension' };
  const html = getWebviewHtml({ asWebviewUri: (value) => value, cspSource: 'test' }, uri);
  const { window } = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  const { document } = window;
  const sent = [];
  let state = savedState;
  window.acquireVsCodeApi = () => ({
    postMessage: (message) => sent.push({ ...message }),
    getState: () => state,
    setState: (value) => { state = JSON.parse(JSON.stringify(value)); },
  });
  // Not in jsdom, because it does not lay out the page.
  window.Element.prototype.scrollIntoView = () => {};
  window.eval(script);

  const find = (selector) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`Nothing matches ${selector}.`);
    return element;
  };
  return {
    window,
    document,
    find,
    get state() { return state; },
    /** Returns the messages that were sent since the last call. */
    takeSent: () => sent.splice(0),
    receive: (message) =>
      window.dispatchEvent(new window.MessageEvent('message', { data: message })),
    /** The count is 2 for the second click of a double click, and 0 for the keyboard. */
    click: (selector, count = 1) => find(selector).dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: count }),
    ),
    choose: (selector, value) => {
      find(selector).value = value;
      find(selector).dispatchEvent(new window.Event('change', { bubbles: true }));
    },
  };
}

module.exports = { openPage };
