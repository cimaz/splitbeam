'use strict';

/**
 * External drives: the removable disks, memory cards and optical discs the system has mounted.
 *
 * `list()` reports what is mounted right now, and `watch()` keeps reporting it as drives are
 * plugged in and pulled out, so the sidebar can follow along. Only drives the system has already
 * mounted are listed; mounting and unmounting stay with the desktop, as they need its privileges.
 */

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const childProcess = require('child_process');

// How often the mount list is read. A tick is cheap: on Linux it reads /proc/mounts, on macOS it
// lists /Volumes, and the watchers below usually get there first anyway.
const POLL_MS = 2500;

const OPTICAL = new Set(['iso9660', 'udf', 'cd9660']);

/** Where the desktop mounts drives for the user, each a folder whose children are the drives. */
function mountRoots() {
  if (process.platform === 'linux') {
    const user = os.userInfo().username;
    return ['/media', `/media/${user}`, `/run/media/${user}`, '/mnt'];
  }
  if (process.platform === 'darwin') return ['/Volumes'];
  return [];
}

// ---------- Linux ----------

/** /proc/mounts escapes spaces and a few other characters as octal, e.g. "My\040Disk". */
function unescapeMount(s) {
  return s.replace(/\\(\d{3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
}

async function linuxDrives() {
  let text;
  try {
    text = await fs.readFile('/proc/mounts', 'utf8');
  } catch {
    return [];
  }
  const prefixes = mountRoots().map((r) => r + '/');
  const seen = new Set();
  const drives = [];
  for (const line of text.split('\n')) {
    const [device, rawPoint, fstype, options] = line.split(' ');
    // Real block devices only: this skips tmpfs and the kernel's own mounts. Loop devices stay, so
    // a mounted disk image is listed like the drive the desktop shows; snaps use their own /snap
    // mount points and are left out by the folders below anyway.
    if (!device || !rawPoint || !device.startsWith('/dev/')) continue;
    const point = unescapeMount(rawPoint);
    if (!prefixes.some((p) => point.startsWith(p) && point.length > p.length)) continue;
    if (seen.has(point)) continue; // the same drive mounted twice
    seen.add(point);
    drives.push({
      id: point,
      // The desktop names the mount folder after the volume label, so the folder name is the label
      name: path.basename(point),
      path: point,
      kind: OPTICAL.has(fstype) ? 'optical' : 'drive',
      fs: fstype || '',
      device,
      readOnly: String(options || '').split(',').includes('ro'),
    });
  }
  return drives;
}

// ---------- macOS ----------

async function macDrives() {
  let names;
  try {
    names = await fs.readdir('/Volumes');
  } catch {
    return [];
  }
  let rootDev = null;
  try {
    rootDev = (await fs.stat('/')).dev;
  } catch {
    // fall through: without it the startup disk may be listed too
  }
  const drives = [];
  for (const name of names) {
    const point = path.join('/Volumes', name);
    try {
      if ((await fs.lstat(point)).isSymbolicLink()) continue; // the startup disk's own link
      const stat = await fs.stat(point);
      if (!stat.isDirectory()) continue;
      if (rootDev !== null && stat.dev === rootDev) continue; // the startup disk
      drives.push({ id: point, name, path: point, kind: 'drive', fs: '', readOnly: false });
    } catch {
      // a volume that went away between the listing and now
    }
  }
  return drives;
}

// ---------- Windows ----------

/**
 * Runs a command and resolves with its stdout. A command that fails rejects with what it printed on
 * stderr, tidied up, so the reason ("target is busy") can be shown; a missing command rejects with
 * ENOENT, which callers use to try the next way of doing the job.
 */
function run(cmd, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      err += `\n${cmd} took too long`;
      child.kill();
    }, timeout);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', reject); // includes ENOENT: the command is not installed
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(tidyError(err) || `${cmd} exited with ${code}`));
    });
  });
}

/** The useful line of a command's complaint, without the D-Bus and tool noise around it. */
function tidyError(stderr) {
  const lines = String(stderr).split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  let line = lines[lines.length - 1];
  line = line.replace(/GDBus\.Error:[\w.]+:\s*/g, '').replace(/^Error [a-z]+ing [^:]+:\s*/i, '');
  // udisks repeats itself: "Error unmounting /dev/sdb1: ...: target is busy"
  const parts = line.split(': ');
  return parts[parts.length - 1].trim() || line;
}

const WIN_KIND = { 2: 'removable', 3: 'drive', 4: 'network', 5: 'optical' };

// Volume labels change rarely, so they are only looked up again when the set of letters changes
let winCache = { key: null, info: {} };

/** Labels, filesystems and types by drive letter. Best effort: letters alone still work. */
async function windowsVolumeInfo(key) {
  if (winCache.key === key) return winCache.info;
  const info = {};
  try {
    const out = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_LogicalDisk | ForEach-Object ' +
        '{ "$($_.DeviceID)|$($_.DriveType)|$($_.VolumeName)|$($_.FileSystem)" }',
    ]);
    for (const line of out.split(/\r?\n/)) {
      const [id, type, label, fsName] = line.split('|');
      if (!id || !/^[A-Za-z]:$/.test(id.trim())) continue;
      info[id.trim()[0].toUpperCase()] = {
        label: (label || '').trim(),
        fs: (fsName || '').trim(),
        kind: WIN_KIND[Number(type)] || 'drive',
      };
    }
  } catch {
    // PowerShell missing or blocked; the letters below are still listed
  }
  winCache = { key, info };
  return info;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ready(root) {
  try {
    await fs.stat(root);
    return true;
  } catch {
    return false; // no drive in that slot, or no disc in the drive
  }
}

