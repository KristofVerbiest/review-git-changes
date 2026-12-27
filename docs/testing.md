# Testing strategy

What is tested where, and why. For the commands and the manual check, see
[CONTRIBUTING.md](../CONTRIBUTING.md#test). For the modules, see [design.md](design.md).

## Principles

- **Test at the lowest level that can show the problem.** Most logic does not need VS Code.
- **Use real Git.** Its output and special cases are where mistakes happen, so a fake would
  prove little.
- **Test behavior, not structure.** Tests of the view send the messages that a user causes, and
  check what is shown.
- **Fake only what is slow, or cannot be controlled:** VS Code, and the timing of Git.

## Levels

```mermaid
flowchart TD
  manual["Manual check with F5<br/>look and feel, Copilot"]
  real["Real VS Code<br/>a few main steps"]
  stub["Extension with a VS Code stub<br/>real Git, view, diffs, comments"]
  parts["Parts<br/>Git with real repositories, session with a fake engine"]
  pure["Pure logic<br/>no Git, no files"]
  static["Static checks<br/>types, messages, layers"]

  manual --- real --- stub --- parts --- pure --- static
```

Higher levels are more realistic, but slower. They have fewer tests.

| Level | Proves | Real | Fake | Tests |
| --- | --- | --- | --- | --- |
| Static | Both sides of the webview messages agree, and layers are respected | | | `npm run compile`, `layers` |
| Pure logic | Rules for text, trees, groups, anchors, threads, keys and versions | | | `threadPlacement`, `diffContent`, `renames`, `repository`, `reviewCommentState`, `reviewGroups`, `reviewIdentity`, `reviewTree`, `version`, `viewConfig` |
| Webview script | The view shows what it receives, and reports what the user does | The script and HTML of the view | Browser (jsdom), the extension | `webview` |
| Storage | What is stored, refused and deleted | Files | VS Code storage | `reviewStorage`, `viewConfigFiles` |
| Git | Git's output is understood correctly | Git, files | | `branchBase`, `comparison`, `lineChanges` |
| Session | Loads, refreshes and fetches that overlap | | Git engine, storage | `reviewSession` |
| Extension | The parts work together, from message to view, diff and storage | Git, files | VS Code | `reviewProvider`, `reviewDocuments`, `reviewPersistence` |
| Package | The VSIX has every file that it needs, and nothing extra | The files that vsce packages | VS Code | `package` |
| Real VS Code | The extension starts, and VS Code behaves as the stub assumes | Everything | | `vscode/suite` |

- All levels but the last run with `npm test`. The last one runs with
  `npm run test:vscode`.
- `reviewSession` uses a fake Git engine, because a test can then hold back a result and decide
  what happens first. Real Git cannot be controlled like that.

## Where to add a test

```mermaid
flowchart TD
  start[What changed?] --> git{How Git is called<br/>or understood?}
  git -->|yes| gitTest[Test with a real repository]
  git -->|no| timing{Order or timing<br/>of loads?}
  timing -->|yes| session[reviewSession,<br/>with a fake engine]
  timing -->|no| pure{Logic without<br/>VS Code?}
  pure -->|yes| pureTest[Test of that module]
  pure -->|no| script{Only the<br/>webview script?}
  script -->|yes| webviewTest[webview]
  script -->|no| stub{Can the stub<br/>show it?}
  stub -->|yes| extension[reviewProvider, reviewDocuments<br/>or reviewPersistence]
  stub -->|no| suite[vscode/suite,<br/>and a manual check]
```

- For a bug, first write a test that fails because of it.
- `reviewPersistence` is for what must survive a refresh, a commit or a restart.
- Add to `vscode/suite` only what depends on VS Code itself, such as focus, shortcuts and
  styles. These tests are slow, and build on each other.

## Test tools

In `tests/helpers/`:

- **`gitRepository`**: makes a temporary repository, and removes it after the test.
- **`vscodeModule`**: replaces the `vscode` module. It does not load the extension, so that
  `package` can load a copy of it.
- **`vscodeStub`**: uses `vscodeModule`, opens the view, and acts as the user, the
  editor and the Git extension.
- **`webviewPage`**: runs the real script and HTML of the view in jsdom, and records the messages
  that it sends.
- **`memento`**: VS Code storage in memory. Pass the same one twice to simulate a restart.

In `tests/vscode/`:

- **`run`**: creates the repositories for the tests, and starts them.
- **`suite`**: the tests, which run inside VS Code.
- **`launch`**: starts VS Code with a new profile, and runs a suite in it.
- **`client`**: what a suite uses to act as the user, and to wait for a result.
- **`devtools`**: clicks, types and takes pictures in the window, because extensions cannot do that.

`scripts/screenshots/` uses the last three to make the pictures of the README. It is not a test:
nothing compares the pictures.

`scripts/preview/` uses them too. `npm run preview` sends a made-up tree with difficult cases to the
real view, and saves pictures in `out/preview/`: in a narrow side bar, and in a dark, a light and a high
contrast theme. It also says whether the view scrolls horizontally, but does not fail when it does.
Add a case to `tree.cjs` when a layout problem is not visible yet.

## When a test in VS Code fails

The first step that fails stops the run, and a picture of the whole window is saved in
`out/test-failures/`, with the name of the step. Look at it before changing the test: it often shows
the cause, such as a notification or a menu that has the focus. The output says where the picture is.

- In continuous integration, download it from the artifacts of the run, on its summary page. There is
  one artifact for each combination of system and version, such as
  `test-failures-ubuntu-latest-stable`.
- The next compile deletes the pictures, so copy one that you want to keep.
- The picture is taken after the `finally` blocks of the step, so what they clean up is not visible.
- There is no picture when VS Code does not start, or its window is not found.

This also works for `npm run screenshots`, which uses the same code.

## Conventions

- Tests load the compiled files from `out/`, so they check the code that is shipped.
- Wait for a visible result, not for a fixed time.
- When the stub differs from VS Code, correct the stub and consider a test in `vscode/suite`.

## Continuous integration

Runs on every push to `master` and for every pull request:

| Tests | Windows | Linux |
| --- | --- | --- |
| `npm test` | Yes | Yes |
| `npm run test:vscode`, current VS Code | Yes | Yes |
| `npm run test:vscode`, oldest supported VS Code | | Yes |

## Known gaps

Check these by hand after a change that affects them:

- **Layout of the view:** jsdom does not lay out the page, so the position of the tooltip and
  what fits in a row are not tested. `npm run preview` shows the rows, but someone has to look.
- **Copilot:** the tests call the tools or the provider directly. Whether an agent uses them
  well is not tested.
- **Restart:** restoring diffs is only tested with the stub.
- **Fetching:** the stub fetches with Git. The built-in Git extension is only tested with a remote on
  disk, so signing in is not tested.
- **Appearance:** colors, themes, layout and accessibility.
- **macOS:** not part of continuous integration.
