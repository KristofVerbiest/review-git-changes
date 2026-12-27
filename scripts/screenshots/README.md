# How the screenshots are made

`npm run screenshots` makes the pictures of the main README, in `docs/images/`. They are taken in a
real VS Code, with the extension as it is in this repository. For when to run it, see
[CONTRIBUTING.md](../../CONTRIBUTING.md#update-the-screenshots).

## Overview

```mermaid
flowchart LR
  runner["Runner<br/>Node.js"]
  suite["Suite<br/>inside VS Code"]
  window["Window of VS Code"]
  images["docs/images"]

  runner -->|"1. creates the example repository,<br/>and starts VS Code with it"| suite
  suite -->|"2. asks to click, type<br/>or take a picture"| runner
  runner -->|"3. does it, through<br/>the debugging port"| window
  runner -->|"4. saves the picture"| images
```

The suite decides what happens, because it runs as an extension: it can call commands and select
lines. But an extension cannot click, type or take pictures in the window. It asks the runner to do
that, over a local HTTP connection. The runner uses the debugging port of VS Code, the same
technique that browser tests use.

The tests in a real VS Code and `npm run preview` work in the same way, and share this code. See
[Test tools](../../docs/testing.md#test-tools).

## Starting VS Code

- The latest stable version is downloaded to the temporary folder, and used again the next time.
- It starts with a new, empty profile. Your own settings, theme and extensions have no influence.
- The profile and the example repository are removed at the end.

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

To get the same pictures on each run:

- The window gets a fixed size and scale, whatever your screen is.
- The text cursor is hidden, because it blinks.
- A picture is only saved when the window has stopped changing.

Each picture is a part of the window. Its position is measured in the window, so it follows when the
layout changes. The pictures with an editor have a fixed width, and the one of the diff also a fixed
height.

## Changing the pictures

- **Other steps, or a new picture:** `suite.cjs`. For a new picture, also add it to the main README.
- **Other files or changes to review:** `example.cjs`.
- **Other theme or settings:** `run.cjs`.

A step can fail after an update of VS Code, because some steps look up parts of the window by names
that VS Code can change.
