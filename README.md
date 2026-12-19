# Git Change Review

Local-first VS Code extension for reviewing Git changes.

## Development

1. Run `npm install`.
2. Open this folder in VS Code and press F5 to launch the extension in a development host.
3. In the development host, run **Git Change Review: Show Current Repository** from the Command Palette.
4. Run `npm test` to compile the extension and run its focused repository-detection tests.

The current command reports the Git repository associated with the active editor's workspace folder. If there is no active editor in a multi-root workspace, it prompts for a folder. Repository discovery uses VS Code's built-in Git extension.
