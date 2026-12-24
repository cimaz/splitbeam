# Changelog

All notable changes to SplitBeam are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.12.0] - 2026-12-25

### Changed

- **On macOS the space bar now opens Quick Look**, the system's own preview, instead of SplitBeam's.
  It is the same panel the space bar opens in Finder, so the previews, the formats and the keys are the
  ones the Mac already has — including everything SplitBeam cannot show itself, such as Pages, Numbers
  and Keynote documents, PDFs with their pages, and HEIC pictures. Space again on the same file closes
  the panel, as it does in Finder, and a file on a server is shown from a temporary copy that is removed
  when the panel closes. SplitBeam's own preview stays as the fallback and says so in the status line if
  Quick Look will not start. Linux and Windows are unchanged.

## [0.11.1] - 2026-12-25

### Fixed

- The preview dialog was drawn over the panes from the moment the window opened — empty, with no
  backdrop, and impossible to close, since the key and the button that close it do nothing while it is
  already shut. Its layout set `display` on the dialog itself, which overrides the `display: none` a
  browser gives a dialog that is not open, so it was never hidden in the first place; the layout now
  applies only while it is open. Introduced in 0.11.0.

## [0.11.0] - 2026-12-24

### Added

- **Preview** with the space bar: a look at the item under the cursor without opening anything. Pictures,
  sound and video appear in the dialog when they are in a format the browser engine decodes itself (PNG,
  JPEG, GIF, WebP, AVIF, BMP, ICO and SVG; MP3, WAV, FLAC, Ogg, Opus, M4A and AAC; MP4, WebM and Ogg), and
  anything that reads as text is shown from the beginning — code, logs, CSV, configuration, a file with no
  extension at all — up to 256 KB, cut at a line ending. A folder says how much it holds; a file in a
  format that cannot be shown gives its details and points at F3. The footer carries the size, the
  modification date, the permissions, a link's target and a picture's dimensions.

  With the preview open, ↑ and ↓ move to the next item and the preview follows, PgUp/PgDn and the wheel
  scroll it, Enter opens the item in its application and Esc closes. It is also in an item's right-click
  menu and on the key bar. A file on a server is previewed from a temporary copy, which is removed when
  the dialog closes, and carries a 16 MB limit that local files do not need. Nothing is written, and
  pictures, sound and video are read through a scheme of SplitBeam's own that serves only the file being
  previewed.

### Changed

- **Space now opens the preview** rather than toggling the selection. Insert still toggles it, as do
  Shift+↑/↓ and Ctrl+click, so the only thing that changed is which key does which.

- Dragging items onto the other pane now **moves** them, which is what a drag between two panes of the
  same window is normally taken to mean. Hold Ctrl (Cmd on macOS) while dropping to copy instead.

## [0.10.0] - 2026-12-10

### Added

- **Drives** in the sidebar, below Network: the external drives the system has mounted — USB sticks, memory cards,
  portable disks and optical discs — with the free space beside each name. A drive appears as soon as it is plugged
  in and goes when it is pulled out, and a pane left inside one that disappears returns to the home folder instead
  of showing an error. Click a drive to open it in the active pane, or right-click for the other pane, favorites or
  the path. Linux lists what is mounted under `/media`, `/run/media` and `/mnt` (a mounted disk image included),
  macOS the volumes in `/Volumes` apart from the startup disk, and Windows the drive letters other than the system
  drive, named by volume label.

- **Compress to zip** in an item's right-click menu packs what is selected into a single zip in the same
  folder, next to the original: a file or folder is named after itself (`Report.odt` becomes `Report.zip`,
  the folder `Photos` becomes `Photos.zip`), and several items together are named after the folder holding
  them. Folders go in whole, with everything inside them, and the zip holds plain names, no leading path.
  An existing `Photos.zip` is never overwritten — the new one becomes `Photos (2).zip` — and the archive is
  built aside and only put in place once it is complete, so a failure leaves nothing half-written behind.
  It uses whichever tool the system has (`zip`, `7z`, or the `tar` that ships with Windows and macOS) and
  says which to install if there is none. Network locations are not supported.

- **Eject** in a drive's right-click menu unmounts it so it can be pulled out safely. Panes inside the drive step
  back to the home folder first; if something still holds a file open on it, the reason is shown and the drive stays
  mounted, with those panes returned to where they were. Linux goes through udisks2, as the desktop does, so it
  needs no password, falling back to `gio` and `umount`; macOS uses `diskutil eject`, Windows the Eject that
  Explorer offers, and an optical disc leaves the tray too. Mounting a drive stays with the desktop.

## [0.9.0] - 2026-12-09

### Added

- Copying and moving (F5/F6, drag and drop) now show how far the whole set has got. The files are
  counted first, then a progress bar follows every file and byte of the transfer, naming the file
  being written, and **Cancel** stops it where it stands — the half-written file is removed rather
  than left behind. Folders are copied file by file, so the bar keeps moving inside a deep one, and
  a large local file moves it as it is written. Whatever failed is listed when it is over, with the
  rest of the set still copied; transfers that are over in a moment show no dialog at all. Moving
  within one disk, or within one server, is still a rename and stays instant.

- Sync now works with SFTP servers, not just local folders: local ↔ server in either direction, and
  server ↔ server, including between two different servers. The comparison reads both sides the same
  way, and copies carry the source's modification time and permissions across, so syncing the same
  pair again reports nothing to do. Symbolic links are compared by where they point and recreated as
  links. With the option to remove items that exist only in the target, a local target still gets its
  trash while a server target is deleted for good — the dialog now says which.

