# How the screenshots are made

`npm run screenshots` makes the pictures of the main README, in `docs/images/`. They are taken in a
real VS Code, with the extension as it is in this repository. For when to run it, see
[CONTRIBUTING.md](../../CONTRIBUTING.md#update-the-screenshots).

The tests in a real VS Code work in the same way. See
[Controlling VS Code](../../docs/testing.md#controlling-vs-code).

## The example repository

Each run creates a new Git repository in the temporary folder, and VS Code opens it. It is a small
web shop with:

- a `main` branch, which also contains the view config for the picture with groups;
- a `feature/discounts` branch, which is checked out and has the changes to review;
- one local change that is not committed.

All pictures use this repository, so that they tell one story.

## Taking a picture

The pictures are taken one after the other in the same window, and each continues where the previous
one stopped. For example, the comment in one picture is counted in the next. So a picture cannot be
made on its own, and a change to one can affect those after it.

## Changing the pictures

- **Other steps, or a new picture:** `suite.cjs`. For a new picture, also add it to the main README.
- **Other files or changes to review:** `example.cjs`.
- **Other theme or settings:** `run.cjs`.

A step can fail after an update of VS Code, because some steps look up parts of the window by names
that VS Code can change.
