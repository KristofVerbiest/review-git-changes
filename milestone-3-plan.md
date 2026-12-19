# Milestone 3: Review interface

## Goal

Connect the Git comparison engine to a native VS Code review experience: select a local review mode and comparison, browse changed files, and open the correct before/after content in VS Code's diff editor.

## Plan

1. Review the VS Code APIs and existing extension structure. Use a native TreeView for the changed-file list and read-only virtual documents for revision content, avoiding a separate webview UI.
2. Add a review-start flow for selecting the repository and review mode. Let users select both local branches for a branch comparison, select a commit from repository history (with a way to enter an older commit if it is not in the initial list), or start an uncommitted review. Reuse the comparison engine and keep Git operations read-only.
3. Add the minimum branch and recent-commit discovery needed by the selection flow. Keep the existing comparison engine responsible for calculating comparison data.
4. Populate the TreeView with a hierarchical directory structure matching repository paths, placing each changed file under its parent directories rather than flattening the list. Show statuses and staged, unstaged, and untracked layers distinctly so the same path can appear in more than one change layer. Provide a clear empty state and a way to start or refresh a review.
5. Register a read-only content provider for the before/after sides and open a side-by-side VS Code diff when a changed file is selected. Preserve filenames/extensions for language association, handle additions and deletions as empty sides, and identify the comparison in the diff title.
6. Handle binary or otherwise non-text files explicitly: use native VS Code rendering where supported, otherwise report that a text diff is unavailable rather than showing corrupted content.
7. Add focused tests for review-tree mapping and virtual document lookup. Manually validate the command flow, changed-file view, and diffs in a VS Code development host for all three review modes using the separate fixture described in [test-repository-plan.md](./test-repository-plan.md).
8. Update the development README with the review workflow.

## Evaluation gate

- Users can start branch, commit, and uncommitted reviews from the extension and browse the resulting changed files.
- Changed files are nested under directory nodes that match their repository paths.
- Branch and commit diffs show the engine's exact revision content, even when those revisions are not checked out.
- Uncommitted staged, unstaged, and untracked entries remain distinguishable, including duplicate paths across layers.
- Selecting a file opens the expected before/after diff with a useful filename and comparison title.
- Binary or unsupported content is handled explicitly; repository and Git errors are visible and not presented as empty reviews.
- Focused tests pass, and the key flows are verified in a VS Code development host.
- Review the milestone's files and behavior; make any requested adjustments before committing.

Viewed-file state and historical-revision code navigation are not part of this milestone.
