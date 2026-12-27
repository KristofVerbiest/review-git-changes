# Design

How the extension is built, and why. For how it is tested, see [testing.md](testing.md).
For setup and publishing, see [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Context](#context)
- [Concepts](#concepts)
- [Layers](#layers)
- [Flows](#flows)
- [State](#state)
- [Design decisions](#design-decisions)

## Context

Review Git Changes is a VS Code extension for reviewing local Git changes, without a pull
request. It adds a view with the changed files, where the user opens diffs, comments on lines
and ticks files as reviewed. Copilot can read those comments and answer them.

```mermaid
flowchart TD
  user([User])
  copilot([Copilot agent])

  subgraph vscode [VS Code]
    extension[This extension:<br/>Review Git Changes]
    editors[Diff editors and<br/>comment threads]
    gitExtension[Built-in Git extension]
  end

  git[(Git repository)]

  user -->|chooses what to review,<br/>ticks files| extension
  user -->|reads, comments| editors
  copilot -->|reads and answers comments| extension
  extension <-->|documents, comments| editors
  gitExtension -->|repository found or changed| extension
  extension -->|fetch| gitExtension
  extension -->|git commands, file reads| git
  gitExtension --> git

  style extension fill:#e3f2fd,stroke:#1976d2,stroke-width:2px,color:#0d2b45
```

- The diff editors and comment threads are VS Code's own. The extension provides their content.
- Everything is local. There is no server, and comments are not posted to a Git host.
- The extension runs Git commands itself to find and read changes.
- The built-in Git extension is only used to find the repository, to hear about changes, and
  to fetch, because it can sign in to a remote.

## Concepts

There are two kinds:

- [The review](#the-review): what the user works on, from choosing what to review to commenting.
- [Configuration](#configuration): what the user sets up once, and then applies to every review.

### The review

Everything in this part belongs to a **review**: what is reviewed, what changed, which files are
reviewed, and the comment threads.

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
| Mode | The kind of review: local changes, a branch or a commit |
| Review target | What the user chose to review: the mode, with the branch or commit. Enough to open the same review again |
| Remote branch | A branch as it was last fetched from a remote. It can be reviewed without checking it out |
| Base | The branch that a branch is compared with |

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
| Commit | Its first parent, or nothing for the first commit | The commit |

#### 3 Commenting

| Term | Meaning |
| --- | --- |
| Comment thread | A comment with its replies, on one side of a file. Called "thread" for short |
| Thread anchor | The commented lines and a few lines around them. Stored with the thread, to show it at the right lines after the code changes |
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
| `core/` | Decoding text, finding commented code again, changing threads, reading the text of a view config | Know about Git, storage or VS Code |
| `git/` | Running Git commands, and turning their output into comparisons and file contents | Know about comments or reviewed files |
| `storage/` | Saving comment threads, reviewed files and choices, and the keys to find them. Reading and creating the files of view configs | Decide what they mean for a review |
| `review/` | Combining a comparison with what is stored, and keeping it up to date | Know how a review is shown |
| `vscode/` | The view, diffs, comment threads and Copilot tools | Contain logic that can work without VS Code |
| `media/` | Drawing the view and reporting what the user does in it | Keep review state, or decide what to show |

- Only `vscode/` and `extension.ts` import `vscode`. The other layers can therefore be tested
  without VS Code.
- A layer only uses the layers below it, also for types. `tests/layers.test.cjs` checks both
  rules.

### Modules

In `core/`:

- **`threadAnchor`**: finds commented lines again, and moves lines along with edits.
- **`reviewCommentState`**: the stored form of a thread, and the changes that can be made to it.
- **`diffContent`**: decides what counts as text, and holds the text of open diffs.
- **`viewConfig`**: turns the text of a view config into rules for groups, or refuses it.

In `git/`:

- **`comparison`**: the entry point for the other layers. Builds the three kinds of comparison.
- **`branchBase`**: determines the base of a branch. Git does not record it, so this uses the
  choice of the user, then what VS Code recorded, then the closest main branch.
- **`renames`**: recognizes renames that Git reports as a deleted and a new file.
- **`lineChanges`**: reads the added and removed lines per file.
- **`fileContents`**: reads both sides of files, from Git or from disk.
- **`gitCommand`**: the only place that runs Git commands, and where their errors are translated.
- **`repository`**: decides which repository belongs to a workspace folder.

In `storage/`:

- **`reviewStorage`**: reads and writes everything that is remembered, and checks its version.
- **`reviewIdentity`**: describes how to find a review again: its target and its key.
- **`viewConfigFiles`**: lists, reads and creates the files of view configs. Never overwrites one.

In `review/`:

- **`reviewSession`**: owns the current review of one repository. The only module that decides
  when to load, refresh or fetch it, and which result is still wanted.
- **`reviewTree`**: orders files in folders, and identifies the content that was reviewed.
- **`reviewGroups`**: divides files into groups with the rules of a view config.
- **`threadPlacement`**: decides in which files a thread is shown, and where.

In `vscode/`:

- **`reviewProvider`**: connects the session to the view. Sends the state to it, and
  carries out what the user does there.
- **`reviewDocuments`**: owns the documents in diffs. Keeps their content and threads up to date.
- **`reviewComments`**: owns the comment threads on the screen, and saves what users and agents
  write in them.
- **`reviewCommentTools`**: translates between Copilot and the provider.
- **`viewConfigs`**: reads, creates and opens view configs, remembers which one is active, and notices
  when their files change.
- **`remoteBranchPicker`**: lets the user pick a remote branch, and fetches to find new ones.
- **`vscodeRepository`**: the connection to the built-in Git extension.
- **`webview`** and **`webviewMessages`**: the HTML of the view, and the messages it exchanges.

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
  S->>G: branches, commits and comparison
  G-->>S: changed files, without content
  S->>St: threads and reviewed files
  S->>G: contents of reviewed, commented and open files
  S-->>P: state changed
  P->>D: update open diffs and place threads
  P->>V: controls, tree and status
```

- Choosing another review target clears the old review. A refresh keeps it visible until the
  new one is ready.
- A change during a refresh does not restart it, but causes one more refresh afterwards.
- Choosing a target during a load replaces that load, and the old result is ignored.
- A branch review is shown first. Then the branch and its base are fetched, as far as they are remote,
  and the review is refreshed. If fetching fails, the review stays, with a warning.
- The list to choose a remote branch from shows the known branches first. Meanwhile it fetches all
  remotes, to add branches that were published since.
- A file of a remote branch is opened as a read-only document, because the file on disk belongs to the
  branch that is checked out.
- Files with open comments that are not changed (anymore) are listed separately.
- Choosing or editing a view config only changes the tree of the current review. Nothing is loaded again.
- The file of the active view config is read again when it is saved, and at every refresh. When it is
  invalid or gone, the default view is shown.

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
- A restored diff can belong to another review than the one in the view. That review is then
  loaded separately, without changing the view.

### Comment on code that changes later

```mermaid
flowchart TD
  add[User adds a comment] --> save[Save the thread with an anchor]
  save --> change[The file changes, or the review is refreshed]
  change --> listed{Is the file still<br/>in the comparison?}
  listed -->|no| extra[List it under unchanged files,<br/>while the thread is open]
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

### Copilot reads and answers comments

```mermaid
sequenceDiagram
  participant A as Copilot agent
  participant T as reviewCommentTools
  participant P as reviewProvider
  participant C as reviewComments
  participant St as storage/

  A->>T: get comments
  T->>P: threads of the current review
  P-->>A: threads at their current lines
  A->>T: reply to a thread
  T->>P: reply
  P->>C: add agent reply
  C->>St: save
  C-->>P: comments changed
  Note over C,P: Open diffs and the tree are updated
```

- The tools use the review in the view. If none is loaded, the last one is opened, or else the local changes.
- A reply opens a resolved thread again, also when an agent writes it.

## State

| What | Where | Kept until |
| --- | --- | --- |
| Comment threads | VS Code workspace storage | The user deletes them |
| Chosen base of a branch, last opened review, active view config | VS Code workspace storage | Another choice |
| Reviewed files | VS Code global storage | The user removes the tick, or the file changes and reviewed files are saved again |
| Current review and its contents | `reviewSession`, in memory | The next load |
| Text of open diffs | `reviewDocuments`, in memory | The document is closed |
| Which review a diff belongs to | The address of its read-only document | The tab is closed |
| Selected row, and which folders and groups are closed | The view's own state | VS Code discards it |

- Only view configs are stored in the repository, in `.review-git-changes/`. The extension creates one when
  the user asks for it, and never changes it afterwards.
- Stored data has a version. Data from a newer version is refused, not overwritten.

## Design decisions

In the same blocks as the [concepts](#concepts), and one for loading.

### Choosing what to review

- **A review key does not depend on commits or the base.** Comment threads and reviewed
  files therefore survive new commits on a branch, and choosing another base.
- **A remote branch is another review than the local branch with the same name.** Their commits can
  differ. It is identified by its full name, because a local branch can also be called `origin/feature`.
- **Pick remote branches in a separate list.** There can be hundreds, so they need a search box, which
  the list in the view does not have.
- **Use a webview instead of a native tree.** The view needs its own layout, such as selection
  lists above the tree. The cost is a separate script and messages, which are type-checked on
  both sides.

### Reviewing the changes

- **Remember reviewed files by content.** A file is no longer reviewed when it changes, but
  still is when it is staged or when Git converts its line endings.
- **Show read-only documents through a file system.** VS Code does not reopen other virtual
  documents after a restart.
- **Give a document the same address after a refresh.** Its tab is then reused and updated,
  instead of opened again.

### Commenting

- **Find threads by their code, not their line number.** Line numbers are wrong after the
  first edit, for example by an agent that fixes the comment.
- **Rather outdated than wrong.** Code that occurs more than once, or says little, only counts
  as found when the lines around it match too.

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
- **Show the menu with view configs inside the view.** Its icon is in the title bar, but VS Code cannot
  list files in a menu there, and shows its own picker far from the icon.
