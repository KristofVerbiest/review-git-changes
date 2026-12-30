# Contributing

- [Product principles](docs/principles.md): what we think makes this a good extension.
- [Design](docs/design.md): how the extension is built, and why.
- [Testing strategy](docs/testing.md): what is tested where, and where to add a test.
- [Releasing](docs/releasing.md): the version policy, and how to publish.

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
diff, adding and deleting a comment, and creating a view config. This downloads VS Code to the temporary folder the first time,
and opens a window for a few seconds. Do not type in it. To test the oldest supported
version, run `npm run test:vscode -- 1.100.0`.

When one of these tests fails, see [When a test in VS Code fails](#when-a-test-in-vs-code-fails).

GitHub runs both on every push to `master` and for every pull request.

These tests cover only a small part of the VS Code UI, so also press F5 and check your
change by hand:

1. Open **Review Git Changes** and select a changed file.
2. Add a comment from the diff editor's gutter, reply to it, and edit it. Check that it is listed below its
   file in the view, and that `.review-git-changes/comments/` has a file for it.
3. Click the link icon of the comment, and ask an agent to respond to the path that you paste. Check that its
   reply appears in the diff, and that its icon in the view changes. Resolve the comment in the view, and reopen it
   in the diff. Reopen the diff, check that the comments are still there, delete them, and undo that in the view.
   Close the diffs, and go through the comments with the arrows above the files. Close a comment in the diff, and
   check that a click on its row opens it again.
   Review another branch, and check that the view says that the comments may be about another branch. Dismiss that.
4. Delete all comments, choose "Copy Comments Path for Your Agent" in the menu of the view, and ask an agent to review the changes and write its
   comments in the path that you paste. Check that they appear at the right lines, and reply to one.
5. Open a changed, an added and a deleted image. Check that both sides are shown, and that the side where the
   image does not exist is empty.
6. Create a view config with the layers icon in the title bar of the view. Change its groups, and check
   that the view follows when you save. Then choose **Default view** again.

### When a test in VS Code fails

The first step that fails stops the run, and saves a picture of the whole window in `out/test-failures/`.
Look at it before changing the test: it often shows the cause, such as a notification or a menu that has
the focus. The next compile deletes it.

For a failure on GitHub, download the picture from the artifacts on the summary page of the run.

This also works for `npm run preview` and `npm run screenshots`, which use the same code.

## Preview the view

Run `npm run preview` after a change to the script or styles in `media/`. It opens VS Code with made-up
files, and saves pictures of the view in `out/preview/`: in a narrow side bar, and in a dark, a light and
a high contrast theme. Do not type in the window. The next compile deletes the pictures, so copy them
first when you want to compare.

The output says whether the view scrolls horizontally, which it should not. To show another difficult
case, add it to `tree.cjs` or `branches.cjs` in `scripts/preview/`.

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
   version. Use it only for local builds; to publish, see [Releasing](docs/releasing.md).
2. In the VS Code Extensions view, select **...**, then **Install from VSIX...**,
   and choose the generated file.

Only files listed in `.vscodeignore` are packaged. When you add a runtime file or
dependency that is not a script or style in `media/` or a script in `out/`, add it there. `npm test`
fails when a file is missing or should not be there. Run `npx vsce ls` to see the package contents.

`README.md` is shown on the extension's gallery page, so keep developer information
in this file.
