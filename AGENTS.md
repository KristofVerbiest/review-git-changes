# Agent instructions

VS Code extension for reviewing local Git changes: a sidebar with the changed files,
native diff editors, inline comments, and tools that let Copilot read and answer those
comments.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, debugging and packaging, and
[docs/releasing.md](docs/releasing.md) for versioning and publishing.

## Design

Read [docs/design.md](docs/design.md) before changing how modules work together. It describes
the layers, modules, concepts, flows and design decisions.

- `src/core/`: text and comment logic that needs neither Git nor storage.
- `src/git/`: running Git, and building comparisons from its output.
- `src/storage/`: stored comments and reviewed files, and the files of view configs.
- `src/review/`: the current review, its file tree, and where comments are shown.
- `src/vscode/`: the view, comments, diff documents and Copilot tools. The descriptions and
  input schemas of the tools are in `package.json`.
- `src/extension.ts`: activation and command registration.
- `media/`: the script and styles of the view, which is a webview and not a native TreeView.

## Rules

- Check a change in behavior against the [product principles](docs/principles.md), and say when it
  goes against one.
- Keep Git, storage and review logic in modules that do not import `vscode`, so that it
  can be tested without VS Code. `tests/layers.test.cjs` checks this.
- The messages between `media/review.js` and `src/vscode/reviewProvider.ts` are defined in
  `src/vscode/webviewMessages.ts`. `npm run compile` checks both sides against it.
- `media/review.js` is not compiled: it is plain JavaScript with types in JSDoc comments.
- Update `docs/design.md` when a responsibility, dependency, flow or stored state changes, and
  `docs/testing.md` when the test approach changes. Describe the design there, not the code.

## Testing

See [docs/testing.md](docs/testing.md) for what is tested where, and where to add a test.

Run `npm test`. It compiles the extension and runs the tests in `tests/`, which load the
compiled files from `out/`.

Run `npm run test:vscode` after a change to the view, diffs, comments or shortcuts. It runs
`tests/vscode/suite.cjs` in a real VS Code, with a temporary Git repository that
`tests/vscode/run.cjs` creates. It opens a window, so it is not part of `npm test`.
When it fails, first look at the picture that it saves, see
[When a test in VS Code fails](CONTRIBUTING.md#when-a-test-in-vs-code-fails).

After a change to `media/`, also run `npm run preview` and look at the pictures in `out/preview/`.
They show the view with difficult cases, in a narrow side bar and in other themes. The output says
whether the view scrolls horizontally, which it should not.

The tests cover only a small part of the VS Code UI. After a UI change, say that it still needs a
manual check with F5, and what to check.

## Drafts

`.drafts/` may exist locally. It holds private working notes and is ignored by Git.

- They are drafts: ideas and plans that may be outdated, wrong or never carried out. Do
  not treat them as the truth about the code or as approved requirements.
- Do not read or use them unless the user asks for it.
- Do not commit them or copy their contents into public files.
