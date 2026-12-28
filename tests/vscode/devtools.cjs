const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };

/**
 * Controls the window of VS Code through its debugging port, as a user would.
 * Extensions cannot click, type or take pictures themselves.
 */
class DevTools {
  constructor(port) {
    this.port = port;
  }

  /**
   * Makes the window act as if it has the focus, also when it is behind others. This works
   * as long as the connection is open, so all other methods use the same one.
   */
  async focusWindow() {
    const [target] = await this.findTargets('page', 'workbench');
    if (!target) {
      throw new Error('The window of VS Code was not found.');
    }
    this.window = await connect(target);
    await send(this.window, 'Emulation.setFocusEmulationEnabled', { enabled: true });
  }

  close() {
    this.window?.close();
  }

  /** Evaluates an expression in the review view, where `view` is its document. */
  async evaluateInView(expression) {
    const code = `(() => {
      const view = document.getElementById('active-frame')?.contentDocument;
      return view?.getElementById('tree') ? (${expression}) : undefined;
    })()`;
    for (const target of await this.findTargets('iframe', 'vscode-webview:')) {
      const socket = await connect(target);
      try {
        const result = await evaluate(socket, code);
        if (result !== undefined) {
          return result;
        }
      } finally {
        socket.close();
      }
    }
    return undefined;
  }

  /** The widths of the images that VS Code shows in editors, from left to right in a diff. */
  async getImageWidths() {
    const shown = await evaluate(this.window, `[...document.querySelectorAll('.image-viewer.ready img')]
      .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
      .map(({ naturalWidth }) => naturalWidth)`);
    if (shown.length > 0) {
      return shown;
    }
    // Older versions show each image in a webview, which does not know where it is in the window.
    const images = [];
    for (const target of await this.findTargets('iframe', 'vscode-webview:')) {
      const socket = await connect(target);
      try {
        images.push(...await evaluate(socket, `(() => {
          const page = document.getElementById('active-frame')?.contentDocument;
          return [...page?.querySelectorAll('body.image.ready img') ?? []]
            .map(({ src, naturalWidth }) => ({ isAfter: !src.includes('before'), naturalWidth }));
        })()`));
      } finally {
        socket.close();
      }
    }
    return images.sort((a, b) => a.isAfter - b.isAfter).map(({ naturalWidth }) => naturalWidth);
  }

  /** Clicks an icon in the title bar of a view with the mouse, which also moves the focus. */
  async clickTitleIcon(label) {
    const position = await evaluate(this.window, `(() => {
      const icon = document.querySelector('.pane-header .action-label[aria-label^="${label}"], .composite.title .action-label[aria-label^="${label}"]');
      const box = icon?.getBoundingClientRect();
      return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    if (!position) {
      throw new Error(`No icon "${label}" in a title bar.`);
    }
    await send(this.window, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...position });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send(this.window, 'Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...position });
    }
  }

  /** Evaluates an expression in the window itself, outside the view. */
  evaluateInWindow(expression) {
    return evaluate(this.window, expression);
  }

  /** Gives the window a fixed size, whatever the size and scale of the screen. */
  async resizeWindow(width, height, scale) {
    await send(this.window, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  }

  /** Saves a part of the window as a PNG file, once it no longer changes. */
  async capture(file, box) {
    const deadline = Date.now() + 20_000;
    let previous;
    for (let same = 0; same < 3;) {
      if (Date.now() > deadline) {
        throw new Error(`The window keeps changing, so ${path.basename(file)} was not saved.`);
      }
      const { data } = await send(this.window, 'Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } });
      same = data === previous ? same + 1 : 0;
      previous = data;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(previous, 'base64'));
  }

  /** Saves the whole window as a PNG file, as it is now. Gives up when VS Code does not answer. */
  async captureNow(file) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('VS Code did not answer in time.')), 5_000);
    });
    try {
      const { data } = await Promise.race([send(this.window, 'Page.captureScreenshot', { format: 'png' }), timeout]);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(data, 'base64'));
    } finally {
      clearTimeout(timer);
    }
  }

  typeText(text) {
    return send(this.window, 'Input.insertText', { text });
  }

  pressEnter() {
    return this.pressKey({ text: '\r', ...enter });
  }

  /** Presses Cmd+Enter on a Mac, as VS Code does for its own shortcuts. */
  pressCtrlEnter() {
    return this.pressKey({ ...enter, modifiers: process.platform === 'darwin' ? 4 : 2 });
  }

  async pressKey({ text, ...key }) {
    await send(this.window, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...key });
    await send(this.window, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  /** The text in the comment box with the focus, or null when there is none. */
  getFocusedComment() {
    return evaluate(this.window, `(() => {
      const box = document.activeElement?.closest('.review-widget .monaco-editor');
      return box ? [...box.querySelectorAll('.view-line')]
        .sort((a, b) => a.offsetTop - b.offsetTop)
        .map((line) => line.textContent.replaceAll('\\u00a0', ' ')).join('\\n') : null;
    })()`);
  }

  /** The text in the list or question at the top of the window, or false when there is none. */
  getQuickInput() {
    return evaluate(this.window, `(() => {
      const input = document.activeElement?.closest('.quick-input-widget')?.querySelector('input[type="text"], input:not([type])');
      return input ? input.value || true : false;
    })()`);
  }

  async findTargets(type, url) {
    const targets = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
    return targets.filter((target) => target.type === type && target.url.includes(url));
  }
}

function connect({ url, webSocketDebuggerUrl }) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error(`Cannot connect to ${url}.`));
  });
}

function send(socket, method, params = {}) {
  return new Promise((resolve, reject) => {
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      if (id === 1) {
        if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result);
      }
    };
    socket.onclose = () => reject(new Error('VS Code closed the connection.'));
    socket.send(JSON.stringify({ id: 1, method, params }));
  });
}

async function evaluate(socket, expression) {
  const { result, exceptionDetails } = await send(socket, 'Runtime.evaluate', { expression, returnByValue: true });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

module.exports = { DevTools };
