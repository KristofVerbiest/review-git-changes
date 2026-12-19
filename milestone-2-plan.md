# Milestone 2: Git comparison engine

## Goal

Provide a tested, read-only source of changed-file metadata and revision-specific file content for branch, commit, and uncommitted review modes. This milestone supplies data to later UI work; it does not add a review interface or open editor diffs.

## Plan

1. Define the comparison and changed-file data model that the later review interface will consume. Include the comparison identity, file path and status, and a way to resolve each side's content without relying on the currently checked-out revision.
2. Decide and document how to use VS Code's built-in Git extension and locally available Git tooling. Keep repository detection consistent with milestone 1, use safe argument-based Git invocation if commands are needed, and avoid changing the checkout or index while reading comparisons.
3. Implement branch comparison by resolving the selected branch and base branch, finding their merge base, and comparing that base with the selected branch. Return a clear unavailable/error result when either ref cannot be resolved or no merge base exists.
4. Implement commit comparison from the selected commit to its first parent, including revision-correct file contents for commits that are not checked out. Report commits without a parent clearly rather than substituting a different comparison.
5. Implement uncommitted-change collection for staged and unstaged changes. Preserve enough status and content information to represent additions, modifications, deletions, and renames accurately without silently dropping one side of the working-tree changes.
6. Add focused tests using temporary local Git repositories. Cover branch merge-base comparisons, no merge base, commit-versus-parent on a non-checked-out commit, staged and unstaged changes, file operations, and repository/ref errors.

## Evaluation gate

- Each mode returns the correct changed-file set and the content for the compared revisions, including historical branch/commit revisions.
- Branch comparisons always use the merge base; no merge base makes the comparison unavailable with a clear reason.
- Staged and unstaged changes are both represented.
- Reading review data does not alter the working tree or index.
- Focused tests pass, and Git/repository errors are surfaced rather than appearing as empty successful results.
- Review the milestone's files and behavior; make any requested adjustments before committing.

The precise model and API should remain limited to what the later review interface needs. Rendering, navigation UI, and viewed-file state belong to subsequent milestones.