## [0.8.1] - 2026-12-01

### Fixed

- macOS: opening the .dmg no longer makes macOS report SplitBeam as damaged and offer to trash it.
  electron-builder's repacking invalidated the signature Electron's binaries ship with, and Apple
  Silicon refuses to run a binary whose signature is broken, so the app could not start at all. The
  build now ad-hoc signs the bundle (`scripts/mac-sign.js`, no Apple Developer account needed) and
  fails if the result does not verify. The builds are still not notarised, so Gatekeeper asks for
  confirmation on the first launch — README says how.

## [0.8.0] - 2026-11-29

### Added

- Files now show an icon for their type instead of the same blank page: documents, spreadsheets,
  code, archives, images, audio, video, fonts, keys, databases and others each get their own glyph
  and colour, picked from the extension, with names like `Makefile`, `LICENSE` and `.gitignore`
  recognised too. Unknown types keep the plain page icon. The list of changes in the Sync dialog
  shows the same icons beside each path.

## [0.7.0] - 2026-11-29

### Added

- "Open with" in the right-click menu of files: the applications registered for the file's type (the
  default first), and "Other application…" with every installed application, a search box and
  "Browse for a program". On Windows it opens the system's own Open with dialog. Files on SFTP servers
  are downloaded to a temporary copy first.

## [0.6.1] - 2026-10-26

### Added

- macOS builds: the release now includes a .dmg for Intel and Apple Silicon (unsigned; open it with
  right-click > Open the first time). `npm run dist:mac` builds it locally on a Mac.

## [0.6.0] - 2026-10-26

### Added

- "Open terminal" in the right-click menu of a folder's background opens a terminal in that folder
  ($TERMINAL, the system default terminal or a common one on Linux; Windows Terminal or Command Prompt
  on Windows).
- "New file" (Shift+F4) in the right-click menus creates an empty file, locally or on an SFTP server;
  it never overwrites an existing file.
- "Extract here" in the right-click menu of archives (zip, tar.gz/bz2/xz/zst, 7z, rar, single .gz/.bz2/
  .xz/.zst files), also for several selected archives. A single top-level item is placed next to the
  archive; several go into a folder named after it. Nothing existing is overwritten ("name (2)" instead).
  Uses the system's tar, unzip or 7z.

## [0.5.2] - 2026-10-24

### Changed

- The F1 Menu button is now the first button in the bottom bar.

## [0.5.1] - 2026-10-24

### Fixed

- The Favorites + button seemed to do nothing when the active pane's folder was already a favorite;
  it now highlights that favorite and explains why nothing was added.

## [0.5.0] - 2026-10-24

### Added

- Windows version: installer (choose the install folder) and portable .exe. Other drives appear in
  Favorites on first start, and SSH agent sign-in uses the Windows OpenSSH agent.
- Release workflow on GitHub Actions: pushing a version tag builds the Linux and Windows packages and
  publishes the GitHub release with the changelog notes.

## [0.4.0] - 2026-10-24

### Added

- Menu (F1 or the Menu button) showing the installed version, with Check for updates,
  GitHub repository and About SplitBeam.

### Changed

- The automatic update check now runs only at startup instead of every 6 hours.

## [0.3.0] - 2026-10-24

### Added

- Update notification: SplitBeam checks GitHub for a newer release at startup and every 6 hours and
  shows a bar with Download (the .deb or AppImage matching your install), Release notes and
  Skip this version.

## [0.2.0] - 2026-10-24

### Added

- Network section in the sidebar for SFTP servers: password, SSH key (with passphrase) or SSH agent
  sign-in; browse, copy, move, rename, create folders and delete on servers, including transfers between
  servers. Server fingerprints are confirmed on first connection and changes are flagged. Dropped
  connections reconnect automatically.

## [0.1.0] - 2026-10-24

### Added

- Dual pane file browser with sortable Name, Size and Modified columns, editable path bar,
  back/forward history and remembered pane locations.
- Keyboard workflow: F2 rename, F3/F4 open, F5 copy and F6 move to the other pane,
  F7 new folder, F8/Delete move to trash, type-ahead search, Ctrl+H hidden files,
  Ctrl+U swap panes, Ctrl+M mirror the active folder in the other pane.
- Multi-selection with Space/Insert, Ctrl+click and Shift+click; drag items to the other pane
  to copy (Shift to move).
- Favorites sidebar with Home, Desktop, Documents and Downloads by default; add the current
  folder with + or Ctrl+D, remove on hover, drag to reorder.
- Right-click menus for items and for the folder background, also on the Menu key and Shift+F10.
- Recursive one-way folder Sync (Ctrl+S) in either direction, with a preview of changes,
  optional trashing of target-only items, progress and cancel.
- .deb and AppImage packages.
- Released under the MIT License.

[Unreleased]: https://github.com/cimaz/splitbeam/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/cimaz/splitbeam/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/cimaz/splitbeam/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/cimaz/splitbeam/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/cimaz/splitbeam/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/cimaz/splitbeam/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/cimaz/splitbeam/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/cimaz/splitbeam/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/cimaz/splitbeam/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/cimaz/splitbeam/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/cimaz/splitbeam/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/cimaz/splitbeam/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/cimaz/splitbeam/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/cimaz/splitbeam/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/cimaz/splitbeam/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/cimaz/splitbeam/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/cimaz/splitbeam/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/cimaz/splitbeam/releases/tag/v0.1.0
