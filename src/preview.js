'use strict';

// What the preview dialog (Space) shows about one item, and nothing more: a file
// is never read whole. Text comes back as the first `TEXT_LIMIT` bytes, and
// pictures, sound and video are streamed to the renderer through the
// `splitbeam-file:` scheme, which serves only the paths `media()` has handed out
// during the open dialog and refuses everything else.
//
// Previewing is read-only and deliberately narrow: only the formats Chromium can
// decode on its own are offered as media, anything that reads as text is shown as
// text, and the rest gets its details and a pointer to F3. Files on a server are
// previewed from a temporary copy, which is why they carry a size limit that
// local files do not need; `release()` removes those copies.
//
// On macOS none of that is used: the space bar hands the file to Quick Look, the
// panel the space bar already opens in Finder, so the system's own previews and
// the formats it knows are what appear. The dialog stays as the fallback for when
// Quick Look will not start.

const fs = require('fs/promises');
const { createReadStream } = require('fs');
const { Readable } = require('stream');
const childProcess = require('child_process');
const os = require('os');
const path = require('path');
const remote = require('./sftp');

const SCHEME = 'splitbeam-file';
const TEXT_LIMIT = 256 * 1024; // how much of a text file is read
const BINARY_SNIFF = 8 * 1024; // how much of it is examined for NUL bytes
const REMOTE_LIMIT = 16 * 1024 * 1024; // a server file above this is not downloaded to preview
const REPLACEMENT_SHARE = 0.1; // more mis-decoded characters than this means it is not text

// Extensions per media kind, with the type to serve them as. Only formats
// Chromium decodes itself are here: a .heic or a .mkv is reported as having no
// preview rather than as a picture or a video that then fails to show.
const MEDIA_FORMATS = {
  image: {
    'image/png': 'png',
    'image/jpeg': 'jpg jpeg jfif',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/x-icon': 'ico',
    'image/svg+xml': 'svg',
  },
  audio: {
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg oga opus',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
  },
  video: {
    'video/mp4': 'mp4 m4v',
    'video/webm': 'webm',
    'video/ogg': 'ogv',
  },
};

const MEDIA_BY_EXT = new Map(); // extension -> { kind, type }
for (const [kind, types] of Object.entries(MEDIA_FORMATS)) {
  for (const [type, exts] of Object.entries(types)) {
    for (const ext of exts.split(' ')) MEDIA_BY_EXT.set(ext, { kind, type });
  }
}

const granted = new Set(); // local paths the scheme may serve while the dialog is open
const tempCopies = new Map(); // remote path -> local copy made for the preview
const tempDirs = []; // folders holding those copies, removed by release()

/** The extension of `p`, lowercase and without the dot; '' when it has none. */
function extOf(p) {
  const name = p.toLowerCase().slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf(path.sep)) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

/** The system's error text is not worth showing for the two that come up here. */
function friendly(err) {
  if (err && err.code === 'EACCES') return new Error('No permission to read this');
  if (err && err.code === 'ENOENT') return new Error('This is no longer there');
  return err;
}

/** "rwxr-xr-x" from the nine permission bits. */
function modeString(mode) {
  if (typeof mode !== 'number') return null;
  let out = '';
  for (let i = 8; i >= 0; i--) out += mode & (1 << i) ? 'rwx'[(8 - i) % 3] : '-';
  return out;
}

/**
 * What the renderer needs before it previews anything: the media kinds it can show,
 * as extension -> kind so both ends agree on one list, and whether this platform
 * hands previewing to the system instead.
 */
function capabilities() {
  const kinds = {};
  for (const [ext, { kind }] of MEDIA_BY_EXT) kinds[ext] = kind;
  return { kinds, native: process.platform === 'darwin' };
}

/** A local path for `p`: itself, or a temporary copy of a file on a server. */
async function localFor(p) {
  if (!remote.isRemote(p)) return p;
  const existing = tempCopies.get(p);
  if (existing) return existing;
  const st = await remote.statRaw(p);
  if (st && st.size > REMOTE_LIMIT) {
    throw new Error(`Too large to preview over SFTP (${Math.round(st.size / 1024 / 1024)} MB). F3 opens it.`);
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'splitbeam-preview-'));
  tempDirs.push(dir);
  const local = path.join(dir, remote.basename(p));
  await remote.download(p, local);
  tempCopies.set(p, local);
  return local;
}

/** Size, times, permissions and link target, without reading any of the contents. */
async function info(p) {
  if (remote.isRemote(p)) {
    const st = await remote.statRaw(p);
    if (!st) throw new Error('Cannot read this item');
    let linkTarget = null;
    if (st.isLink) {
      try {
        linkTarget = await remote.readLink(p);
      } catch {
        // a broken link, or a server that will not say
      }
    }
    return {
      size: st.size,
      mtime: st.mtimeMs,
      mode: modeString(st.mode),
      isDir: st.isDir,
      isLink: st.isLink,
      linkTarget,
    };
  }

  const st = await fs.lstat(p);
  const isLink = st.isSymbolicLink();
  let target = st;
  let linkTarget = null;
  let broken = false;
  if (isLink) {
    try {
      linkTarget = await fs.readlink(p);
    } catch {
      // unreadable link
    }
    try {
      target = await fs.stat(p); // follow it, as the pane's listing does
    } catch {
      broken = true; // describe the link itself
    }
  }
  return {
    size: target.size,
    mtime: target.mtimeMs,
    mode: modeString(target.mode & 0o777),
    isDir: target.isDirectory(),
    isLink,
    linkTarget,
    broken,
  };
}

