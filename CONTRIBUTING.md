# Contributing

## Set up

1. Install Node.js and Git.
2. Run `npm ci`.
3. In `.vscode/settings.json`, set `reviewGitChanges.developmentWorkspace` to the
   folder to open while debugging. Git ignores this settings file.
4. Open this folder in VS Code and press F5 to start the Extension Development Host.

## Test

Run `npm test` to compile the extension and run the automated tests.

These tests do not cover the VS Code UI, so also check your change by hand:

1. Open **Review Git Changes** and select a changed file.
2. Add a comment from the diff editor's gutter, reply to it, and resolve it. Check
   that the comment counts in the file tree change.
3. Reopen the diff and check that the comments are still there.
4. In Copilot Chat's agent mode, enable the comment tools. Ask the agent to list
   the comments and reply to one, then check that the reply appears in the diff.

## Build and install a VSIX

1. Run `npm run package:vsix`, which also runs the tests. For a pre-release, run
   `npm run package:vsix:prerelease`.
2. In the VS Code Extensions view, select **...**, then **Install from VSIX...**,
   and choose the generated file.

Only files listed in `.vscodeignore` are packaged. When you add a runtime file or
dependency outside `media/` and `out/`, add it there. Run `npx vsce ls` to check the
package contents.

`README.md` is shown on the extension's gallery page, so keep developer information
in this file.

## Publish

The extension uses the `kristofverbiest` publisher ID, set in `package.json`. Update
the version, then follow the
[VS Code publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
To publish a fork, replace `publisher` with your own publisher ID.
