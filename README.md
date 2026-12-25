# Review Git Changes

Review your Git changes in VS Code. Browse what changed,
leave comments on the diff, tick off files as you go, and let Copilot read and
answer your comments.

Your reviews are stored on your computer: no account or pull request is needed.

## Features

- **Review what you want:** your local changes, what happened in a branch, or a
  single commit.
- **See the whole change at a glance:** a file tree shows the status, added and
  removed lines, and number of comments for each file.
- **Track your progress:** tick files or whole folders as reviewed.
- **Open one diff or many:** click a file to see its diff, or a folder name to see
  all its changes together.
- **Edit while you review:** changes that are not staged can be edited in the diff
  itself.
- **Comment on lines:** reply to, edit, resolve, reopen, or delete comment threads.
- **Work with Copilot:** agents can read your comments and reply to them.

## Getting started

1. Open a folder that contains a Git repository.
2. Open the **Source Control** view and expand **Review Git Changes**.
3. Choose **Local changes**, **Branch**, or **Commit**.
4. Click a file to open its diff.
5. To comment, click the **+** beside a line number. Press Enter to submit, or
   Shift+Enter for a new line.

## Use with Copilot

1. In Copilot Chat's agent mode, open **Select Tools** and enable **Get Comments**
   and **Reply to Comment**.
2. Ask, for example: *"Read my review comments, fix the issues, and reply to each
   one."*

The tools work with Copilot Chat in VS Code, not with the hosted GitHub Copilot coding agent.

## Good to know

- To delete many comments at once, use the **...** menu of the view.
- Comments are stored in your VS Code workspace. They are not posted to
  GitHub, Azure DevOps, or any other Git host.
- If you use the Copilot tools, your comments are shared with Copilot.
- A branch is compared with the main branch it split off from, such as `origin/develop`.
  Click **Change** if you want to compare it with another branch.
- Opening a branch review fetches that remote branch, so the review is up to date. Without
  a connection, the review still works and shows a warning.

## Requirements

VS Code 1.100 or newer, and Git.

## Feedback

Report problems or suggest ideas on
[GitHub](https://github.com/KristofVerbiest/review-git-changes/issues).

## License

[MIT](https://github.com/KristofVerbiest/review-git-changes/blob/master/LICENSE).
The bundled Codicons have a
[separate license](https://github.com/KristofVerbiest/review-git-changes/blob/master/THIRD_PARTY_NOTICES.md).
