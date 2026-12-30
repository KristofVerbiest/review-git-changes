# Design

How the extension is built, and why. For what we think makes it a good extension, see the
[product principles](principles.md). For how it is tested, see [testing.md](testing.md).
For setup, see [CONTRIBUTING.md](../CONTRIBUTING.md), and for publishing, see [releasing.md](releasing.md).

- [Design principles](#design-principles)
- [Context](#context)
- [Concepts](#concepts)
- [Layers](#layers)
- [Flows](#flows)
- [State](#state)
- [Design decisions](#design-decisions)

## Design principles

- **Use what VS Code has.** Do not build again what it already offers.
- **Keep logic apart from VS Code.** Most code can then be tested without it.

## Context

Review Git Changes is a VS Code extension for reviewing local Git changes, without a pull
request. It adds a view with the changed files, where the user opens diffs, comments on lines
and ticks files as reviewed. Each comment is a small file in the repository, so any agent can read it
and answer in it.

```mermaid
flowchart TD
  user([User])
  agent([Agent])

  subgraph vscode [VS Code]
    extension[This extension:<br/>Review Git Changes]
    editors[Diff editors and<br/>comment threads]
    gitExtension[Built-in Git extension]
  end

  git[(Git repository)]
  files[(Comment files)]

  user -->|chooses what to review,<br/>ticks files| extension
  user -->|reads, comments| editors
  agent -->|reads and answers comments| files
  extension <-->|comments| files
  extension <-->|documents, comments| editors
  gitExtension -->|repository found or changed| extension
  extension -->|fetch| gitExtension
  extension -->|git commands, file reads| git
  gitExtension --> git

  style extension fill:#e3f2fd,stroke:#1976d2,stroke-width:2px,color:#0d2b45
```

- The diff editors and comment threads are VS Code's own. The extension provides their content.
- The extension runs Git commands itself to find and read changes.
- The built-in Git extension is only used to find the repository, to hear about changes, and
  to fetch, because it can sign in to a remote.

## Concepts

There are two kinds:

- [The review](#the-review): what the user works on, from choosing what to review to commenting.
- [Configuration](#configuration): what the user sets up once, and then applies to every review.

### The review

Everything in this part belongs to a **review**: what is reviewed, what changed, which files are
reviewed, and the comment threads. The threads are those of the whole repository, so every review has the same ones.

```mermaid
flowchart TD
  %% Some versions of Mermaid draw groups from right to left, so the last one comes first here.
  review[Review]
  subgraph commenting [3 Commenting]
    threads[(Comment threads)] --> anchor[Thread anchor]
  end
  subgraph reviewing [2 Reviewing the changes]
    comparison[Comparison] --> files[Changed files]
    reviewed[(Reviewed files)]
  end
  subgraph choosing [1 Choosing what to review]
    target[Review target]
    base[Base]
  end
  review --> target
  target -->|for a branch| base
  review --> comparison
  review --> reviewed
  review --> threads
```

- Arrows mean "has". Reviewed files and comment threads are stored, and the changes are read from
  Git.
- A review is loaded again when something changes in the repository. What is stored is found again
  by its **review key**, which identifies the review by its target.

#### 1 Choosing what to review

| Term | Meaning |
| --- | --- |
| Mode | The kind of review: local changes or a branch |
| Review target | What the user chose to review: the mode, and the branch if there is one. Enough to open the same review again |
| Remote branch | A branch as it was last fetched from a remote. It can be reviewed without checking it out |
| Active branch | The local branch that is checked out. There is none during a rebase, for example |
| Upstream | The remote branch that Git links a local branch to. The list of branches says how many commits they differ |
| Base | The branch that a branch is compared with |
| Workspace difference | How the files in the workspace differ from the reviewed code: another commit is checked out, or there are uncommitted changes |

#### 2 Reviewing the changes

| Term | Meaning |
| --- | --- |
| Comparison | The list of changed files, without their contents |
| Side | The file before or after the change |
| Staging state | Whether a local change is staged, unstaged or untracked. A file with both staged and unstaged changes is listed twice |
| Reviewed file | A file that the user ticked, remembered by its path and a hash of its content |

What the two sides are in each mode:

| Mode | Before | After |
| --- | --- | --- |
| Local changes | The last commit for staged changes, and the index for the rest | The index for staged changes, and the files on disk for the rest |
| Branch | Where the branch split off from its base | The last commit of the branch |

#### 3 Commenting

| Term | Meaning |
| --- | --- |
| Comment thread | A comment with its replies, on one side of a file. Called "thread" for short. It exists until the user deletes it |
| Comment file | The Markdown file with a thread. It says where the comment is, and what the code was. An agent can write one with only the commented lines, and the extension writes line numbers and the lines around them too |
| Title | What a thread is called in the view. Any text that an agent wrote above it, or else the start of the first comment |
| Guide for agents | The `README.md` in the folder with comments. It says how to answer a comment and how to write a new one |
| Thread anchor | The commented lines and a few lines around them. Stored with the thread, to show it at the right lines after the code changes |
| Resolved thread | A thread that the user marked as done. Only the user does that, and nothing else changes it, such as a new reply |
| Last author | Who wrote last in a thread: the user or an agent. Its icon in the view shows this, but it says nothing about whether the thread is done |
| Switch | The review goes to another branch, also because that is checked out. Going between local changes and a review of the same branch is not a switch |
| Outdated thread | A thread whose commented code is gone. It is shown near the lines that were around it |

### Configuration

A view config belongs to the repository, not to a review. It only changes how the changed files are
arranged in the view.

| Term | Meaning |
| --- | --- |
| View config | A file in the repository that says how the changed files are shown. For now, only an ordered list of group rules |
| Group rule | The name of a group, with patterns that decide which files are in it. The first rule that matches a file counts |
| Group | What the user sees: changed files that belong together, in their folders. Files that match no rule are in the group "Other" |
| Default view | The changed files in their folders, without a view config. Only this one has a row for all changes |

## Layers

The extension has two parts that run separately and only exchange messages:

- **The view** (`media/`) is a webview: a web page inside VS Code. It has no access to Git or
  to files, and only draws what it receives.
- **The extension code** (`src/`) does everything else, and is divided into layers.

```mermaid
flowchart TD
  media["media/<br/>script and styles of the view"]
  ui["vscode/ and extension.ts<br/>everything that uses VS Code"]
  review["review/<br/>the current review"]
  storage["storage/<br/>what is remembered"]
  git["git/<br/>what changed"]
  core["core/<br/>text and comment logic"]

  media <-.->|messages| ui
  ui --> review
  ui --> storage
  review --> storage
  review --> git
  storage -.->|types only| git
  git --> core
```

To keep the diagram readable, it leaves out that `vscode/` also uses `git/`, and that every
layer can use `core/`.

| Folder | Responsible for | Does not |
| --- | --- | --- |
| `core/` | Decoding text, finding commented code again, reading and writing the text of a comment file, reading the text of a view config | Know about Git, storage or VS Code |
| `git/` | Running Git commands, and turning their output into comparisons and file contents | Know about comments or reviewed files |
| `storage/` | Saving reviewed files and choices, and the keys to find them. Reading and changing comment files, and reading and creating view configs | Decide what they mean for a review |
| `review/` | Combining a comparison with what is stored, and keeping it up to date | Know how a review is shown |
| `vscode/` | The view, diffs and comment threads | Contain logic that can work without VS Code |
| `media/` | Drawing the view and reporting what the user does in it | Keep review state, or decide what to show |

- Only `vscode/` and `extension.ts` import `vscode`. The other layers can therefore be tested
  without VS Code.
- A layer only uses the layers below it, also for types. `tests/layers.test.cjs` checks both
  rules.

### Main modules

The modules that carry the design. The others support them, and are named after what they do.

- **`comparison`** (`git/`): the entry point to Git for the other layers. Builds the two kinds of
  comparison.
- **`commentFile`** (`core/`): the format of a comment file. Refuses a file that it does not understand completely.
- **`threadAnchor`** (`core/`): finds commented lines again, and moves lines along with edits.
- **`threadPlacement`** (`review/`): decides in which files of a review a thread is shown, and where.
- **`threadList`** (`review/`): decides at which file each thread is listed in the view, so that each one is there once.
- **`commentSummary`** (`review/`): decides what to say to the user about the threads, such as how many there are.
- **`workspaceDifference`** (`review/`): decides how the workspace differs from the review, and how to say that
  to the user.
- **`commentFiles`** (`storage/`): owns the comment files. Keeps the threads of a repository in memory, and is the only
  module that changes the files.
- **`reviewStorage`** (`storage/`): reads and writes what is remembered about reviews, and checks its version.
- **`reviewSession`** (`review/`): owns the current review of one repository. The only module that decides
  when to load, refresh or fetch it, and which result is still wanted.
- **`reviewProvider`** (`vscode/`): connects the session to the view. Sends the state to it, and carries out
  what the user does there.
- **`reviewDocuments`** (`vscode/`): owns the documents in diffs. Keeps their content and threads up to date. Also
  lists the threads in files that are not open.
- **`reviewComments`** (`vscode/`): owns the comment threads on the screen, and saves what the user writes in them.

## Flows

### Load or refresh a review

```mermaid
sequenceDiagram
  participant V as View or Git extension
  participant P as reviewProvider
  participant S as reviewSession
  participant G as git/
  participant St as storage/
  participant D as reviewDocuments

  V->>P: other review target, or repository changed
  P->>S: select or refresh
  S->>G: branches and comparison
  G-->>S: changed files, without content
  S->>St: threads and reviewed files
  S->>G: contents of reviewed, commented and open files
  S-->>P: state changed
  P->>D: update open diffs and place threads
  P->>V: controls, tree and status
```

- Choosing another review target clears the old review. A refresh keeps it visible until the
  new one is ready.
- When the active branch is the review target and another branch is checked out, the refresh loads that
  one instead.
- A change during a refresh does not restart it, but causes one more refresh afterwards.
- Choosing a target during a load replaces that load, and the old result is ignored.
- What is checked out is read together with the comparison, except for local changes. When that fails, the
  review is shown without a message about the workspace.
- What is known locally is shown first, and then the remote is fetched. If that fails, the review stays,
  with a warning.
- A view config only changes how the tree is arranged, so choosing or editing one loads nothing again.
  Without a valid one, the default view is shown.

### Open a diff

```mermaid
sequenceDiagram
  participant V as View
  participant P as reviewProvider
  participant D as reviewDocuments
  participant E as VS Code editor

  V->>P: open file
  P->>D: contents of both sides
  P->>E: open diff
  E->>D: read
  D-->>E: contents and comment threads

  Note over P,E: After a restart
  E->>D: read a restored diff
  D->>P: load its review
  P-->>D: review
  D-->>E: contents and comment threads
```

- For local changes that are not staged, the after side is the file itself, so that it can be
  edited. All other sides are read-only documents.
- An image opens in VS Code's own image preview, with both sides next to each other. The documents then have the
  bytes of the image, or one transparent pixel for a side where it does not exist.
- A restored diff can belong to another review than the one in the view. That review is then
  loaded separately, without changing the view.

### Comment on code that changes later

```mermaid
flowchart TD
  add[User adds a comment] --> save[Save the thread in a file, with its anchor]
  save --> change[The file changes, or the review is refreshed]
  change --> listed{Is the file still<br/>in the comparison?}
  listed -->|no| extra[List it below the other files]
  listed -->|yes| found{Is the commented<br/>code found?}
  extra --> found
  found -->|yes| move[Show the thread at its new lines]
  found -->|no| outdated[Show it as outdated,<br/>near the lines around it]
```

- Placing a thread never changes what is stored. If the code comes back, the thread is no
  longer outdated.
- While a document is edited, its threads move along with the edits. That is more exact than
  searching for the code.
- When a file is listed as both staged and unstaged, a thread is shown in each one that has
  the commented code.
- VS Code gets all threads of the review in the view, also those in files that are not open, so that its Comments
  panel lists them. A thread in an unopened file is only listed once.
- All threads in the repository belong to the review that is shown, and the view counts and lists them all. Those on
  files that are not in the comparison are listed at the end.
- A thread opens in the diff of its file, or in the file itself when that is not changed. When it cannot be shown there,
  such as when the file does not exist, its comment file opens as text.
- After a switch while there are threads, the view says that these may be about another branch. The session notices this by
  comparing the branch with the last known one, so a rebase in between is not a switch. A branch that cannot be
  compared, such as one without a base, is one: the lines about comments are also there without a review. The message
  stays until the user dismisses it, or until there are no threads left.

### An agent answers or writes a comment

```mermaid
sequenceDiagram
  participant A as Agent
  participant F as Comment file
  participant P as reviewProvider
  participant St as commentFiles
  participant C as reviewComments

  A->>F: read, and write a reply at the end
  F-->>P: file changed
  P->>St: load
  St->>F: read all comment files
  P->>C: show the threads again
  Note over C,P: Open diffs and the tree are updated
```

- The file ends with an empty place for the reply. What is written there is from the agent, also when it does not
  follow the format.
- The extension only changes a file when the user does something. It then reads the file again first, so that a
  reply that it did not notice yet is kept.
- A file that is not understood is not shown as a comment and never overwritten. The view names it, and opens it as
  text.
- The user copies the path of a comment file, or of the folder with all comments, and pastes it in the chat with an
  agent. The extension does not know whether an agent is working on it.
- An agent can also add a file with a new comment, for example when the user asks it for a first review. The guide in
  the folder says how. Copying the path of the folder creates it when it is missing. The menu of
  the view can do that too, because the view says nothing about comments when there are none.
- The extension does not rewrite the file of an agent when it reads it, but only when the user replies or resolves it.
- The file of a resolved thread says so, so that an agent that reads the whole folder can skip it.

## State

| What | Where | Kept until |
| --- | --- | --- |
| Comment threads | A file for each thread, in `.review-git-changes/comments/` in the repository | The user deletes them |
| The same threads, as they were last read | `commentFiles`, in memory | A file changes |
| The files of deleted threads, to undo that | `commentFiles`, in memory | The user undoes it or dismisses the message, or VS Code closes |
| Whether there was a switch that the user did not dismiss | `reviewSession`, in memory | The user dismisses the message, there are no comments left, or VS Code closes |
| Chosen base of a branch, last opened review with the active branch at that time, active view config | VS Code workspace storage | Another choice |
| Reviewed files | VS Code global storage | The user removes the tick, or the file changes |
| What to do with a copied path | `reviewProvider`, in memory | The user dismisses the message, or the comments change |
| Current review and its contents | `reviewSession`, in memory | The next load |
| Text and images of open diffs | `reviewDocuments`, in memory | The document is closed |
| Which review a diff belongs to | The address of its read-only document | The tab is closed |
| Selected row, and which folders and groups are closed | The view's own state | VS Code discards it |

- View configs are in `.review-git-changes/views/`. The extension creates one when the user asks for it, and never
  changes it afterwards.
- The folder with comments has its own `.gitignore`, so Git ignores it and the user's own files do not change. It is
  created with the first comment, or when the user copies its path, and it stays with its guide for agents. A guide
  that is already there is not changed.
- When `.review-git-changes/` is new, the extension waits a moment before it creates a folder in it. On Linux, VS Code
  otherwise sometimes does not notice that folder, and then never reports what agents write in it.
- Data in VS Code storage has a version. Data from a newer version is refused, not overwritten.

## Design decisions

In the same blocks as the [concepts](#concepts), and two for the view and for loading.

### The view

- **Use a webview instead of a native tree.** The view needs its own layout, such as a list of branches
  that can be searched. The cost is a separate script and messages, which are type-checked on both sides.

- **Explain the extension on a Get Started page of VS Code.** People know it from other extensions, and the view stays free
  of help. VS Code opens it once after installing, which is because of something that the user just did.

### Choosing what to review

- **Review a branch without checking it out.** The files and the active branch of the user stay as they are.
- **A review key does not depend on commits or the base.** Reviewed files therefore survive new commits on a
  branch, and choosing another base.
- **A remote branch is another review than the local branch with the same name.** Their commits can
  differ. It is identified by its full name, because a local branch can also be called `origin/feature`.
- **Follow the active branch while it is selected.** Users mostly review the branch that they work on. A
  branch that they chose instead stays selected. The view marks the active branch, so that it is clear why
  the review changes. Without an active branch, the last known one counts, so that the review does not
  jump during a rebase.
- **Say when the workspace has other code than the review.** Searching, navigating and agents use the
  workspace, so they can give answers about other code. The view shows at most one message. An agent
  that reads a comment does not see which branch it is about, only what the code was.
- **Compare commits to find out, not names.** Another branch at the same commit has the same code. The files
  of a branch are opened from the workspace when it is at the same commit, so that they can be edited, and
  otherwise as they are in the branch.
- **Compare a local branch with its upstream, and not with its base.** The list then shows the same as
  VS Code does for the active branch. A branch without a remote gets a mark, and one that is the
  same as its remote does not, so that the differences stand out. Counting commits can be slow, so this is only
  done when the user opens the list.
- **Work out the base of a branch.** Git does not record it. The choice of the user counts first, then what
  VS Code recorded, and then the closest main branch.

### Reviewing the changes

- **Remember reviewed files by content.** A file is no longer reviewed when it changes, but
  still is when it is staged or when Git converts its line endings.
- **Show read-only documents through a file system.** VS Code does not reopen other virtual
  documents after a restart.
- **Give a document the same address after a refresh.** Its tab is then reused and updated,
  instead of opened again.

- **Show images with VS Code's own preview.** It is what people know from VS Code. The cost is that there are no
  comments on images, no overlay of both sides, and no images in a diff of a folder.
- **Forget an image when VS Code stops watching it.** An image is never opened as a text document, and VS Code does
  not say what is in the tab of an image diff.

### Commenting

- **Keep comments on the user's computer.** There is no server, and comments are not posted to a Git host.
- **Store comments as files in the repository.** Any agent can then read and answer them, without tools or an
  explanation. This goes against leaving the user's work alone, because the extension writes in their folder. It
  is worth it because it only happens when the user comments, and Git does not see it. Inside `.git` it would be
  more hidden, but many agents cannot write there.
- **Say nothing about comments when there are none.** Someone who does not comment then notices nothing of it. The cost is
  that asking an agent for the first comments is only in the menu and on the Get Started page.
- **Copy a path, not a prompt.** The user decides what the agent does, for example to answer without changing
  code. How to answer is in the file, and how to write a comment is in the guide in the folder.
- **Keep the folder and its guide after the last comment.** Agents may remember where the guide is. The cost is a small
  folder that stays in the repository, which Git ignores.
- **Let agents write a shorter format.** Line numbers and marks are easy to get wrong, and a file with a mistake is
  refused.
- **Copy the path as inline code.** It then stands out from the text around it in a chat. The cost is that the
  backticks have to be removed to use it in a shell or a file dialog.
- **One file for each thread.** The user and an agent then rarely change the same file, and a mistake in one file
  does not affect the others.
- **One folder for all threads.** Its path is always the same, and gives an agent all comments, also those added later.
- **Only the user resolves a thread.** An agent that wrote last can also have asked a question, so that says nothing about
  whether the comment is done. A new reply does not reopen a thread either: its state is what the user last chose.
- **Resolve and delete are both there.** Resolving keeps what was said, and deleting cleans up.
- **List the comments below their files.** The user then sees in one place what changed and what was said about it, and a
  click always opens the diff. VS Code's Comments panel still has all comments, because it lists what is in the diffs, but
  the view does not refer to it. The cost is a longer tree when there are many comments.
- **Any title is fine.** Agents like to write their own, so where the comment is has a line of its own.
- **Undo instead of asking for confirmation.** Deleting is done often, so a question each time gets in the way. Undo
  puts back the file exactly as it was, for the last time that the user deleted something, and then for the time
  before. Dismissing the message forgets all of these, because it would otherwise come back for the time before.
- **Only the user deletes threads.** An agent can be wrong about having fixed something.
- **A thread does not belong to a branch or a review.** Comments are reminders for a review that takes minutes, so
  there is seldom more than one set. They stay when local changes are committed, and nothing has to be explained about
  comments that are somewhere else. The cost is that comments for several branches cannot be kept apart, and that a
  comment from another branch looks the same as one whose code was fixed: outdated.
- **Say when the review was switched while there were comments.** They may then be about other code. It is only
  about what the user just did, so it is not remembered after a restart, and a thread does not say where it is from.
- **Find threads by their code, not their line number.** Line numbers are wrong after the
  first edit, for example by an agent that fixes the comment.
- **Rather outdated than wrong.** Code that occurs more than once, or says little, only counts
  as found when the lines around it match too. A comment of an agent has no lines around it. The match closest to its
  line number then counts, so it can be shown at the wrong one of several equal lines. That is better than calling most
  comments on short lines outdated.

### Loading and Git

- **Read contents only when needed.** A comparison only describes files, so that large reviews
  open quickly and use little memory.
- **Replace the state of a session as a whole.** Its parts then always belong together, and a
  late result cannot mix with a newer one.
- **One unreadable file does not block a review.** The problem is shown at that file.
- **Do not take Git's optional locks.** Reviewing in the background then does not get in the way
  of other Git commands.

### Configuration

- **Keep view configs in files in the repository.** Their patterns depend on its folders. People and
  agents can edit, review and share a file with the tools they have, so the view needs no editor for it.
