# Changelog

Versions with an odd second number, such as 0.5.2, are pre-releases.

## 0.5.7 (pre-release) - 2026-12-30

### Added

- An AI agent can write new comments, and not only answer yours. Choose **Copy Comments Path for Your Agent**
  in the **…** menu of the view, and ask your agent for a review. A `README.md` in the folder tells it how.
- Each comment is listed below its file in the view. Click it to open it in the diff, or use its buttons to copy its path,
  resolve it or delete it. Comments on files that are not changed are listed at the end.
- Mark a comment as resolved, in the view or in the diff. Its file says so too, so that an agent can skip it.
- Go to the next or previous comment that is not resolved, with the arrows above the changed files.
- A comment of an agent can have any title, which is shown in the view.
- A **Get Started** page explains what you can do. Open it from the **…** menu of the view.
- You and the agent have your own icons, in the diff and in the view.

### Changed

- Comments no longer belong to a branch: all comments are shown in every review. When you switch to another
  review while there are comments, the view says that they may be about another branch.
- All comments are stored directly in `.review-git-changes/comments/`, without a folder for each branch.
- The link icons copy a path as inline code, so that it stands out in a chat.
- A comment file has the file and lines after `File:`, and no longer in its title.

### Fixed

- On Linux, answers of an agent sometimes did not appear until a refresh, when the folder with comments was new.

### Removed

- Comments that you wrote with an earlier version are no longer shown. Their files stay in
  `.review-git-changes/comments/`.
- The count of comments on other branches.
- The count of answered comments. The icon of each comment shows who wrote last instead.
- The link from the number of comments to the **Comments** panel.

## 0.5.6 (pre-release) - 2026-12-28

### Added

- Click the number of comments on other branches to see their files in the Explorer.

### Changed

- Comments are stored in a folder for each branch, in `.review-git-changes/comments/`. The link icon above the
  changed files now copies only the comments of the review, and not those on other branches.
- View configs are stored in `.review-git-changes/views/`. Move your own view configs from
  `.review-git-changes/` to that folder to keep using them.

### Removed

- Comments that you wrote with an earlier version are no longer shown. Their files stay in
  `.review-git-changes/comments/`.

## 0.5.5 (pre-release) - 2026-12-28

### Added

- The message about deleted comments has a check mark to dismiss it.

## 0.5.4 (pre-release) - 2026-12-28

### Added

- Any AI agent can read and answer your comments, and not only Copilot. Each comment is now a file in
  `.review-git-changes/comments/` in your repository, which Git ignores. Copy its path with the link icon,
  and paste it in the chat with your agent.
- The view counts the comments of the review, how many are answered, and those on other branches. Click the
  number to see all comments of the review in the **Comments** panel of VS Code.
- Deleting comments can be undone in the view.
- Changed images open in a diff, with the old and the new image next to each other.

### Changed

- Comments belong to the branch that you wrote them on, so they stay when you commit local changes.
- **Delete** replaces **Resolve**: there are no resolved comments that stay.
- **Delete All** is next to the number of comments, instead of in the **...** menu of the view.

### Removed

- Comments that you wrote with an earlier version are no longer shown.
- The tools for Copilot. It can use the files instead, like other agents.
- The group with unchanged files that have comments. These comments are in the **Comments** panel.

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
