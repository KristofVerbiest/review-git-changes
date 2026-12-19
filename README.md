# Git Change Review

Local-first VS Code extension for reviewing Git changes.

## Development

1. Run `npm install`.
2. Open this folder in VS Code and press F5 to launch the extension in a development host.
3. In the development host, run **Git Change Review: Start Review** from the Command Palette, or use the controls in the Source Control panel's **Git Change Review** view.
4. Choose branch changes, commit changes, or uncommitted changes. Branch mode asks for the branch and base branch; commit mode lists recent commits and allows entering another commit ID or ref.
5. Expand directory nodes in the changed-file tree and select a file to open its before/after diff. Use **Git Change Review: Refresh Review** to reload the active comparison.
6. Run `npm test` to compile the extension and run its focused tests.

The current command reports the Git repository associated with the active editor's workspace folder. If there is no active editor in a multi-root workspace, it prompts for a folder. Repository discovery uses VS Code's built-in Git extension.

The comparison engine uses local Git commands to read branch, commit, and uncommitted changes. It compares branches from their merge base, commits to their first parent, and reports staged and unstaged changes separately. The review interface displays text diffs; binary or non-UTF-8 files are reported as unsupported rather than shown as corrupted text.
