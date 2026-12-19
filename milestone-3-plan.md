# Milestone 3: Review interface

## Goal

Connect the Git comparison engine to the Source Control review view: choose a review mode and comparison from inline dropdowns, browse changed files, and open the correct before/after content in VS Code's diff editor.

## Plan

1. Use a Source Control `WebviewView` so the view can have a fixed **Change review** title and real mode/branch/commit dropdowns above the changed-file tree.
2. Provide mode selection in the order Local changes, Branch changes, Commit changes. Start the selected review when a mode or comparison dropdown value changes.
3. In branch mode, provide dropdowns for the branch being reviewed and the target/base branch. Default the reviewed branch to the current local branch, and prefer `develop`, then `main`, as the target when available. Continue using the Git comparison engine's merge-base behavior.
4. In commit mode, populate a dropdown with all commits reachable from the current local branch. Compare the selected commit with its parent.
5. Render changed files in a hierarchical directory structure matching repository paths. Keep staged, unstaged, and untracked entries distinct, including repeated paths, and show clear loading, empty, and error states. Expand directories by default and omit explicit folder/file icons.
6. Register a read-only content provider for the before/after sides and open a side-by-side VS Code diff when a changed file is selected. Preserve filenames/extensions for language association, handle additions and deletions as empty sides, and identify the comparison in the diff title.
7. Refresh the active review automatically when VS Code detects repository state changes. Handle binary or non-UTF-8 files with a clear warning rather than showing corrupted text.
8. Add focused tests for branch-specific commit listing and hierarchical tree mapping. Manually validate the dropdown flow, changed-file view, and diffs in a VS Code development host for all three review modes using the separate fixture described in [test-repository-plan.md](./test-repository-plan.md).

## Evaluation gate

- The Source Control review view is titled **Change review** and presents the three review modes in the specified order.
- Branch mode defaults to the current local branch and a `develop` or `main` target when available; commit mode lists commits from the current branch.
- Changing mode or comparison dropdowns starts the corresponding review.
- Changed files are nested under directory nodes that match their repository paths.
- Branch and commit diffs show the engine's exact revision content, even when those revisions are not checked out.
- Uncommitted staged, unstaged, and untracked entries remain distinguishable, including duplicate paths across layers.
- Selecting a file opens the expected before/after diff with a useful filename and comparison title.
- Binary or unsupported content is handled explicitly; repository and Git errors are visible and not presented as empty reviews.
- Focused tests pass, and the key flows are verified in a VS Code development host.
- Review the milestone's files and behavior; make any requested adjustments before committing.

Viewed-file state and historical-revision code navigation are not part of this milestone.
