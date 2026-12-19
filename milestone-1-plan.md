# Milestone 1: Extension foundation

## Goal

Create the VS Code extension project and establish the basic extension structure, including a verified way to identify the local Git repository for the current workspace.

## Plan

1. Inspect the workspace and choose a minimal extension setup and existing project conventions; avoid adding unrelated features or dependencies.
2. Scaffold the extension manifest, source structure, build scripts, and test setup.
3. Add activation and a small command that detects and reports the local Git repository for the current workspace.
4. Handle the basic repository-detection cases: no open workspace, a workspace that is not a Git repository, and a Git repository opened at its root or a subdirectory.
5. Add focused tests for repository detection and document how to launch the extension in a VS Code development host.

## Evaluation gate

- The extension builds and launches in a VS Code development host.
- The command identifies the expected local repository, including when a subdirectory is open, and gives a clear result when no repository is available.
- Focused tests pass.
- Review the milestone's files and behavior; make any requested adjustments before committing.

This milestone establishes the extension foundation only. Git comparisons, diff views, and viewed-file state belong to later milestones.
