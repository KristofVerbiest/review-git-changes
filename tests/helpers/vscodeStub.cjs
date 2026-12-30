// Opens the view without VS Code, and acts as the user, the editor and the Git extension.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createMemento } = require('./memento.cjs');
// Loaded before the extension, which needs the replaced module.
const { Range, Uri, host } = require('./vscodeModule.cjs');
const { ReviewCommentController } = require('../../out/vscode/reviewComments.js');
const { ChangeReviewViewProvider } = require('../../out/vscode/reviewProvider.js');
const { ReviewDocuments } = require('../../out/vscode/reviewDocuments.js');
const { CommentFiles } = require('../../out/storage/commentFiles.js');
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
  host.folders = undefined;
  host.clipboard = '';
  host.commands = [];
  host.errors = [];
  host.answer = undefined;
  host.questions = [];
  host.inputs = [];
  host.input = undefined;
  host.textDocuments = [];
  host.shownDocuments = [];
  host.visibleTextEditors = [];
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

  host.repository.fetch = async ({ remote, ref, all }) => {
    await promisify(execFile)('git', ['fetch', ...all ? ['--all'] : [remote, ref]], { cwd: root });
  };

  const threads = [];
  const createThread = (uri, range, entries) => {
    const thread = { uri, range, comments: entries, dispose() { threads.splice(threads.indexOf(thread), 1); } };
    threads.push(thread);
    return thread;
  };
  let provider;
  const storage = new ReviewStorage(context.workspaceState, context.globalState);
  const commentFiles = new CommentFiles();
  const comments = new ReviewCommentController(
    commentFiles,
    {
      createCommentThread: (uri, range, entries) => {
        return createThread(uri, range, entries);
      },
      dispose() {},
    },
    context.extensionUri,
    () => provider.refreshComments(),
  );
  const documents = new ReviewDocuments(comments, commentFiles, (target) => provider.loadReview(target));
  provider = new ChangeReviewViewProvider(context, comments, commentFiles, storage, documents);
  t.after(() => provider.dispose());

  const shown = { branchList: undefined, comments: undefined, controls: undefined, nodes: [], otherThreads: [], status: '', warning: undefined, invalidViewConfig: undefined, workspaceNotice: undefined, viewConfigs: undefined };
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
        if (message.type === 'comments') shown.comments = message;
        if (message.type === 'branchList') shown.branchList = message;
        if (message.type === 'viewConfigs') shown.viewConfigs = message;
        if (message.type === 'nodes') Object.assign(shown, { nodes: message.nodes, otherThreads: message.otherThreads });
        if (message.type === 'status') {
          shown.status = message.message;
          shown.warning = message.warning;
          shown.invalidViewConfig = message.invalidViewConfig;
          shown.workspaceNotice = message.workspaceNotice;
        }
      },
    },
    onDidDispose: () => {},
  });

  const flatten = (nodes) => nodes.flatMap((node) => (node.kind === 'file' ? [node] : flatten(node.children)));
  const view = {
    comments,
    commentFiles,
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
    /** Opens other folders than the repository. */
    openFolders: (...folders) => { host.folders = folders; },
    /** The files that were opened as text. */
    shownDocuments: host.shownDocuments,
    /** The editors of the last diff that was opened: before and after. */
    editors: () => host.visibleTextEditors,
    copied: () => host.clipboard,
    send: (message) => receive(message),
    /** Reads a read-only document, as VS Code does to show it. */
    read: async (uri) => Buffer.from(await documents.readFile(uri)).toString(),
    repositoryChanged: () => notifyRepositoryChanged(),
    /** Reports that a view config was saved. */
    viewConfigChanged: () => host.watchers.get('.review-git-changes/views/**').fire(),
    /** Reports that a person or an agent changed the file of a comment. */
    commentFileChanged: () => host.watchers.get('.review-git-changes/comments/**').fire(),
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
