# Review Git Changes

This extension makes it easier to review Git changes in VS Code. Use it to check your own
work or an agent's before you commit, or to review a whole branch, with or without a pull
request.

It adds these features to VS Code:

- **Review a whole branch:** see everything that changed in a branch, just like your local
  changes or a single commit.
- **Review the work of others:** review a branch that someone else pushed, without having to check it out.
- **Track your progress:** tick off files and folders as you review them. When a file changes
  again, its tick disappears.
- **Comment on lines:** leave comments in the diff, and reply to, resolve or reopen them.
- **Work with Copilot:** let it read your comments, fix the code and reply.
- **Group files your way:** put the most important changes first, and generated code last.
- **See the size of a change:** the file tree shows the added and removed lines and the number
  of comments for each file.

It works on the Git repository on your computer: no account or pull request is needed.

## Getting started

1. Open the **Source Control** view and expand **Review Git Changes**.

   <img src="docs/images/open-view.png" alt="The Review Git Changes view in Source Control" width="348">

2. Choose **Local changes**, **Branch**, or **Commit**.

   <img src="docs/images/choose-review.png" alt="A branch review with its changed files" width="300">

3. Click a file to open its diff. Changes that are not staged can be edited in the diff
   itself.

   <img src="docs/images/open-diff.png" alt="The diff of a file, next to the changed files" width="800">

4. To comment, click the **+** beside a line number. Press Enter to submit, or
   Shift+Enter for a new line.

   <img src="docs/images/add-comment.png" alt="Writing a comment below a line in the diff" width="514">

5. Tick a file or folder when you have reviewed it.

   <img src="docs/images/tick-files.png" alt="Two reviewed files with a tick, and a file with a comment" width="300">

## Review a branch of someone else

Choose **Branch**, and click the name of the branch to choose another one. The list shows your local
branches first, and then the remote ones. Opening it fetches the latest branches. Type any part of a
name to search. Your own branch and files stay as they are.

Refresh the view to get new commits. Your comments and ticks stay, except the ticks of files that
changed. Comments are only for you and Copilot: the author of the branch does not see them.

## Group the changed files

Not every change matters equally. Divide the changed files into your own groups, for example by
impact: specs first, then the business logic, and generated code last. You then see at a glance
what a change is about, and review the most important files first.

<img src="docs/images/groups.png" alt="Changed files in the groups Specs, Business logic, Generated code and Other" width="300">

You define the groups in a **view config**: a small file in your repository that you can share with
your team. Click the layers icon in the title bar of the view to create one. It starts with an
example that explains itself, so you can change it yourself or ask an AI agent to do it.

## Use with Copilot

1. In Copilot Chat's agent mode, open **Select Tools** and enable **Get Comments**
   and **Reply to Comment**.
2. Ask, for example: *"Read my review comments, fix the issues, and reply to each
   one."*

The tools work with Copilot Chat in VS Code, not with the hosted GitHub Copilot coding agent.

## Good to know

- Click the name of a folder or group to see the changes of all its files together. Without
  groups, **All changes** shows everything.
- Staged and unstaged files are shown in one tree, not in separate lists as in VS Code, so you
  see all your local changes at once. A file with both kinds of changes is listed twice, marked
  **staged** and **unstaged**.
- To delete many comments at once, use the **...** menu of the view.
- Comments are stored in your VS Code workspace. They are not posted to
  GitHub, Azure DevOps, or any other Git host.
- If you use the Copilot tools, your comments are shared with Copilot.

## Requirements

VS Code 1.100 or newer, and Git.

## Feedback

Report problems or suggest ideas on
[GitHub](https://github.com/KristofVerbiest/review-git-changes/issues).

## License

[MIT](https://github.com/KristofVerbiest/review-git-changes/blob/master/LICENSE).
The bundled Codicons have a
[separate license](https://github.com/KristofVerbiest/review-git-changes/blob/master/THIRD_PARTY_NOTICES.md).
