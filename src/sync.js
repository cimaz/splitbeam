// One-way folder sync for the main process.
//
// Either end may be a local path or an `sftp://` URL, in any combination: local to local, local to
// a server, a server to local, and between two folders on the same server or on two servers. Both
// ends are wrapped in a `Side`, so the comparison and the copying never ask which kind they have.
'use strict';

const { shell } = require('electron');
const fs = require('fs/promises');
const path = require('path');
const remote = require('./sftp');

// SFTP keeps whole seconds and FAT keeps two, so smaller differences are not a change
const MTIME_TOLERANCE = 2000;

// ---------- local and remote behind one interface ----------

/** One end of a sync: a root folder plus the handful of operations the sync needs on it. */
class Side {
  constructor(root) {
    this.remote = remote.isRemote(root);
    this.root = this.remote ? remote.normalize(root) : path.resolve(root);
  }

  /** Where `rel` — a "/"-separated path below the root, or '' for the root itself — lives. */
  at(rel) {
    if (!rel) return this.root;
    return this.remote ? remote.join(this.root, rel) : path.join(this.root, ...rel.split('/'));
  }

  /** The entries of one folder, each described by itself: a symlink is a link, never followed. */
  async readdir(rel) {
    if (this.remote) return remote.listRaw(this.at(rel));
    const names = await fs.readdir(this.at(rel));
    const entries = await Promise.all(
      names.map(async (name) => {
        const st = await this.stat(join(rel, name));
        return st && { name, ...st };
      })
    );
    return entries.filter(Boolean); // dropped: vanished or unreadable since the readdir
  }

  /** Describes one entry without following a link, or null when it is not there. */
  async stat(rel) {
    if (this.remote) return remote.statRaw(this.at(rel));
    try {
      const st = await fs.lstat(this.at(rel));
      return {
        isDir: st.isDirectory(),
        isLink: st.isSymbolicLink(),
        size: st.size,
        mtimeMs: st.mtimeMs,
        mode: st.mode & 0o777,
      };
    } catch {
      return null;
    }
  }

  readLink(rel) {
    return this.remote ? remote.readLink(this.at(rel)) : fs.readlink(this.at(rel));
  }

  makeSymlink(rel, target) {
    return this.remote ? remote.makeSymlink(this.at(rel), target) : fs.symlink(target, this.at(rel));
  }

  /** Creates a folder below the root, or the root itself for `rel` of ''. */
  mkdirp(rel) {
    return this.remote ? remote.mkdirp(this.at(rel)) : fs.mkdir(this.at(rel), { recursive: true }).then(() => {});
  }

  setMtime(rel, mtimeMs) {
    if (this.remote) return remote.setMtime(this.at(rel), mtimeMs);
    const when = new Date(mtimeMs);
    return fs.utimes(this.at(rel), when, when);
  }

  /** Deletes for good, whatever it is. */
  remove(rel) {
    return this.remote ? remote.remove(this.at(rel)) : fs.rm(this.at(rel), { recursive: true, force: true });
  }

  /** Deletes the way the user expects of this kind: to the trash locally, for good on a server. */
  trash(rel) {
    return this.remote ? remote.remove(this.at(rel)) : shell.trashItem(this.at(rel));
  }
}

