# VS Code Review Git Changes

## Purpose

Build a VS Code extension for reviewing local Git changes with the code navigation and workspace context available in VS Code.

## User problem

- Azure DevOps pull request review provides a useful example of an organized changed-file view, with per-file viewed state and inline review navigation.
- VS Code provides local change views and code navigation, including Go to Definition and access to surrounding files.
- Reviewers need the best of both worlds: the view that Azure DevOps provides, with the local code navigation of VS Code.

## Goals

- Review changes from within VS Code.
- Make it easy to navigate from a change into related code in the local checkout.
- Support reviewing branch, commit, and uncommitted changes.

## Out of scope for the initial version

- Reimplementing general-purpose local Git functionality already provided by VS Code.
- Pull request discovery, review comments, and integration with Git hosting providers.

## Review modes

The user should be able to select a review mode:

1. **Local changes** — inspect working-tree changes, including staged and unstaged changes where available, inside the extension.
2. **Branch changes** — compare the selected local branch with a target/base branch using their merge base.
3. **Commit changes** — compare a selected commit on the current branch with its parent.

## Functional requirements

### Diff and code navigation

- Keep the Source Control review view title as **Change review**.
- Place a review-mode dropdown under the title, ordered Local changes, Branch changes, then Commit changes.
- When Branch changes is selected, show dropdowns for the branch being reviewed and its target/base branch. Default the reviewed branch to the current local branch and prefer `develop`, then `main`, as the target when available.
- When Commit changes is selected, show a dropdown containing all commits reachable from the current local branch.
- Show the changed files for the selected review mode.
- Show added and removed line counts for text files with green up and red down indicators.
- Mark staged changes with a compact **S** badge and explanatory tooltip; untracked files use their existing **U** status.
- Mark binary and non-UTF-8 files with a compact warning icon and tooltip instead of displaying a large error message; skip them in multi-file diffs.
- Present changed files in a hierarchical directory tree that reflects their paths in the repository, rather than as a flat list.
- Group the review tree beneath one expanded **All changes** root.
- Open all changed descendant files together in a Multi-file Diff Editor when a directory label is selected.
- Show an Open File action on hovered or selected file rows to open the corresponding file from the local checkout.
- Automatically refresh the active review when VS Code detects changes to its Git repository.
- Open file changes in an editor diff view.
- Allow the reviewer to navigate to related files and symbols using VS Code's normal editor features where possible.
- Keep the displayed diff aligned with the selected branch or commit, rather than silently showing different file contents from the current checkout.
- Clearly indicate the comparison source and baseline.
- Branch comparisons always use the merge base of the selected branch and target/base branch.
- If no merge base exists, branch comparison is unavailable and the extension must report that clearly.

### Viewed-file state

- Viewed-file state is associated with the local checkout and persists across VS Code sessions.

## Revision and navigation considerations

The extension is based on the current local checkout. Code navigation and language features apply only to the current repository state. When reviewing an older or otherwise non-checked-out commit, the extension still shows the correct revision's diff, while code navigation resolves against the current checkout. Users who need navigation against a historical revision must create a separate worktree or otherwise check out that revision themselves.

## Non-functional requirements

- Use the user's existing local repository; do not require a separate clone for basic review.
- Use locally available Git tooling and VS Code's existing repository integration where possible.
- Report repository and Git errors clearly.
- Avoid changing the working tree when inspecting branches or commits.

## Initial scope proposal

1. Validate local repository detection and the three review modes.
2. Implement changed-file lists and editor diffs for branch and commit comparisons.
3. Implement uncommitted changes inside the extension.
4. Implement persistent, local viewed-file state.

## Acceptance criteria

- A user can select a branch comparison and see its changed files and diffs against the configured base.
- A user can select a commit and see the changes introduced by that commit.
- The Source Control review view is titled **Change review** and presents the three review modes in the specified order.
- Branch mode defaults to the current local branch and a `develop` or `main` target when available; commit mode lists commits from the current branch.
- Changed files appear under directory nodes matching their repository paths.
- A user can inspect uncommitted changes without losing existing VS Code Source Control functionality.
- Diff content corresponds to the selected comparison, including when reviewing a commit that is not checked out.
- Users can mark a file as viewed or not viewed in every review mode.
- Viewed-file state persists across VS Code sessions and remains associated with the local repository and review target or comparison.
- Errors do not appear as successful or empty reviews; the user receives a clear explanation.

## Effort estimate

Rough estimates for one experienced VS Code/TypeScript developer:

- Local review MVP (branch, commit, and uncommitted modes): approximately 1–2 weeks.
- Polished, tested extension: approximately 2–4 weeks overall.

These are planning estimates, not commitments. Historical-revision navigation and viewed-file persistence are the main uncertainties.
