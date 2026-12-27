# Releasing

How versions are chosen, and how to publish one. To only build a VSIX for yourself, see
[CONTRIBUTING.md](../CONTRIBUTING.md#build-and-install-a-vsix).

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

## Publish

The extension uses the `kristofverbiest` publisher ID, set in `package.json`. To
publish a fork, replace `publisher` with your own publisher ID.

1. Add the new version to [CHANGELOG.md](../CHANGELOG.md), with the changes that users notice.
   For a release, summarize the changes of its pre-releases, because users of the release
   channel did not get those.
2. Commit all changes on `master`.
3. Run `npm run release:pre` for a pre-release, or `npm run release` for a release.
   This picks the next version, runs the tests, builds the VSIX, and creates the
   commit and tag. If the tests or the build fail, the version change is undone.
4. Install the VSIX and check that it works.
5. Push the commit and tag: `git push --follow-tags`.
6. Upload the VSIX on the
   [Marketplace publisher page](https://marketplace.visualstudio.com/manage/publishers/kristofverbiest).

To see the next version without changing anything, add `-- --dry-run` to either
command. For a new major version, first commit `x.0.0` as the version in
`package.json` and `package-lock.json`, then run `npm run release:pre`.
