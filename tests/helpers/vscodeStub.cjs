const { execFile } = require('node:child_process');
const Module = require('node:module');
const { promisify } = require('node:util');
const { createMemento } = require('./memento.cjs');

class Uri {
  constructor(scheme, uriPath) {
    this.scheme = scheme;
    this.path = uriPath;
    this.fsPath = uriPath;
  }

  static from({ scheme, path }) { return new Uri(scheme, path); }
  static file(filePath) { return new Uri('file', filePath); }
  static joinPath(base, ...parts) { return new Uri(base.scheme, [base.path, ...parts].join('/')); }
  toString() { return `${this.scheme}:${this.path}`; }
}

class Range {
  constructor(startLine, _startCharacter, endLine) {
    this.start = { line: startLine };
    this.end = { line: endLine };
  }
}

// Shared by the compiled extension modules, so each test resets it with openView().
const host = { root: '', repository: undefined, commands: [], errors: [], pick: undefined };
const vscode = {
  Uri,
  Range,
  CommentMode: { Editing: 0, Preview: 1 },
  CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
  CommentThreadState: { Unresolved: 0, Resolved: 1 },
  commands: { executeCommand: async (...args) => { host.commands.push(args); } },
  extensions: {
    getExtension: () => ({
      isActive: true,
      exports: {
        getAPI: () => ({
          repositories: [host.repository],
          getRepository: () => host.repository,
          onDidOpenRepository: () => ({ dispose() {} }),
        }),
      },
    }),
  },
  window: {
    activeTextEditor: undefined,
    showErrorMessage: async (message) => { host.errors.push(message); },
    showWarningMessage: async () => undefined,
    withProgress: (_options, task) => task(),
    showQuickPick: async (items) => items.find(({ label }) => label === host.pick),
  },
  workspace: {
    get workspaceFolders() { return [{ name: 'test', uri: Uri.file(host.root) }]; },
    getWorkspaceFolder: () => undefined,
  },
};

const load = Module._load;
Module._load = function loadWithStub(request, ...args) {
  return request === 'vscode' ? vscode : load.call(this, request, ...args);
};

const { ReviewCommentController } = require('../../out/reviewComments.js');
const { ChangeReviewViewProvider } = require('../../out/reviewProvider.js');
const { ReviewStorage } = require('../../out/reviewStorage.js');

function createContext() {
  return {
    extensionUri: Uri.file('/extension'),
    globalState: createMemento(),
    subscriptions: [],
    workspaceState: createMemento(),
  };
}

async function waitFor(check, description) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting until ${description}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Opens the review view and drives it only through its messages and Git events. */
async function openView(t, root, context = createContext()) {
  let notifyRepositoryChanged = () => {};
  host.root = root;
  host.commands = [];
  host.errors = [];
  host.repository = {
    rootUri: Uri.file(root),
    state: {
      HEAD: { name: 'main' },
      remotes: [{ name: 'origin' }],
      onDidChange: (listener) => {
        notifyRepositoryChanged = listener;
        return { dispose() {} };
      },
    },
  };

  host.repository.fetch = async ({ remote, ref }) => {
    await promisify(execFile)('git', ['fetch', remote, ref], { cwd: root });
  };

  const threads = [];
  let provider;
  const storage = new ReviewStorage(context.workspaceState, context.globalState);
  const comments = new ReviewCommentController(
    storage,
    {
      createCommentThread: (uri, range, entries) => {
        const thread = { uri, range, comments: entries, dispose() { threads.splice(threads.indexOf(thread), 1); } };
        threads.push(thread);
        return thread;
      },
      dispose() {},
    },
    () => provider.refreshComments(),
  );
  provider = new ChangeReviewViewProvider(context, comments, storage);
  t.after(() => provider.dispose());

  const shown = { controls: undefined, nodes: [], status: '', warning: undefined };
  const posted = [];
  let receive;
  provider.resolveWebviewView({
    webview: {
      asWebviewUri: (uri) => uri,
      cspSource: 'test',
      onDidReceiveMessage: (listener) => {
        receive = listener;
        return { dispose() {} };
      },
      postMessage: async (message) => {
        posted.push(message);
        if (message.type === 'controls') shown.controls = message;
        if (message.type === 'nodes') shown.nodes = message.nodes;
        if (message.type === 'status') {
          shown.status = message.message;
          shown.warning = message.warning;
        }
      },
    },
    onDidDispose: () => {},
  });

  const flatten = (nodes) => nodes.flatMap((node) => (node.kind === 'file' ? [node] : flatten(node.children)));
  const view = {
    comments,
    commands: host.commands,
    errors: host.errors,
    posted,
    provider,
    storage,
    shown,
    /** The comment threads that are shown in open documents. */
    threads,
    send: (message) => receive(message),
    /** Changes the base of the selected branch by picking the item with this label. */
    pickBase: (label) => { host.pick = label; receive({ type: 'changeBase' }); },
    repositoryChanged: () => notifyRepositoryChanged(),
    files: () => flatten(shown.nodes),
    paths: () => flatten(shown.nodes).map((file) => file.path),
    waitFor,
  };
  /** Opens a file from the tree and returns the documents that it shows. */
  view.open = async (file) => {
    host.commands.length = 0;
    view.send({ type: 'open', id: file.id });
    const find = () => host.commands.find(([command]) => ['vscode.diff', 'vscode.open'].includes(command));
    await waitFor(find, `${file.path} is opened`);
    const [command, first, second] = find();
    return command === 'vscode.diff' ? { before: first, after: second } : { after: first };
  };
  view.addComment = async (file, line, text = 'Please fix') => {
    const { after } = await view.open(file);
    const thread = { uri: after, range: new Range(line, 0, line), comments: [], dispose() {} };
    await comments.addComment({ text, thread });
    return thread;
  };
  view.send({ type: 'ready' });
  await waitFor(
    () => shown.controls && !shown.status.startsWith('Loading'),
    'the first review is loaded',
  );
  return view;
}

module.exports = { Range, createContext, openView, waitFor };
