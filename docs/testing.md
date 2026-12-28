# Testing strategy

What is tested where, and why. For the commands and the manual check, see
[CONTRIBUTING.md](../CONTRIBUTING.md#test). For the modules, see [design.md](design.md).

## Principles

- **Test at the lowest level that can show the problem.** Most logic does not need VS Code.
- **Use real Git.** Its output and special cases are where mistakes happen, so a fake would
  prove little.
- **Test behavior, not structure.** Tests of the view send the messages that a user causes, and
  check what is shown.
- **Fake only what is slow, or cannot be controlled:** VS Code, the browser, and the timing of Git.

## Levels

From fast and isolated to slow and realistic:

| Level | Proves | Real | Fake | Tests |
| --- | --- | --- | --- | --- |
| Static | Both sides of the webview messages agree, and layers are respected | | | `npm run compile`, `layers` |
| Pure logic | Rules for text, trees, groups, anchors, threads, keys and versions | | | `threadPlacement`, `commentFile`, `commentSummary`, `diffContent`, `renames`, `repository`, `reviewGroups`, `reviewIdentity`, `reviewTree`, `version`, `viewConfig`, `workspaceDifference` |
| Webview script | The view shows what it receives, and reports what the user does | The script and HTML of the view | Browser (jsdom), the extension | `webview` |
| Storage | What is stored, refused and deleted | Files | VS Code storage | `commentFiles`, `reviewStorage`, `viewConfigFiles` |
| Git | Git's output is understood correctly | Git, files | | `branchBase`, `comparison`, `lineChanges` |
| Session | Loads, refreshes and fetches that overlap | | Git engine, storage | `reviewSession` |
| Extension | The parts work together, from message to view, diff and storage | Git, files | VS Code | `reviewProvider`, `reviewDocuments`, `reviewPersistence` |
| Package | The VSIX has every file that it needs, and nothing extra | The files that vsce packages | VS Code | `package` |
| Real VS Code | The extension starts, and VS Code behaves as the stub assumes | Everything | | `vscode/suite` |
| Preview | Difficult cases fit in the view, also when it is narrow or has another theme | VS Code, the view | The tree of files, the branches | `npm run preview`, and someone who looks at the pictures |
| Manual check | Look and feel, and agents | Everything | | [Steps in CONTRIBUTING.md](../CONTRIBUTING.md#test) |

- `npm test` runs all levels up to the package. `npm run test:vscode` runs the tests in a real VS Code.
- The preview is not a test: it reports whether the view scrolls horizontally, but does not fail when it
  does.
- `reviewSession` uses a fake Git engine, because a test can then hold back a result and decide
  what happens first. Real Git cannot be controlled like that.

## Adding a test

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

Choosing the place:

- `reviewPersistence` is for what must survive a refresh, a commit or a restart.
- Add to `vscode/suite` only what depends on VS Code itself, such as focus, shortcuts and
  styles. These tests are slow, and build on each other.
- Add a case to `scripts/preview/tree.cjs` or `branches.cjs` when a layout problem is not visible in the preview yet.

Writing it:

- For a bug, first write a test that fails because of it.
- Load the code of the extension from `out/`, so that the test checks what is shipped. The scripts in
  `media/` and `scripts/` are not compiled, so load those directly.
- Wait for a visible result, not for a fixed time.
- When the stub differs from VS Code, correct the stub and consider a test in `vscode/suite`.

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

### Controlling VS Code

The tests in a real VS Code, `npm run preview` and `npm run screenshots` share `launch`, `client` and
`devtools`, and work in the same way:

```mermaid
flowchart LR
  runner["Runner<br/>Node.js"]
  suite["Suite<br/>inside VS Code"]
  window["Window of VS Code"]
  pictures["Pictures"]

  runner -->|"1. creates a repository,<br/>and starts VS Code with it"| suite
  suite -->|"2. asks to click, type<br/>or take a picture"| runner
  runner -->|"3. does it, through<br/>the debugging port"| window
  runner -->|"4. saves the picture"| pictures
```

The suite decides what happens, because it runs as an extension and can call commands. But an extension
cannot click, type or take pictures in the window, so it asks the runner to do that through the debugging
port of VS Code. Browser tests use the same technique.

VS Code starts with a new, empty profile, so your own settings, theme and extensions have no influence.

## Continuous integration

Runs on every push to `master` and for every pull request:

| Tests | Windows | Linux |
| --- | --- | --- |
| `npm test` | Yes | Yes |
| `npm run test:vscode`, current VS Code | Yes | Yes |
| `npm run test:vscode`, oldest supported VS Code | | Yes |

## Known gaps

Check these by hand after a change that affects them:

- **Appearance:** colors, themes, layout and accessibility. jsdom does not lay out the page, so the position
  of the tooltip and what fits in a row are not tested. `npm run preview` shows the rows and themes, but
  someone has to look.
- **Agents:** the tests write replies in comment files themselves. Whether an agent understands such a file and
  answers in it is not tested.
- **Restart:** restoring diffs is only tested with the stub.
- **Fetching:** the stub fetches with Git. The built-in Git extension is only tested with a remote on
  disk, so signing in is not tested.
- **macOS:** not part of continuous integration.
