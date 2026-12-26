const { execFile } = require('node:child_process');
const Module = require('node:module');
const { promisify } = require('node:util');
const { createMemento } = require('./memento.cjs');

class Uri {
  constructor(scheme, uriPath, query = '') {
    this.scheme = scheme;
    this.path = uriPath.replaceAll('\\', '/');
    this.fsPath = uriPath;
    this.query = query;
  }

  static from({ scheme, path, query }) { return new Uri(scheme, path, query); }
  static file(filePath) { return new Uri('file', filePath); }
  static joinPath(base, ...parts) { return new Uri(base.scheme, [base.path, ...parts].join('/')); }
  toString() { return `${this.scheme}:${this.path}?${this.query}`; }
}

class Range {
  constructor(startLine, _startCharacter, endLine) {
    this.start = { line: startLine };
    this.end = { line: endLine };
  }
}

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => { this.listeners.push(listener); return { dispose() {} }; };
  }

  fire(value) { this.listeners.forEach((listener) => listener(value)); }
  dispose() { this.listeners = []; }
}

// Shared by the compiled extension modules, so each test resets it with openView().
const host = { root: '', repository: undefined, commands: [], errors: [], pick: undefined, answer: undefined, questions: [], textDocuments: [], progressBars: 0 };
const vscode = {
  Disposable: class { dispose() {} },
  EventEmitter,
  FileChangeType: { Changed: 1 },
  FileSystemError: { FileNotFound: (message) => new Error(message), NoPermissions: () => new Error('No permissions') },
  FileType: { File: 1 },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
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
    showInformationMessage: async (message) => { host.questions.push(message); },
    showWarningMessage: async (message, options) => {
      host.questions.push(`${message} ${options?.detail}`);
      return host.answer;
    },
    withProgress: async (_options, task) => {
      host.progressBars++;
      try {
        return await task();
      } finally {
        host.progressBars--;
      }
    },
    showInputBox: async (options) => {
      host.inputs.push(options);
      return host.input === undefined ? options.value : host.input;
    },
    createQuickPick: () => {
      const accepted = new EventEmitter();
      const buttons = new EventEmitter();
      const hidden = new EventEmitter();
      const list = {
        items: [], activeItems: [], selectedItems: [],
        onDidAccept: accepted.event, onDidTriggerItemButton: buttons.event, onDidHide: hidden.event,
        show: () => { host.list = list; },
        hide: () => { host.list = undefined; hidden.fire(); },
        dispose() {},
        accept: (label) => { list.selectedItems = [list.items.find((item) => item.label === label)]; accepted.fire(); },
        pressButton: (label) => { const item = list.items.find((candidate) => candidate.label === label); buttons.fire({ item, button: item.buttons[0] }); },
      };
      return list;
    },
    showQuickPick: async (items) => items.find(({ label }) => label === host.pick),
  },
  workspace: {
    get workspaceFolders() { return [{ name: 'test', uri: Uri.file(host.root) }]; },
    getWorkspaceFolder: () => undefined,
    createFileSystemWatcher: () => {
      host.fileChanged = new EventEmitter();
      const { event } = host.fileChanged;
      return { onDidChange: event, onDidCreate: () => {}, onDidDelete: () => {}, dispose() {} };
    },
    get textDocuments() { return host.textDocuments; },
  },
};

const load = Module._load;
Module._load = function loadWithStub(request, ...args) {
  return request === 'vscode' ? vscode : load.call(this, request, ...args);
};

