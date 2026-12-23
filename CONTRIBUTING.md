# Contributing

## Set up

1. Install Node.js and Git.
2. Run `npm ci`.
3. In `.vscode/settings.json`, set `reviewGitChanges.developmentWorkspace` to the
   folder to open while debugging. Git ignores this settings file.
4. Open this folder in VS Code and press F5 to start the Extension Development Host.

## Test

Run `npm test` to compile the extension and run the automated tests.

These tests do not cover the VS Code UI, so also check your change by hand:

1. Open **Review Git Changes** and select a changed file.
2. Add a comment from the diff editor's gutter, reply to it, and resolve it. Check
   that the comment counts in the file tree change.
3. Reopen the diff and check that the comments are still there.
4. In Copilot Chat's agent mode, enable the comment tools. Ask the agent to list
   the comments and reply to one, then check that the reply appears in the diff.

## Build and install a VSIX

1. Run `npm run package:vsix`, which also runs the tests. For a pre-release, run
   `npm run package:vsix:prerelease`.
2. In the VS Code Extensions view, select **...**, then **Install from VSIX...**,
   and choose the generated file.

Only files listed in `.vscodeignore` are packaged. When you add a runtime file or
dependency outside `media/` and `out/`, add it there. Run `npx vsce ls` to check the
package contents.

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
`master` and publish it as `0.5.2`, because pre-release users do not get `0.4.1`.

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
2. Set the version chosen with the policy above. This also creates the commit and the
   tag: `npm version 0.3.0`.
3. Build the VSIX with `npm run package:vsix:prerelease` for an odd minor, or
   `npm run package:vsix` for an even minor.
4. Install the VSIX and check that it works.
5. Push the commit and tag: `git push --follow-tags`.
6. Upload the VSIX on the
   [Marketplace publisher page](https://marketplace.visualstudio.com/manage/publishers/kristofverbiest).