function join(rel, name) {
  return rel ? `${rel}/${name}` : name;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** True when the two roots are the same folder or one holds the other, so a sync would eat itself. */
function overlaps(a, b) {
  if (a.remote !== b.remote) return false;
  if (a.remote) return remote.contains(a.root, b.root) || remote.contains(b.root, a.root);
  return isInside(a.root, b.root) || isInside(b.root, a.root);
}

// ---------- copying ----------

/** Copies one file, with its permissions and modification time. */
async function copyFile(src, srcRel, dst, dstRel, st) {
  if (src.remote && dst.remote) {
    // SFTP has no server-side copy, so the bytes travel through a temporary local file
    await remote.withTempDir(async (dir) => {
      const temp = path.join(dir, 'transfer');
      await remote.getFile(src.at(srcRel), temp);
      await remote.putFile(temp, dst.at(dstRel), st.mode);
    });
  } else if (dst.remote) {
    await remote.putFile(src.at(srcRel), dst.at(dstRel), st.mode);
  } else {
    await remote.getFile(src.at(srcRel), dst.at(dstRel), st.mode);
  }
  await dst.setMtime(dstRel, st.mtimeMs);
}

/**
 * Copies a file, folder or symlink from one side to the other, keeping modification times so that
 * the next comparison sees the two folders as equal. Folders are copied with everything in them.
 */
async function copy(src, srcRel, dst, dstRel, entry = null) {
  if (!src.remote && !dst.remote) {
    // A single recursive copy is faster, and keeps more (permissions, nested links), than walking
    await fs.cp(src.at(srcRel), dst.at(dstRel), {
      recursive: true,
      force: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
    return;
  }
  const st = entry || (await src.stat(srcRel));
  if (!st) throw new Error('It is no longer there');
  if (st.isLink) {
    await dst.makeSymlink(dstRel, await src.readLink(srcRel));
  } else if (!st.isDir) {
    await copyFile(src, srcRel, dst, dstRel, st);
  } else {
    await dst.mkdirp(dstRel);
    for (const child of await src.readdir(srcRel)) {
      await copy(src, join(srcRel, child.name), dst, join(dstRel, child.name), child);
    }
    // After its contents, which would otherwise set the folder's time again. A server that refuses
    // this is no problem: folder times are never compared.
    await dst.setMtime(dstRel, st.mtimeMs).catch(() => {});
  }
}

// ---------- comparing ----------

/**
 * Compares the two roots recursively and lists what a one-way sync would do: new (missing in the
 * target), update (size or modification time differ), replace (file, folder or link type differs,
 * or a link points elsewhere) and, when `deleteExtra` is set, delete (only in the target).
 */
async function buildPlan(src, dst, deleteExtra) {
  const actions = [];
  const errors = [];
  let unchanged = 0;

  async function walk(rel) {
    let srcEntries;
    try {
      srcEntries = await src.readdir(rel);
    } catch (err) {
      errors.push({ rel: rel || '.', message: err.message, isDir: true });
      return;
    }
    let dstEntries = [];
    try {
      dstEntries = await dst.readdir(rel);
    } catch {
      // the target folder is missing, so everything below it is new
    }
    const srcNames = new Set(srcEntries.map((e) => e.name));
    const inTarget = new Map(dstEntries.map((e) => [e.name, e]));

    for (const s of srcEntries) {
      const r = join(rel, s.name);
      const d = inTarget.get(s.name);
      const size = s.isDir ? 0 : s.size;

      if (!d) {
        actions.push({ type: 'new', rel: r, isDir: s.isDir, size });
      } else if (s.isDir && d.isDir) {
        await walk(r);
      } else if (s.isDir !== d.isDir || s.isLink !== d.isLink) {
        actions.push({ type: 'replace', rel: r, isDir: s.isDir, size });
      } else if (s.isLink) {
        let targets;
        try {
          targets = await Promise.all([src.readLink(r), dst.readLink(r)]);
        } catch (err) {
          errors.push({ rel: r, message: err.message, isDir: false });
          continue;
        }
        if (targets[0] === targets[1]) unchanged++;
        else actions.push({ type: 'replace', rel: r, isDir: false, size });
      } else if (s.size !== d.size || Math.abs(s.mtimeMs - d.mtimeMs) > MTIME_TOLERANCE) {
        actions.push({
          type: 'update',
          rel: r,
          isDir: false,
          size,
          targetNewer: d.mtimeMs > s.mtimeMs + MTIME_TOLERANCE,
        });
      } else {
        unchanged++;
      }
    }

    if (deleteExtra) {
      for (const d of dstEntries) {
        if (srcNames.has(d.name)) continue;
        actions.push({ type: 'delete', rel: join(rel, d.name), isDir: d.isDir, size: d.isDir ? 0 : d.size });
      }
    }
  }

  await walk('');
  return { actions, errors, unchanged };
}

// ---------- running ----------

async function runAction(action, src, dst) {
  switch (action.type) {
    case 'new':
    case 'update':
      await copy(src, action.rel, dst, action.rel);
      break;
    case 'replace':
      await dst.remove(action.rel);
      await copy(src, action.rel, dst, action.rel);
      break;
    case 'delete':
      await dst.trash(action.rel);
      break;
  }
}

const plans = new Map();
let planSeq = 0;
let activeRun = null;

/** Compares two folders and keeps the result, so that `run` applies exactly what was shown. */
async function plan(source, target, deleteExtra) {
  const src = new Side(source);
  const dst = new Side(target);
  if (overlaps(src, dst)) {
    throw new Error('Source and target must be separate folders, and neither can be inside the other');
  }
  const result = await buildPlan(src, dst, deleteExtra);
  const id = ++planSeq;
  plans.clear(); // only the latest comparison can be run
  plans.set(id, { src, dst, actions: result.actions });
  return {
    id,
    // for the wording of the dialog: a server has no trash, and no backslashes in its paths
    targetRemote: dst.remote,
    sep: !src.remote && !dst.remote ? path.sep : '/',
    ...result,
  };
}

async function run(id, onProgress) {
  const saved = plans.get(id);
  if (!saved) throw new Error('This comparison is out of date; compare again');
  plans.delete(id);
  const total = saved.actions.length;
  // The comparison only descends into folders both sides have, so every action's parent folder is
  // already in the target — except the target folder itself, which may not exist yet.
  if (total) await saved.dst.mkdirp('');
  const job = { cancelled: false };
  activeRun = job;
  const errors = [];
  let done = 0;
  try {
    for (const action of saved.actions) {
      if (job.cancelled) break;
      onProgress({ done, total, current: action.rel });
      try {
        await runAction(action, saved.src, saved.dst);
      } catch (err) {
        errors.push({ rel: action.rel, message: err.message, isDir: action.isDir });
      }
      done++;
    }
    onProgress({ done, total, current: '' });
  } finally {
    activeRun = null;
  }
  return { done, total, errors, cancelled: job.cancelled };
}

function cancel() {
  if (activeRun) activeRun.cancelled = true;
}

module.exports = { plan, run, cancel, Side, join };
