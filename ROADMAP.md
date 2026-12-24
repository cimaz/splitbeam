# Roadmap

SplitBeam is meant to stay small. It browses two folders side by side, moves files between them,
reaches SFTP servers and external drives, and keeps out of the way. That is the whole idea, and it
is already done — so this roadmap is short, and most of it is about what will *not* be added.

## Before 1.0: tests

The one thing missing for a 1.0 is a test suite. SplitBeam copies, moves and deletes other people's
files; a version number that says "trust this with your data" should rest on something more than
having clicked through it. There is no `test` script today and no framework.

The plan is [`node:test`](https://nodejs.org/api/test.html), which comes with Node and needs no new
dependency — the project has two runtime dependencies and two development ones, and it should stay
that way. Tests live in `test/`, run with `npm test` (`node --test test/`), and the release workflow
runs them before it builds anything.

What needs covering, in rough order of how much damage a bug there would do:

- **[src/transfer.js](src/transfer.js)** — the copy and move engine. The counting pass, the
  rename shortcut taken when both ends sit on one disk or one server, cancelling part way through
  without leaving a half-written file, and carrying on with the rest of a selection after one item
  fails.
- **[src/sync.js](src/sync.js)** — the comparison that decides what to copy: size and modification
  time with two seconds of tolerance, symbolic links compared by where they point rather than
  followed, items that exist only in the target, and the option that removes them.
- **[src/archive.js](src/archive.js)** — zipping a selection and extracting into the current folder,
  including an archive whose contents already sit in a single root folder.
- **[src/sftp.js](src/sftp.js)** — remote path handling, rename, and the deletes that are permanent
  because servers have no trash. Against a local SFTP server, not a mock, where that is practical.
- **[src/drives.js](src/drives.js)** — the parsing of each platform's mount listing, from captured
  real output on Linux, macOS and Windows.
- **[src/preview.js](src/preview.js)** — reading only the head of a file, telling text from binary, and
  the scheme that serves a preview: that it answers byte ranges correctly and refuses any path the open
  dialog was not given.

Of these, transfer, archive, drives and preview are plain Node and need nothing else to run.
[src/sync.js](src/sync.js) pulls in Electron's `shell` for `trashItem`, so it either takes that in as
an argument or the tests stand in for it.

A 1.0 does not need every branch covered. It needs the paths that touch someone's files covered well
enough that a change like the one that made a drag move instead of copy cannot quietly break them.

## Not planned

These come up for every dual pane file browser, and SplitBeam is choosing to go without them. Each
one would bring its own dialog, its own state and its own keys, and the app would slowly turn into
something you have to learn:

- A built-in viewer and editor. Space previews an item — on macOS by handing it to Quick Look, and
  elsewhere as a picture, a sound, a video, or the start of anything that reads as text — and that is as
  far as it goes: no editing, no searching inside a file, no
  page-by-page reader, and no formats beyond the ones the browser engine already decodes. F3 and F4 open
  the file in the application you already use for it, and that is the intended behaviour, not a
  placeholder.
- Searching for files by name or contents.
- Tabs in a pane.
- A quick filter inside a pane. Typing letters already jumps to a matching name.
- Renaming many files at once by pattern.
- A preferences window. What is worth remembering is remembered on its own.

A request for one of these is not a bug. If you need them, Krusader, Double Commander and Total
Commander are all good at them.

## Known limitation, not a blocker

The macOS builds are ad-hoc signed but not notarised, so Gatekeeper warns the first time the app is
opened; [the README](README.md#macos-opening-the-dmg-the-first-time) explains how to get past it.
Fixing it needs a paid Apple Developer account, which is a question of cost rather than of code, and
it will not hold 1.0 back.

## After 1.0

Fixing what is reported, keeping up with Electron and with the three platforms' quirks, and leaving
the rest alone.
