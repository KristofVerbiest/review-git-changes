# Review Git Changes

This extension makes it easier to review Git changes in VS Code. Use it to check your own
work or an agent's before you commit, or to review a whole branch, with or without a pull
request.

It adds these features to VS Code:

- **Review a whole branch:** see everything that changed in a branch, just like your local
  changes.
- **Review the work of others:** review a branch that someone else pushed, without having to check it out.
- **Track your progress:** tick off files and folders as you review them. When a file changes
  again, its tick disappears.
- **Comment on lines:** leave comments in the diff, for yourself or for an AI agent.
- **Work with any agent:** let it answer your comments, or create comments itself.
- **Group files your way:** put the most important changes first, and generated code last.
- **See everything in one list:** the file tree shows the added and removed lines of each file, and
  the comments on it.

It works on the Git repository on your computer: no account or pull request is needed.

## Getting started

1. Open the **Source Control** view and expand **Review Git Changes**.

   <img src="docs/images/open-view.png" alt="The Review Git Changes view in Source Control" width="348">

2. Choose **Local changes** or **Branch**.

   <img src="docs/images/choose-review.png" alt="A branch review with its changed files" width="300">

3. Click a file to open its diff. Changes that are not staged can be edited in the diff
   itself.

   <img src="docs/images/open-diff.png" alt="The diff of a file, next to the changed files" width="800">

4. To comment, click the **+** beside a line number.

   <img src="docs/images/add-comment.png" alt="Writing a comment below a line in the diff" width="514">

5. Tick a file or folder when you have reviewed it.

   <img src="docs/images/tick-files.png" alt="Two reviewed files with a tick, and a file with a comment" width="300">

## Review a branch of someone else

Choose **Branch**, and click the name of the branch to choose another one. The list shows your local
branches first, and then the remote ones. Opening it fetches the latest branches. Type any part of a
name to search. Your own branch and files stay as they are.

Refresh the view to get new commits. Your comments and ticks stay, except the ticks of files that
changed. Comments are only for you and your agents: the author of the branch does not see them.

## Group the changed files

Not every change matters equally. Divide the changed files into your own groups, for example by
impact: specs first, then the business logic, and generated code last. You then see at a glance
what a change is about, and review the most important files first.

<img src="docs/images/groups.png" alt="Changed files in the groups Specs, Business logic, Generated code and Other" width="300">

You define the groups in a **view config**: a small file in your repository that you can share with
your team. Click the layers icon in the title bar of the view to create one. It starts with an
example that explains itself, so you can change it yourself or ask an AI agent to do it.

## Let an agent answer your comments

Each comment is a small text file in your repository, which Git ignores. Any AI agent that can read and
change files there can answer it, in VS Code or in a terminal.

1. Click the link icon of a comment to copy the path of its file. To give your agent all
   comments, use the link icon above the changed files.
2. Paste it in the chat with your agent, and say what to do. For example:
   *Respond to these comments, and fix the issues:* `.review-git-changes/comments/`

The reply appears below your comment, and the icon of the comment in the view shows
who wrote last: you or the agent.

<img src="docs/images/agent-reply.png" alt="A comment in the diff, with the reply of an agent" width="514">

An agent can also write comments itself. Copy the path with the same link icon above the changed files, also when
there are no comments yet, and ask for example: *Review the changes in this branch, and write your comments in*
`.review-git-changes/comments/`. A `README.md` in that folder tells the agent how.

## Go through the comments

The view lists each comment below its file. Click one to open it in the diff, or use the arrows above the
changed files to go to the next or previous one.

Click the check mark of a comment to resolve it when you are done with it. The arrows and your agent then skip it. Only
you decide that: a reply of an agent does not resolve a comment. You can also delete a comment, and undo that in the view
until you dismiss the message or close VS Code.

## Good to know

- Images open in a diff too, with the old and the new one next to each other. They cannot have comments,
  and are left out when you open the changes of a folder.
- Click the name of a folder or group to see the changes of all its files together. Without
  groups, **All changes** shows everything.
- Staged and unstaged files are shown in one tree, not in separate lists as in VS Code, so you
  see all your local changes at once. A file with both kinds of changes is listed twice, marked
  **staged** and **unstaged**.
- Comments on files that are not changed are listed below the changed files.
- VS Code does not show comments on removed lines in an inline diff, only when both sides are next to each other.
- Comments are reminders for the review that you are doing, and do not belong to a branch. When you switch to
  another review, they stay, and the view says that they may be about another branch.
- Comments are stored in `.review-git-changes/comments/` in your repository. They are not posted to
  GitHub, Azure DevOps, or any other Git host. `git clean -x` deletes them, like other ignored files.

## Requirements

VS Code 1.100 or newer, and Git.

## Feedback

Report problems or suggest ideas on
[GitHub](https://github.com/KristofVerbiest/review-git-changes/issues).

## License

[MIT](https://github.com/KristofVerbiest/review-git-changes/blob/master/LICENSE).
The bundled Codicons have a
[separate license](https://github.com/KristofVerbiest/review-git-changes/blob/master/THIRD_PARTY_NOTICES.md).
