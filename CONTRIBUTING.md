# Contributing

- [Design](docs/design.md): how the extension is built, and why.
- [Testing strategy](docs/testing.md): what is tested where, and where to add a test.

## Set up

1. Install Node.js and Git.
2. Run `npm ci`.
3. In `.vscode/settings.json`, set `reviewGitChanges.developmentWorkspace` to the
   folder to open while debugging. Git ignores this settings file.

## Run and debug

Open this folder in VS Code and press F5. This compiles the extension and opens a
second VS Code window, the Extension Development Host, with your version loaded. You
do not need to build or install a VSIX, and breakpoints in `src/` work.

After changing code, stop debugging and press F5 again.

## Test

Run `npm test` to compile the extension and run the automated tests.

Run `npm run test:vscode` to test the main steps in a real VS Code: opening the view and a
diff, adding a comment, and creating a view config. This downloads VS Code to the temporary folder the first time,
and opens a window for a few seconds. Do not type in it. To test the oldest supported
version, run `npm run test:vscode -- 1.100.0`.

When one of these tests fails, see [When a test in VS Code fails](#when-a-test-in-vs-code-fails).

GitHub runs both on every push to `master` and for every pull request.

These tests cover only a small part of the VS Code UI, so also press F5 and check your
change by hand:

1. Open **Review Git Changes** and select a changed file.
2. Add a comment from the diff editor's gutter, reply to it, and resolve it. Check
   that the comment counts in the file tree change.
3. Reopen the diff and check that the comments are still there.
4. Create a view config with the layers icon in the title bar of the view. Change its groups, and check
   that the view follows when you save. Then choose **Default view** again.
5. In Copilot Chat's agent mode, enable the comment tools. Ask the agent to list
   the comments and reply to one, then check that the reply appears in the diff.

### When a test in VS Code fails

The first step that fails stops the run, and a picture of the whole window is saved in
`out/test-failures/`, with the name of the step. Look at it before changing the test: it often shows
the cause, such as a notification or a menu that has the focus. The output says where the picture is.

- In continuous integration, download it from the artifacts of the run, on its summary page. There is
  one artifact for each combination of system and version, such as
  `test-failures-ubuntu-latest-stable`.
- The next compile deletes the pictures, so copy one that you want to keep.
- The picture is taken after the `finally` blocks of the step, so what they clean up is not visible.
- There is no picture when VS Code does not start, or its window is not found.

This also works for `npm run preview` and `npm run screenshots`, which use the same code.

## Preview the view

Run `npm run preview` after a change to the script or styles in `media/`. It opens VS Code with made-up
files, and saves pictures of the view in `out/preview/`: in a narrow side bar, and in a dark, a light and
a high contrast theme. Do not type in the window. The next compile deletes the pictures, so copy them
first when you want to compare.

The output says whether the view scrolls horizontally, which it should not. To show another difficult
case, add it to `scripts/preview/tree.cjs`.

## Update the screenshots

Run `npm run screenshots` after a change to how the extension looks. It opens VS Code with an
example repository, and replaces the pictures of the README in `docs/images/`. Do not type in
the window. Look at the new pictures before you commit them: a new version of VS Code can also
change them.

To change the pictures, see [How the screenshots are made](scripts/screenshots/README.md).

## Build and install a VSIX

Do this to use your version in your normal VS Code window, or to check the package
itself. For everyday testing, use F5.

1. Run `npm run package`. This also runs the tests, but does not change the
   version. Use it only for local builds; to publish, see [Publish](#publish).
2. In the VS Code Extensions view, select **...**, then **Install from VSIX...**,
   and choose the generated file.

Only files listed in `.vscodeignore` are packaged. When you add a runtime file or
dependency that is not a script or style in `media/` or a script in `out/`, add it there. `npm test`
fails when a file is missing or should not be there. Run `npx vsce ls` to see the package contents.

`README.md` is shown on the extension's gallery page, so keep developer information
in this file.

## Version policy

Versions are `major.minor.patch`. The Marketplace does not support suffixes such as
`-beta`, so the minor number shows the channel, as
[VS Code recommends](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#pre-release-extensions):

- **Even minor** (`0.4.x`): release.
- **Odd minor** (`0.5.x`): pre-release.

### Which channel

- New features and risky changes go out as a pre-release first. Release them after a
  week of normal use without serious problems.
- Bug fixes and documentation changes can be released directly.

### Which number

Start from the highest published version and use the first row that matches:

| You are publishing | Highest version is | Next version | Example |
| --- | --- | --- | --- |
| Pre-release | Even minor | Next minor, patch 0 | `0.4.1` → `0.5.0` |
| Pre-release | Odd minor | Next patch | `0.5.0` → `0.5.1` |
| Release of the tested pre-release | Odd minor | Next minor, patch 0 | `0.5.1` → `0.6.0` |
| Release with fixes only | Even minor | Next patch | `0.4.0` → `0.4.1` |

**Urgent fix during a pre-release:** if `0.4.0` is released and `0.5.1` is in
pre-release, branch from tag `v0.4.0` and release `0.4.1`. Then merge the fix into
`master`, keeping the version from `master`, and publish it as `0.5.2`, because
pre-release users do not get `0.4.1`.

**Major version:** release `1.0.0` once stored comments and review state survive
updates. After that, raise the major version only when an update breaks something for
users, such as losing stored data or removing a command, setting, or agent tool.
The new major starts at `x.1.0` for the pre-release and `x.2.0` for the release.

### Rules

- Never reuse a version, not even to publish a pre-release again as a release.
- Raise the minimum VS Code version only in a new minor or major version.
- Tag every published version, including pre-releases.

Version `0.2.0` was published as a pre-release before this policy. The next
pre-release is `0.3.0`, and the release that follows it is `0.4.0`.

## Publish

The extension uses the `kristofverbiest` publisher ID, set in `package.json`. To
publish a fork, replace `publisher` with your own publisher ID.

1. Commit all changes on `master`.
2. Run `npm run release:pre` for a pre-release, or `npm run release` for a release.
   This picks the next version, runs the tests, builds the VSIX, and creates the
   commit and tag. If the tests or the build fail, the version change is undone.
3. Install the VSIX and check that it works.
4. Push the commit and tag: `git push --follow-tags`.
5. Upload the VSIX on the
   [Marketplace publisher page](https://marketplace.visualstudio.com/manage/publishers/kristofverbiest).

To see the next version without changing anything, add `-- --dry-run` to either
command. For a new major version, first commit `x.0.0` as the version in
`package.json` and `package-lock.json`, then run `npm run release:pre`.
