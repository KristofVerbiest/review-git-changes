# Review Git Changes

Local-first VS Code extension for reviewing Git changes.

## Features

- Review local changes, branch comparisons, and commits.
- Browse changed files in a directory tree and open single-file or multi-file diffs.
- Add inline comments to diff lines, reply to threads, resolve or reopen them, and delete a discussion with all its replies.
- Expand existing comments when opening a diff, edit the latest comment you wrote in a thread, and submit with Enter (Shift+Enter adds a line).
- See unresolved comment counts beside changed files; selecting a file opens its diff.
- Let VS Code Copilot agents read active comments and reply to a thread.
- Mark reviewed files with cascading folder checkboxes, with state remembered for each comparison.
- Navigate from a changed file into the file in the local checkout.

The extension reads local Git data and does not integrate with Azure DevOps or
other Git hosting providers. Review comments are stored locally in VS Code
workspace state and are not published or synchronized with a Git host.
The agent tools are for Copilot Chat in VS Code (VS Code 1.100 or newer); they
are not available to the hosted GitHub Copilot coding agent.

In Copilot Chat's **Select Tools** menu, enable **Get Comments** and
**Reply to Comment**. Ask the agent to read the comments, then
reply using the thread ID it returns. Posting a reply requires confirmation.
The Review Git Changes view loads a local comparison automatically if needed;
for a branch or commit review, select it in the view before asking the agent.

## Install from a VSIX

1. Install Node.js and run `npm ci`.
2. Run `npm test`.
3. Run `npm run package:vsix`.
4. In VS Code, open the Extensions view, select **...**, then **Install from VSIX...** and choose the generated `.vsix` file.

The extension uses the `kristofverbiest` publisher ID, set in
`package.json`. To publish a release to the Visual Studio Marketplace, update the
version and follow the
[VS Code publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
To publish a fork, replace `publisher` with your own publisher ID.

Only files listed in `.vscodeignore` are packaged. When you add a runtime file or
dependency outside `media/` and `out/`, add it there. Run `npx vsce ls` to check
the package contents.

## Development

1. Run `npm install`.
2. Set `reviewGitChanges.developmentWorkspace` in `.vscode/settings.json` to the folder to open in the Extension Development Host. The local `.vscode/settings.json` is ignored by Git.
3. Open this folder in VS Code and press F5 to start debugging in the Extension Development Host.
4. Open **Review Git Changes**, select a changed file, and use the diff editor's comment gutter to add a thread. Try replying and resolving it, then confirm the unresolved count appears and disappears in the file tree. Reopen the diff to verify comments persist.
5. In Copilot Chat agent mode, enable the comment tools. Ask the agent to list the active review's comments and reply to one using its thread ID; confirm the reply is visible in the diff.

## License

The project is licensed under the MIT License (see `LICENSE`). Bundled
Codicons are separately licensed; see `THIRD_PARTY_NOTICES.md`.
