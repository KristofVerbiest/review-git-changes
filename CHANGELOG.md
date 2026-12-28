# Changelog

Versions with an odd second number, such as 0.5.2, are pre-releases.

## 0.5.3 (pre-release) - 2026-12-28

### Added

- A branch review says when your workspace is on another branch, and when you have uncommitted changes
  that are not included.
- Copilot is told when the workspace differs from the code that you review.

### Changed

- Ctrl+Enter submits a comment (Cmd+Enter on a Mac), and Enter adds a line, as in other comment boxes in
  VS Code. Before, Enter submitted it.

### Removed

- Reviewing a single commit. Review its branch instead.

### Fixed

- **Open file** opens the reviewed version of a file when its branch is not checked out, instead of the
  file in your workspace.
- The view no longer says that there is no Git repository when you closed the list of repositories
  without choosing one.

## 0.5.2 (pre-release) - 2026-12-27

### Added

- The list of branches marks the active branch, and shows how many commits a local branch is ahead
  of or behind its remote branch. Branches without a remote are marked too.

### Changed

- **Branch** starts with the branch that is checked out. The review follows when you check out
  another branch, unless you selected a different branch to review.

### Fixed

- File names stay readable in a narrow side bar, and the view no longer scrolls horizontally.

## 0.5.1 (pre-release) - 2026-12-27

### Added

- Review a remote branch without checking it out.
- Local and remote branches are in one list that you can search, with folders for names that contain
  a slash. The same list is used to choose what a branch is compared with.

### Fixed

- The menu with view configs no longer closes right after it opens.

## 0.5.0 (pre-release) - 2026-12-26

### Added

- Divide the changed files into your own groups, for example to put the most important changes first
  and generated code last. You define the groups in a view config: a file in your repository that you
  can share with your team.

## 0.4.0 - 2026-12-25

The features of the 0.3 pre-releases:

- Review local changes, a branch or a commit.
- Tick off files and folders as you review them.
- Comment on lines in the diff, and reply to, resolve or reopen comments.
- Let Copilot read your comments and reply to them.
- See the added and removed lines and the number of comments for each file.
