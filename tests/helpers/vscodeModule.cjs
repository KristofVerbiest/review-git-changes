// Replaces the vscode module. Does not load the extension, so that package.test.cjs can load a copy of it.
const Module = require('node:module');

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

// Shared by the compiled extension modules, so openView() in vscodeStub.cjs resets it for each test.
const host = { root: '', folders: undefined, clipboard: '', repository: undefined, commands: [], errors: [], answer: undefined, questions: [], textDocuments: [], shownDocuments: [], visibleTextEditors: [], progressBars: 0, watchers: new Map() };
const vscode = {
  Disposable: class { constructor(dispose) { this.dispose = dispose; } },
  EventEmitter,
  FileChangeType: { Changed: 1 },
  FileSystemError: { FileNotFound: (message) => new Error(message), NoPermissions: () => new Error('No permissions') },
  FileType: { File: 1 },
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
  Uri,
  Range,
  Selection: class { constructor(start, end) { this.start = start; this.end = end; } },
  TextEditorRevealType: { InCenter: 2 },
  MarkdownString: class { constructor(value) { this.value = value; } },
  CommentMode: { Editing: 0, Preview: 1 },
  CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
  CommentThreadState: { Unresolved: 0, Resolved: 1 },
  commands: { executeCommand: async (...args) => {
    host.commands.push(args);
    if (args[0] === 'vscode.diff') {
      host.visibleTextEditors = args.slice(1, 3).map((uri) => ({ document: { uri }, revealRange(range) { this.revealed = range; } }));
    }
  } },
  env: { clipboard: { writeText: async (text) => { host.clipboard = text; } } },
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
    get visibleTextEditors() { return host.visibleTextEditors; },
    showTextDocument: async (uri) => { host.shownDocuments.push(uri); },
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
    setStatusBarMessage: () => ({ dispose() {} }),
    showQuickPick: async () => undefined,
  },
  workspace: {
    get workspaceFolders() { return (host.folders ?? [host.root]).map((folder) => ({ name: 'test', uri: Uri.file(folder) })); },
    getWorkspaceFolder: () => undefined,
    createFileSystemWatcher: ({ pattern }) => {
      const fileChanged = new EventEmitter();
      host.watchers.set(pattern, fileChanged);
      const { event } = fileChanged;
      return { onDidChange: event, onDidCreate: () => {}, onDidDelete: () => {}, dispose() {} };
    },
    get textDocuments() { return host.textDocuments; },
  },
};

const load = Module._load;
Module._load = function loadWithStub(request, ...args) {
  return request === 'vscode' ? vscode : load.call(this, request, ...args);
};

module.exports = { Range, Uri, host };
