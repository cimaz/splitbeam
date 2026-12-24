# SplitBeam

A keyboard-friendly dual pane file browser built on Electron.

It is meant to stay small: see [ROADMAP.md](ROADMAP.md) for what is still missing before 1.0 and
what will deliberately never be added.

## Run

```sh
npm install
npm start
```

## Build packages

```sh
npm run dist            # both .deb and AppImage
npm run dist:deb        # .deb only
npm run dist:appimage   # AppImage only
```

`npm run dist:win` builds the Windows installer and portable .exe (on Linux this needs Wine; the release
workflow below builds them on GitHub's Windows machines instead). `npm run dist:mac` builds the Intel and
Apple Silicon .dmg, and only works on a Mac.

Packages are written to `dist/`. Install the .deb with `sudo apt install ./dist/splitbeam-<version>-amd64.deb`;
the AppImage runs directly after `chmod +x` (it needs `libfuse2`). The app icon source is `build/icon.svg`.

## macOS: opening the .dmg the first time

The macOS builds are **not signed with an Apple Developer certificate and not notarised**, because that
needs a paid Apple Developer account. They are ad-hoc signed by `scripts/mac-sign.js` so that macOS will
run them at all — without that signature Apple Silicon refuses to launch the app and reports it as
damaged.

Because the app is not notarised, Gatekeeper still blocks the first launch, saying SplitBeam is from an
unidentified developer or that Apple cannot check it for malicious software. Either of these opens it:

- Open the .dmg, drag SplitBeam to Applications, then **right-click the app > Open** and confirm. On
  macOS 15 and later: try to open it once, then go to **System Settings > Privacy & Security** and press
  **Open Anyway**.
- Or clear the quarantine flag the download added:

  ```sh
  xattr -dr com.apple.quarantine /Applications/SplitBeam.app
  ```

Only the first launch asks; afterwards the app opens normally. To ship a build that opens without any of
this, sign it with a "Developer ID Application" certificate and notarise it: drop `identity: null` from the
`mac` section of package.json, add `notarize` with your Apple ID credentials, and the ad-hoc hook becomes
unnecessary.

## Versioning and releases

SplitBeam follows [Semantic Versioning](https://semver.org) and records changes in [CHANGELOG.md](CHANGELOG.md).
The version shows in the window title and with `splitbeam --version`.

1. As you work, add entries under `## [Unreleased]` in CHANGELOG.md (`### Added`, `### Changed`, `### Fixed`, …).
2. With a clean working tree, run one of:

   ```sh
   npm run release:patch   # 0.1.0 -> 0.1.1  bug fixes
   npm run release:minor   # 0.1.0 -> 0.2.0  new features
   npm run release:major   # 0.1.0 -> 1.0.0  breaking changes
   ```

   This bumps the version in package.json, moves the Unreleased entries into a dated section,
   commits as "Release vX.Y.Z" and tags `vX.Y.Z`. It stops if Unreleased is empty.
3. Push with `git push --follow-tags`. The tag starts the **Release** workflow on GitHub Actions
   (`.github/workflows/release.yml`), which builds the .deb, AppImage, Windows installer and portable .exe
   and publishes a GitHub release with this version's changelog notes. It can also be run by hand from the
   Actions tab for an existing tag. If one platform's build does not run — GitHub does not always hand out
   a hosted macOS runner before the job times out — the release is still published with the packages that
   were built; re-running the failed build from the Actions tab adds its packages to the release already
   there.
4. Done. If you publish by hand instead, attach the .deb and AppImage built with `npm run dist`. Running copies of SplitBeam
   check `https://api.github.com/repos/cimaz/splitbeam/releases/latest` once at startup and offer the
   update (you can also check any time from the Menu, F1); that request is the only network traffic SplitBeam makes besides your SFTP servers.

## Keys

| Key | Action |
| --- | --- |
| Tab, ←/→ | Switch active pane |
| ↑/↓, PgUp/PgDn, Home/End | Move cursor |
| Enter / double-click | Open folder or file (default app) |
| Backspace, Alt+↑ | Parent folder |
| Alt+←/→, mouse back/forward | History back/forward |
| Space | Preview the item under the cursor (Quick Look on macOS) |
| Insert, Shift+↑/↓ | Toggle selection |
| Ctrl+click, Shift+click | Toggle / range select |
| Ctrl+A, Esc | Select all / clear selection |
| F2 | Rename |
| F3 / F4 | Open with default app |
| F5 | Copy to other pane |
| F6 | Move to other pane |
| F7 | New folder |
| Shift+F4 | New (empty) file |
| F8 / Delete | Move to trash |
| Ctrl+H | Toggle hidden files |
| Ctrl+U | Swap panes |
| Ctrl+M | Mirror active pane's folder in the other pane |
| Ctrl+S | Sync folders (recursive, one way, local or server) |
| F1 | Menu: installed version, check for updates, GitHub repository, About |
| Ctrl+L | Edit path (supports `~`) |
| Ctrl+R | Refresh |
| Ctrl+Home | Home folder |
| Ctrl+D | Add current folder to favorites |
| Type letters | Jump to matching name |
| Right-click, Menu key, Shift+F10 | Context menu for the item or folder (Preview, Open with, Extract here and Compress to zip on items, Open terminal on the folder) |

**Preview** (Space) shows the item under the cursor without opening anything.

On **macOS** that is Quick Look itself — the same panel the space bar opens in Finder, with the system's
own previews and every format the Mac knows, including the ones below that SplitBeam cannot show. Space
again on the same file closes the panel, as it does in Finder, and a file on a server is shown from a
temporary copy. SplitBeam's own preview, described next, is the fallback for when Quick Look will not
start.

Everywhere else the preview is a panel of SplitBeam's own: pictures, sound and video
in the formats the browser engine decodes itself (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG; MP3, WAV,
FLAC, Ogg, Opus, M4A, AAC; MP4, WebM, Ogg), and the beginning of anything that reads as text — code,
logs, CSV, configuration, a file with no extension at all — up to 256 KB. A folder shows what it holds,
and anything else shows its details and leaves the opening to F3. It is a look, not a viewer: there is
no editing, no searching and no page-by-page reader. ↑ and ↓ move to the next item with the preview
still open, PgUp/PgDn and the wheel scroll it, Enter opens the item and Esc closes. A file on a server
is previewed from a temporary copy, so it carries a 16 MB limit that local files do not.

The **Favorites** sidebar starts with Home, Desktop, Documents and Downloads. Click one to open it in the
active pane, use **+** (or Ctrl+D) to add the active pane's current folder, and hover a favorite to remove it with **×**. Drag favorites up or down to reorder them.

**Sync** copies one pane's folder into the other, recursively. Pick the direction (left → right or right → left),
review the list of changes, then confirm. New and changed files are copied with their timestamps and permissions;
files that exist only in the target are kept unless you tick the option to remove them. Either pane may be a local
folder or a folder on an SFTP server, in any combination — local ↔ local, local ↔ server, and server ↔ server, even
between two different servers (the data then passes through this computer). Because timestamps are carried over,
syncing the same pair again finds nothing to do. Files are compared by size and modification time, with two
seconds of tolerance, since SFTP and some filesystems only keep whole seconds. Symbolic links are compared by
where they point and recreated as links, never followed. Deleting items that exist only in the target moves them
to the trash locally, but on a server it deletes them for good, which the option says when the target is a server.

**Network** (below Favorites) holds your SFTP servers. Click **+** to add one: host, port, username, the folder
to start in, and how to sign in — password (asked when connecting and kept in memory only, never saved), an SSH key
file (passphrases are asked for too) or your SSH agent. Click a server to open it in the active pane; right-click
for Open in other pane, Edit, Disconnect and Remove. A green dot marks connected servers.

Remote folders work like local ones: browse, rename, create folders and copy or move with F5/F6 or drag and drop,
in any direction (local ↔ server, server ↔ server). Opening a remote file downloads a temporary copy. Servers have
no trash, so deleting on a server is permanent. The first connection shows the server's fingerprint to confirm; if
it later changes, SplitBeam warns before connecting.

**Drives** (below Network) lists the external drives the system has mounted — USB sticks, memory cards, portable
disks and optical discs. They appear the moment one is plugged in and go again when it is pulled out; a pane left
inside a drive that disappears returns to your home folder rather than showing an error. Click a drive to open it in
the active pane; right-click for Open in other pane, Add to favorites, Copy path and **Eject**. Each row shows the
free space, and hovering adds the mount point, the filesystem and the total size. On Linux that is whatever is
mounted under `/media`, `/run/media` or `/mnt`; on macOS the volumes in `/Volumes` other than the startup disk; on
Windows the drive letters other than the system drive, named by their volume label. **↻** looks again, in case a
mount goes unnoticed.

**Eject** unmounts the drive so it can be pulled out without losing anything. Panes inside it step back to your home
folder first, and if the drive will not let go — usually a file still open on it — SplitBeam says why and leaves the
drive mounted, putting those panes back where they were. On Linux it asks udisks2, the same way your desktop does,
so no password is needed, with `gio` and `umount` behind it; macOS uses `diskutil eject` and Windows the same Eject
as Explorer's right-click menu. A disc leaves the tray as well. Mounting a drive is still your desktop's job.

Each file carries an icon for its type — document, spreadsheet, code, archive, image, audio, video,
font, key, database and so on — worked out from its extension, or from the name for files like
`Makefile`, `LICENSE` and `.gitignore`. Files of a type SplitBeam does not know keep a plain page icon.
The same icons appear beside each path in the Sync dialog's list of changes.
The types and their colours live in [src/renderer/fileicons.js](src/renderer/fileicons.js) and the
`--icon-*` variables in [src/renderer/styles.css](src/renderer/styles.css).

Drag items onto the other pane to move them; hold Ctrl (Cmd on macOS) while dropping to copy instead.

**Copying and moving** (F5, F6 or a drag) counts the files first and then shows a progress bar for the
whole set — how many files and bytes of the total have arrived, and which file is being written.
Cancel stops it where it stands, leaving no half-written file. Anything that could not be copied is
listed at the end, and the rest of the selection still goes. Moving inside one disk, or inside one
server, is a rename and happens at once.
Favorites, pane locations, sorting and the hidden-files setting are remembered between sessions.

## License

[MIT](LICENSE) © 2026 cimaz
