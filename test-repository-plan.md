# Test repository plan

## Purpose

Create a separate, deterministic local Git repository to use as the workspace in the VS Code extension development host. Keep it separate from the extension source repository so the host can open the test workspace independently while loading the extension from its development path.

The fixture should make it easy to inspect known comparisons manually. Automated tests should continue creating disposable repositories so they can freely change branches and working-tree state without altering this fixture.

## Repository contents and history

Create a small sample project with realistic nested folders, for example:

```text
README.md
src/
  app.ts
  features/
    review.ts
docs/
  guide.md
assets/
  sample.bin
```

Use short, distinct, UTF-8 text contents in each revision so the expected before/after diff is immediately recognizable. Include at least one path containing spaces.

Seed the history and local branches with a reproducible script or documented sequence:

1. Create a shared base commit on `main` containing the initial nested files.
2. Create `feature/review-demo` from that commit. Modify a tracked file, add a nested file, delete a file, and rename a file while preserving its contents. Commit the changes.
3. Advance `main` with a separate change after the shared base. This confirms branch comparison uses the merge base and does not include base-only changes.
4. Leave `main` checked out, so the feature commit is available to select but is not the current checkout.
5. Create an orphan branch named `unrelated-history` with a single commit to exercise the no-merge-base error.

Commit subjects should clearly identify the intended demo scenarios, and the fixture instructions should list expected changed paths and contents for `main` versus `feature/review-demo`.

## Working-tree scenarios

Keep the canonical fixture checkout clean and committed. Provide a script or instructions to prepare a **disposable copy** for each manual uncommitted review scenario:

- Staged modification and staged addition.
- Unstaged modification and unstaged deletion.
- An untracked file in a nested directory, including a filename with spaces.
- The same path staged with one content and then modified again unstaged, to show both layers separately.
- A rename staged in the index.
- Unresolved merge conflicts, to verify the extension reports that it cannot present a normal uncommitted review.

Any preparation or cleanup commands must operate only on the disposable copy and must clearly identify that path. Do not use a reset or cleanup command against the canonical fixture or the extension repository.

## Binary and empty-change cases

- Include a small binary asset with a NUL byte so the text-diff warning can be checked.
- Include at least one comparison with no changed files, such as comparing `main` to itself.
- Ensure the fixture has a root commit so selecting it demonstrates the clear “commit has no parent” result.

## Development-host workflow

- Document how to launch the extension from its source directory while opening this fixture as the development-host workspace. Keep machine-specific absolute paths out of committed configuration; accept or document the local extension path as a launch parameter.
- Verify the review-start command and the Explorer review view are available in the host.
- Walk through branch, commit, and uncommitted modes, expand nested directory nodes, open text diffs, and confirm the binary warning and expected errors.
- Keep fixture setup deterministic so it can be recreated if the repository becomes dirty or corrupted.

## Completion criteria

- A clean fixture checkout can be recreated from the documented setup.
- Branch and commit scenarios expose known paths and content with `main` checked out.
- The unrelated branch exercises no-merge-base handling.
- Disposable working-tree scenarios cover staged, unstaged, untracked, repeated-path, rename, and conflict states without affecting the fixture.
- The fixture can be opened as the development-host workspace while the extension is loaded from its separate source directory.