/**
 * The start of `p` as text: `{ text, shown, truncated }`, or `{ binary: true }`
 * when it holds NUL bytes or too much of it does not decode as UTF-8.
 */
async function text(p) {
  let local;
  let handle;
  try {
    local = await localFor(p);
    handle = await fs.open(local, 'r');
  } catch (err) {
    throw friendly(err);
  }
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, TEXT_LIMIT));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    let chunk = buffer.subarray(0, bytesRead);
    if (chunk.subarray(0, BINARY_SNIFF).includes(0)) return { binary: true };

    // Stop at the last complete line so the cut never splits a character
    const truncated = size > bytesRead;
    if (truncated) {
      const nl = chunk.lastIndexOf(0x0a);
      if (nl > 0) chunk = chunk.subarray(0, nl + 1);
    }
    let out = chunk.toString('utf8');
    if (out.charCodeAt(0) === 0xfeff) out = out.slice(1); // byte order mark

    // A file in some other encoding decodes to a page of replacement characters
    let bad = 0;
    for (const ch of out) if (ch === '\uFFFD') bad++;
    if (bad > 8 && bad / out.length > REPLACEMENT_SHARE) return { binary: true };

    return { text: out, shown: chunk.length, truncated };
  } finally {
    await handle.close();
  }
}

/** How many folders, files and hidden items a folder holds, without going inside them. */
async function dirStats(p) {
  let names;
  try {
    names = remote.isRemote(p)
      ? (await remote.listRaw(p)).map((i) => ({ name: i.name, isDir: i.isDir }))
      : (await fs.readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, isDir: d.isDirectory() }));
  } catch (err) {
    throw friendly(err);
  }
  let dirs = 0;
  let files = 0;
  let hidden = 0;
  for (const item of names) {
    if (item.isDir) dirs++;
    else files++;
    if (item.name.startsWith('.')) hidden++;
  }
  return { dirs, files, hidden };
}

/** Allows the scheme to serve this file and returns the URL the renderer loads it from. */
async function media(p) {
  let local;
  try {
    local = await localFor(p);
  } catch (err) {
    throw friendly(err);
  }
  const format = MEDIA_BY_EXT.get(extOf(local));
  if (!format) throw new Error('Not a format that can be shown here');
  granted.add(local);
  return { url: `${SCHEME}://media/?p=${encodeURIComponent(local)}`, kind: format.kind };
}

/** Parses one "bytes=..." range against a known size; null when there is none, false when it cannot be met. */
function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  let start;
  let end;
  if (rawStart === '') {
    if (rawEnd === '') return null;
    start = Math.max(0, size - Number(rawEnd)); // the last N bytes
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }
  if (!(start >= 0) || start > end || start >= size) return false;
  return { start, end };
}

/**
 * Serves a granted file to the renderer's <img>, <audio> and <video>. Ranges are
 * answered so that seeking in a long video does not read it from the start, and
 * anything that was not granted is refused.
 */
async function serve(request) {
  let target = null;
  try {
    target = new URL(request.url).searchParams.get('p');
  } catch {
    // not a URL this scheme understands
  }
  if (!target || !granted.has(target)) return new Response('Not allowed', { status: 403 });

  let stat;
  try {
    stat = await fs.stat(target);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not a file', { status: 404 });

  const format = MEDIA_BY_EXT.get(extOf(target));
  const headers = {
    'Content-Type': format ? format.type : 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  const range = parseRange(request.headers.get('range'), stat.size);
  if (range === false) {
    return new Response('', { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stat.size}` } });
  }
  if (!range) {
    const body = Readable.toWeb(createReadStream(target));
    return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } });
  }
  const body = Readable.toWeb(createReadStream(target, { start: range.start, end: range.end }));
  return new Response(body, {
    status: 206,
    headers: {
      ...headers,
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
    },
  });
}

// ---------- macOS Quick Look ----------

let panel = null; // { child, path } while the Quick Look panel is up

/** Starts `qlmanage -p`, which is how a command opens the Quick Look panel. */
function startPanel(file) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn('qlmanage', ['-p', file], { stdio: 'ignore' });
    child.once('error', () => reject(new Error('Quick Look could not be started')));
    child.once('spawn', () => resolve(child));
  });
}

/** Closes the panel if one is up. True when there was one. */
function closeNative() {
  if (!panel) return false;
  const { child } = panel;
  panel = null;
  child.kill();
  return true;
}

/**
 * Shows `p` in Quick Look. Space again on the same file closes the panel, as it
 * does in Finder; on a different file the panel moves to that one. Resolves to
 * whether a panel is now up.
 */
async function native(p) {
  let local;
  try {
    local = await localFor(p);
  } catch (err) {
    throw friendly(err);
  }
  if (panel) {
    const again = panel.path === local;
    closeNative();
    if (again) return { shown: false };
  }
  const child = await startPanel(local);
  panel = { child, path: local };
  child.once('exit', () => {
    if (panel && panel.child === child) {
      panel = null;
      release(); // the temporary copy a server file was shown from is no longer needed
    }
  });
  return { shown: true };
}

/** Forgets what the closed dialog was allowed to read and removes any copies it downloaded. */
async function release() {
  granted.clear();
  closeNative();
  tempCopies.clear();
  const dirs = tempDirs.splice(0, tempDirs.length);
  await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => {})));
}

module.exports = { SCHEME, capabilities, info, text, dirStats, media, serve, native, closeNative, release };