async function windowsDrives() {
  const system = (process.env.SystemDrive || 'C:').toUpperCase();
  const letters = [];
  // A: and B: are floppy slots; asking an empty one about itself is slow, so they are left out
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (`${letter}:` === system) continue;
    if (await ready(`${letter}:\\`)) letters.push(letter);
  }
  const info = await windowsVolumeInfo(letters.join(''));
  return letters.map((letter) => {
    const v = info[letter] || {};
    return {
      id: `${letter}:\\`,
      name: v.label ? `${v.label} (${letter}:)` : `${letter}:`,
      path: `${letter}:\\`,
      kind: v.kind || 'drive',
      fs: v.fs || '',
      readOnly: false,
    };
  });
}

// ---------- listing ----------

/** Adds `total` and `free` bytes, left undefined when the drive cannot answer. */
async function addCapacity(drive) {
  try {
    const st = await fs.statfs(drive.path);
    drive.total = st.blocks * st.bsize;
    drive.free = st.bavail * st.bsize;
  } catch {
    // unreadable or gone; the rest of the entry is still useful
  }
  return drive;
}

/** The drives mounted right now, sorted by name. */
async function list() {
  let drives = [];
  if (process.platform === 'linux') drives = await linuxDrives();
  else if (process.platform === 'darwin') drives = await macDrives();
  else if (process.platform === 'win32') drives = await windowsDrives();
  await Promise.all(drives.map(addCapacity));
  drives.sort((a, b) => a.name.localeCompare(b.name));
  return drives;
}

// ---------- ejecting ----------

/** Linux: the ways to unmount a drive, best first. Whichever is installed and allowed wins. */
function linuxEjectAttempts(drive) {
  const attempts = [];
  // udisks2 is what the desktop itself uses, so it unmounts without asking for a password
  if (drive.device) attempts.push(['udisksctl', ['unmount', '--no-user-interaction', '-b', drive.device]]);
  attempts.push(['gio', ['mount', '-u', drive.path]]);
  attempts.push(['umount', [drive.path]]);
  return attempts;
}

/**
 * Unmounts a drive so it can be pulled out safely, by the mount point as `list()` reports it.
 * Resolves once the system says it is done, and rejects with the reason it would not, such as a
 * file still open on the drive.
 */
async function eject(mountPath) {
  const drive = (await list()).find((d) => d.path === mountPath);
  if (!drive) throw new Error('That drive is not connected any more.');

  if (process.platform === 'darwin') {
    await run('diskutil', ['eject', drive.path]);
    return;
  }

  if (process.platform === 'win32') {
    const letter = /^([A-Za-z]):\\?$/.exec(drive.path);
    if (!letter) throw new Error('That drive cannot be ejected.');
    // The same "Eject" as the one in Explorer's right-click menu
    await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter[1]}:').InvokeVerb('Eject')`,
    ]);
    // That verb says nothing about how it went, so wait for the drive itself to go
    for (let i = 0; i < 12 && (await ready(drive.path)); i++) await delay(250);
    if (await ready(drive.path)) {
      throw new Error('Windows kept the drive mounted. Close anything still using it and try again.');
    }
    return;
  }

  let failure = null;
  for (const [cmd, args] of linuxEjectAttempts(drive)) {
    try {
      await run(cmd, args);
      // The disc of an unmounted drive still has to leave the tray
      if (drive.kind === 'optical' && drive.device) await run('eject', [drive.device]).catch(() => {});
      return;
    } catch (err) {
      // Not installed: try the next way. Anything else is the real reason, and the first one is
      // the one worth reporting, since it comes from the tool that knows this drive best.
      if (err.code !== 'ENOENT' && !failure) failure = err;
    }
  }
  throw failure || new Error('No way to unmount this drive was found. Installing udisks2 adds one.');
}

/** What a change is worth reporting for: free space only once the figure shown would differ. */
function signature(drives) {
  return JSON.stringify(
    drives.map((d) => [d.id, d.name, d.path, d.kind, d.fs, d.readOnly, d.total, Math.round((d.free || 0) / 1e8)])
  );
}

/**
 * Calls `onChange(drives)` with the full list whenever it changes. Returns a function that stops
 * watching. The mount folders are watched so a plugged-in drive shows up at once, with polling
 * behind it for the platforms and filesystems where that watch never fires.
 */
function watch(onChange) {
  let stopped = false;
  let last = null;
  let timer = null;
  let settle = null;
  const watchers = [];

  const tick = async () => {
    if (stopped) return;
    let drives = [];
    try {
      drives = await list();
    } catch {
      drives = [];
    }
    const sig = signature(drives);
    if (sig === last || stopped) return;
    last = sig;
    onChange(drives);
  };

  const loop = async () => {
    await tick();
    if (!stopped) timer = setTimeout(loop, POLL_MS);
  };

  for (const dir of mountRoots()) {
    try {
      // persistent: false so a watcher never keeps the app alive on its own
      const w = fsSync.watch(dir, { persistent: false }, () => {
        // A new mount folder appears before the filesystem is ready to answer, so give it a moment
        clearTimeout(settle);
        settle = setTimeout(tick, 500);
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch {
      // the folder does not exist on this system
    }
  }

  timer = setTimeout(loop, 0);

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(settle);
    for (const w of watchers) w.close();
  };
}

module.exports = { list, watch, eject };