const { ReviewCommentController } = require('../../out/vscode/reviewComments.js');
const { ChangeReviewViewProvider } = require('../../out/vscode/reviewProvider.js');
const { ReviewDocuments } = require('../../out/vscode/reviewDocuments.js');
const { ReviewStorage } = require('../../out/storage/reviewStorage.js');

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
  host.answer = undefined;
  host.questions = [];
  host.inputs = [];
  host.input = undefined;
  host.list = undefined;
  host.textDocuments = [];
  host.progressBars = 0;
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
  const createThread = (uri, range, entries) => {
    const thread = { uri, range, comments: entries, dispose() { threads.splice(threads.indexOf(thread), 1); } };
    threads.push(thread);
    return thread;
  };
  let provider;
  const storage = new ReviewStorage(context.workspaceState, context.globalState);
  const comments = new ReviewCommentController(
    storage,
    {
      createCommentThread: (uri, range, entries) => {
        return createThread(uri, range, entries);
      },
      dispose() {},
    },
    () => provider.refreshComments(),
  );
  const documents = new ReviewDocuments(comments, storage, (target) => provider.loadReview(target));
  provider = new ChangeReviewViewProvider(context, comments, storage, documents);
  t.after(() => provider.dispose());

  const shown = { controls: undefined, nodes: [], status: '', warning: undefined, invalidViewConfig: undefined };
  const posted = [];
  let receive;
  provider.resolveWebviewView({
    visible: true,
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
          shown.invalidViewConfig = message.invalidViewConfig;
        }
      },
    },
    onDidDispose: () => {},
  });

  const flatten = (nodes) => nodes.flatMap((node) => (node.kind === 'file' ? [node] : flatten(node.children)));
  const view = {
    comments,
    commands: host.commands,
    documents,
    errors: host.errors,
    /** The questions and information that were shown. */
    questions: host.questions,
    /** Chooses a button in the questions that follow, or dismisses them. */
    answer: (button) => { host.answer = button; },
    posted,
    provider,
    storage,
    shown,
    isProgressShown: () => host.progressBars > 0,
    /** The comment threads that are shown in open documents. */
    threads,
    send: (message) => receive(message),
    /** Changes the base of the selected branch by picking the item with this label. */
    pickBase: (label) => { host.pick = label; receive({ type: 'changeBase' }); },
    /** Reads a read-only document, as VS Code does to show it. */
    read: async (uri) => Buffer.from(await documents.readFile(uri)).toString(),
    repositoryChanged: () => notifyRepositoryChanged(),
    /** Reports that a view config was saved. */
    viewConfigChanged: () => host.fileChanged.fire(),
    /** Opens the list of view configs. */
    openViewConfigs: async () => {
      void provider.selectViewConfig();
      await waitFor(() => host.list, 'the list of view configs is shown');
      return host.list;
    },
    /** The questions for a text, and the answer to those that follow. The proposal is the default. */
    inputs: host.inputs,
    enter: (text) => { host.input = text; },
    files: () => flatten(shown.nodes),
    paths: () => flatten(shown.nodes).map((file) => file.path),
    waitFor,
  };
  /** Opens a file from the tree and returns the documents that it shows. */
  view.open = async (file, pinned = false) => {
    host.commands.length = 0;
    view.send({ type: 'open', id: file.id, pinned });
    const find = () => host.commands.find(([command]) => ['vscode.diff', 'vscode.open'].includes(command));
    await waitFor(find, `${file.path} is opened`);
    const [command, first, second] = find();
    return command === 'vscode.diff' ? { before: first, after: second } : { after: first };
  };
  /** Opens a text document, as VS Code does when it shows a diff. */
  view.openDocument = (uri, text) => {
    const document = { uri, getText: () => document.text, text };
    host.textDocuments.push(document);
    documents.documentOpened(document);
    return {
      /** Replaces whole lines, without saving. */
      edit: (startLine, endLine, newText) => {
        const all = document.text.split('\n');
        all.splice(startLine, endLine - startLine, ...newText.split('\n').slice(0, -1));
        document.text = all.join('\n');
        const range = { start: { line: startLine, character: 0 }, end: { line: endLine, character: 0 } };
        documents.documentChanged({ document, contentChanges: [{ range, text: newText }] });
      },
      close: () => {
        host.textDocuments.splice(host.textDocuments.indexOf(document), 1);
        documents.documentClosed(document);
      },
    };
  };
  view.addComment = async (file, line, text = 'Please fix') => {
    const { after } = await view.open(file);
    // VS Code creates this thread itself, and keeps showing it.
    const thread = createThread(after, new Range(line, 0, line), []);
    await comments.addComment({ text, thread });
    return thread;
  };
  view.send({ type: 'ready' });
  await waitFor(
    () => shown.nodes.length > 0 || shown.status !== '',
    'the first review is loaded',
  );
  return view;
}

module.exports = { Range, createContext, openView, waitFor };
