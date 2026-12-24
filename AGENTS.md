# Agent instructions

VS Code extension for reviewing local Git changes: a sidebar with the changed files,
native diff editors, inline comments, and tools that let Copilot read and answer those
comments.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, debugging, packaging, versioning and
publishing.

## Code map

Folders in `src/`. Only `vscode/` and `extension.ts` import `vscode`.

- `core/`: comment and text logic that needs neither Git nor storage.
- `git/`: running Git, and building comparisons from its output.
- `storage/`: stored comments and reviewed files.
- `review/`: the current review, its file tree, and where comments are shown.
- `vscode/`: the view, comments, diff documents and Copilot tools.

Main files:

- `src/extension.ts`: activation and command registration.
- `src/review/reviewSession.ts`: owns the current review. Loads and refreshes it, and tracks
  reviewed files. Does not import `vscode`.
- `src/vscode/reviewProvider.ts`: the sidebar view. Shows the session's state, opens diffs, and
  exchanges messages with the webview.
- `media/review.js`, `media/review.css`: the webview's own script and styles. The view
  is a webview, not a native TreeView. Its HTML comes from `src/vscode/webview.ts`.
- `src/git/comparison.ts`: builds branch, commit and uncommitted comparisons. These say where
  the content of each file is, but do not include it.
- `src/git/fileContents.ts`: reads the content of files, only when it is needed.
- `src/git/gitCommand.ts`: runs Git, and reads many objects with one process.
- `src/git/branchBase.ts`: determines what a branch is compared with.
- `src/git/renames.ts`: recognizes renamed files, and combines a rename with later edits.
- `src/review/reviewTree.ts`: builds the file tree and handles its checkboxes.
- `src/storage/reviewStorage.ts`: stores comments and reviewed files, and migrates older formats.
  `src/storage/reviewState.ts` makes the key that identifies a review.
- `src/core/commentAnchor.ts`, `src/review/commentPlacement.ts`: find the commented code again after
  edits, and decide in which files a comment is shown.
- `src/vscode/reviewDocuments.ts`: the documents shown in diffs. Keeps their content and comments
  up to date while they are open.
- `src/vscode/reviewComments.ts`: comment UI. `src/core/reviewCommentState.ts` has the logic that
  does not need VS Code.
- `src/vscode/reviewCommentTools.ts`: the Copilot tools. Their descriptions and input schemas
  are in `package.json`.

## Rules

- Keep Git, storage and review logic in modules that do not import `vscode`, so that it
  can be tested without VS Code. `tests/layers.test.cjs` checks this.
- The messages between `media/review.js` and `src/vscode/reviewProvider.ts` are defined in
  `src/vscode/webviewMessages.ts`. `npm run compile` checks both sides against it.
- `media/review.js` is not compiled: it is plain JavaScript with types in JSDoc comments.

## Testing

Run `npm test`. It compiles the extension and runs the tests in `tests/`, which load the
compiled files from `out/`.

Run `npm run test:vscode` after a change to the view, diffs, comments or shortcuts. It runs
`tests/vscode/suite.cjs` in a real VS Code, with a temporary Git repository that
`tests/vscode/run.cjs` creates. It opens a window, so it is not part of `npm test`.

The tests cover only a small part of the VS Code UI. After a UI change, say that it still needs a
manual check with F5, and what to check.

## Drafts

`.drafts/` may exist locally. It holds private working notes and is ignored by Git.

- They are drafts: ideas and plans that may be outdated, wrong or never carried out. Do
  not treat them as the truth about the code or as approved requirements.
- Do not read or use them unless the user asks for it.
- Do not commit them or copy their contents into public files.
