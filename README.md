# Review Git Changes

Local-first VS Code extension for reviewing Git changes.

## Features

- Review local changes, branch comparisons, and commits.
- Browse changed files in a directory tree and open single-file or multi-file diffs.
- Mark reviewed files with cascading folder checkboxes, with state remembered for each comparison.
- Navigate from a changed file into the file in the local checkout.

The extension reads local Git data and does not integrate with Azure DevOps or
other Git hosting providers.

## Install from a VSIX

1. Install Node.js and run `npm ci`.
2. Run `npm test`.
3. Run `npm run package:vsix`.
4. In VS Code, open the Extensions view, select **...**, then **Install from VSIX...** and choose the generated `.vsix` file.

To publish to the Visual Studio Marketplace, first register a publisher and
replace the `publisher` value in `package.json` (`local`) with that publisher's
ID. Update the version for each release, then publish using the
[VS Code publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).

## Development

1. Run `npm install`.
2. Set `reviewGitChanges.developmentWorkspace` in `.vscode/settings.json` to the folder to open in the Extension Development Host. The local `.vscode/settings.json` is ignored by Git.
3. Open this folder in VS Code and press F5 to start debugging in the Extension Development Host.

## License

The project is licensed under the MIT License (see `LICENSE`). Bundled
Codicons are separately licensed; see `THIRD_PARTY_NOTICES.md`.
