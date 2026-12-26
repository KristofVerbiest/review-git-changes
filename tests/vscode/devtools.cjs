/** Controls the window of VS Code through its debugging port, as a user would. */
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

  typeText(text) {
    return send(this.window, 'Input.insertText', { text });
  }

  async pressEnter({ shift = false } = {}) {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: shift ? 8 : 0 };
    await send(this.window, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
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
