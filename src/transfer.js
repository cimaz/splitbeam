// Copying and moving items between the panes, with progress over the whole set.
//
// The renderer asks for one transfer of several items. Every folder is walked first, to learn how
// many files and bytes are coming, and the copying then goes file by file so the progress bar
// follows the real work instead of jumping once per selected item. Either end may be local or
// `sftp://`, in any combination: the `Side` wrapper the folder sync uses hides which is which.
'use strict';

const fs = require('fs/promises');
const { createReadStream, createWriteStream } = require('fs');
const { pipeline } = require('stream/promises');
const path = require('path');
const remote = require('./sftp');
const { Side, join } = require('./sync');

// A local file this size or larger is streamed, so the bar moves inside it; below it a single
// fs.copyFile is faster (and may share blocks on file systems that can).
const STREAM_FROM = 8 * 1024 * 1024;

// At most one progress message per this many milliseconds: a folder of small files would otherwise
// flood the renderer with more messages than it can paint.
const PROGRESS_MS = 100;

/** Thrown to unwind out of the walk when the user cancels; never reported as an error. */
class Cancelled extends Error {
  constructor() {
    super('Cancelled');
    this.cancelled = true;
  }
}

/** Counters and the progress channel for one transfer, shared by the scan and the copying. */
class Job {
  constructor(onProgress) {
    this.onProgress = onProgress;
    this.cancelled = false;
    // Stops a local file that is being streamed, so cancelling a huge one does not wait for it.
    // A file on its way over SFTP cannot be interrupted; the cancel takes effect after it.
    this.stop = new AbortController();
    this.phase = 'scan'; // 'scan' while counting, 'copy' while copying
    this.totalFiles = 0;
    this.totalBytes = 0;
    this.files = 0;
    this.bytes = 0;
    this.current = '';
    this.sentAt = 0;
  }

  cancel() {
    this.cancelled = true;
    this.stop.abort();
  }

  check() {
    if (this.cancelled) throw new Cancelled();
  }

  post(force = false) {
    const now = Date.now();
    if (!force && now - this.sentAt < PROGRESS_MS) return;
    this.sentAt = now;
    this.onProgress({
      phase: this.phase,
      files: this.files,
      totalFiles: this.totalFiles,
      bytes: this.bytes,
      totalBytes: this.totalBytes,
      current: this.current,
    });
  }
}

const nameOf = (p) => (remote.isRemote(p) ? remote.basename(p) : path.basename(p));

/**
 * How the destination relates to the source: 'same' for the very same item, 'inside' when the
 * destination sits below the source folder (which would copy a folder into itself), else 'ok'.
 */
function relation(src, dest) {
  const srcRemote = remote.isRemote(src);
  if (srcRemote !== remote.isRemote(dest)) return 'ok';
  if (srcRemote) {
    if (!remote.sameSession(src, dest)) return 'ok';
    const a = remote.normalize(src);
    const b = remote.normalize(dest);
    if (a === b) return 'same';
    return remote.contains(a, b) ? 'inside' : 'ok';
  }
  const a = path.resolve(src);
  const b = path.resolve(dest);
  if (a === b) return 'same';
  return b.startsWith(a + path.sep) ? 'inside' : 'ok';
}

// ---------- counting ----------

/** Adds one item, with everything below it, to the job's totals. */
async function scan(side, rel, st, label, job) {
  job.check();
  if (!st) return;
  if (st.isLink || !st.isDir) {
    job.totalFiles++;
    if (!st.isLink) job.totalBytes += st.size || 0;
    job.current = label;
    job.post();
    return;
  }
  job.current = label;
  job.post();
  let entries;
  try {
    entries = await side.readdir(rel);
  } catch {
    return; // unreadable: reported when the copying reaches it
  }
  for (const entry of entries) {
    await scan(side, join(rel, entry.name), entry, `${label}/${entry.name}`, job);
  }
}

// ---------- copying ----------

/** Copies one file's bytes, reporting every chunk, and keeps its permissions and modification time. */
async function copyFile(src, srcRel, dst, dstRel, st, job) {
  let counted = 0;
  const step = (delta) => {
    counted += delta;
    job.bytes += delta;
    job.post();
  };

  if (src.remote && dst.remote) {
    // SFTP has no server-side copy, so the bytes travel through a temporary local file; each half
    // of the trip is worth half the file, so the total still adds up to its size.
    await remote.withTempDir(async (dir) => {
      const temp = path.join(dir, 'transfer');
      await remote.getFile(src.at(srcRel), temp, null, (d) => step(d / 2));
      await remote.putFile(temp, dst.at(dstRel), st.mode, (d) => step(d / 2));
    });
  } else if (dst.remote) {
    await remote.putFile(src.at(srcRel), dst.at(dstRel), st.mode, step);
  } else if (src.remote) {
    await remote.getFile(src.at(srcRel), dst.at(dstRel), st.mode, step);
  } else {
    await copyLocalFile(src.at(srcRel), dst.at(dstRel), st, step, job.stop.signal);
  }

  // The size in the plan is what the bar was sized for, so settle the difference when the file
  // turned out to be a different length (or SFTP reported nothing at all).
  step((st.size || 0) - counted);
  await dst.setMtime(dstRel, st.mtimeMs).catch(() => {});
}

async function copyLocalFile(from, to, st, step, signal) {
  if ((st.size || 0) < STREAM_FROM) {
    await fs.copyFile(from, to);
  } else {
    const read = createReadStream(from, { highWaterMark: 1024 * 1024 });
    read.on('data', (chunk) => step(chunk.length));
    await pipeline(read, createWriteStream(to), { signal });
  }
  if (st.mode != null) await fs.chmod(to, st.mode).catch(() => {});
}

/**
 * Copies one file, folder or symlink. Folders are walked here rather than copied in one call, so
 * that progress arrives per file; what fails is recorded and the rest of the folder still goes.
 */
async function copyNode(src, srcRel, dst, dstRel, st, label, job, errors) {
  job.check();
  if (st.isLink) {
    try {
      const target = await src.readLink(srcRel);
      if (await dst.stat(dstRel)) await dst.remove(dstRel);
      await dst.makeSymlink(dstRel, target);
      job.files++;
      job.current = label;
      job.post();
    } catch (err) {
      job.check(); // the cancel reached it, which is not a failure to report
      errors.push({ rel: label, message: err.message, isDir: false });
    }
    return;
  }

  if (!st.isDir) {
    job.current = label;
    job.post();
    try {
      await copyFile(src, srcRel, dst, dstRel, st, job);
      job.files++;
      job.post();
    } catch (err) {
      // Half a file is worse than none, so the incomplete copy goes
      await dst.remove(dstRel).catch(() => {});
      job.check(); // a file stopped half way by the cancel is not an error to report
      errors.push({ rel: label, message: err.message, isDir: false });
    }
    return;
  }

  let entries;
  try {
    await dst.mkdirp(dstRel);
    entries = await src.readdir(srcRel);
  } catch (err) {
    job.check();
    errors.push({ rel: label, message: err.message, isDir: true });
    return;
  }
  for (const entry of entries) {
    await copyNode(src, join(srcRel, entry.name), dst, join(dstRel, entry.name), entry, `${label}/${entry.name}`, job, errors);
  }
  // After its contents, which would otherwise set the folder's time again
  await dst.setMtime(dstRel, st.mtimeMs).catch(() => {});
}

// ---------- moving ----------

/**
 * Moves an item without copying it, when the two ends allow it: a rename on one file system, or a
 * rename on one server. Returns false when the bytes have to travel after all.
 */
async function fastMove(src, dst, name) {
  const dest = dst.at(name);
  if (remote.isRemote(src) !== remote.isRemote(dest)) return false;
  if (remote.isRemote(src)) {
    if (!remote.sameSession(src, dest)) return false;
    await remote.moveWithin(src, dest);
    return true;
  }
  if (await dst.stat(name)) await dst.remove(name);
  try {
    await fs.rename(src, dest);
    return true;
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    return false; // across file systems: copy, then delete the source
  }
}

// ---------- running ----------

let active = null;

/**
 * Copies or moves `items` into `destDir`. `onProgress` is called with the counters as the work
 * goes; the result says how much was done, what failed, and whether it was cancelled.
 */
async function run(items, destDir, isMove, onProgress) {
  const job = new Job(onProgress);
  active = job;
  const dst = new Side(destDir);
  const errors = [];
  const pending = [];
  try {
    // Items a rename can handle are out of the way before anything is counted, so a move within one
    // file system stays instant however many files it holds.
    for (const src of items) {
      const name = nameOf(src);
      try {
        job.check();
        const how = relation(src, dst.at(name));
        if (how === 'same') {
          if (isMove) continue; // moving onto itself does nothing
          throw new Error('Source and destination are the same');
        }
        if (how === 'inside') throw new Error(`Cannot ${isMove ? 'move' : 'copy'} a folder into itself`);
        if (isMove && (await fastMove(src, dst, name))) continue;
        pending.push({ src, name, side: new Side(src) });
      } catch (err) {
        if (err.cancelled) throw err;
        errors.push({ rel: name, message: err.message, isDir: false });
      }
    }

    job.phase = 'scan';
    job.post(true);
    for (const item of pending) {
      item.st = await item.side.stat('');
      await scan(item.side, '', item.st, item.name, job);
    }

    job.phase = 'copy';
    job.current = '';
    job.post(true);
    if (pending.length) await dst.mkdirp('');
    for (const item of pending) {
      try {
        job.check();
        if (!item.st) throw new Error('It is no longer there');
        const existing = await dst.stat(item.name);
        // An item of another kind in the way cannot be written over, so it goes first; the renderer
        // has already asked about the overwrite by this point.
        if (existing && (Boolean(existing.isDir) !== Boolean(item.st.isDir) || Boolean(existing.isLink) !== Boolean(item.st.isLink))) {
          await dst.remove(item.name);
        } else if (existing && isMove) {
          await dst.remove(item.name); // a move replaces the destination rather than merging into it
        }
        const before = errors.length;
        await copyNode(item.side, '', dst, item.name, item.st, item.name, job, errors);
        // Nothing is deleted while a part of it failed to arrive
        if (isMove && errors.length === before) await item.side.remove('');
      } catch (err) {
        if (err.cancelled) throw err;
        errors.push({ rel: item.name, message: err.message, isDir: Boolean(item.st && item.st.isDir) });
      }
    }
  } catch (err) {
    if (!err.cancelled) throw err;
  } finally {
    active = null;
  }

  job.current = '';
  job.post(true);
  return {
    files: job.files,
    totalFiles: job.totalFiles,
    bytes: job.bytes,
    totalBytes: job.totalBytes,
    errors,
    cancelled: job.cancelled,
  };
}

function cancel() {
  if (active) active.cancel();
}

module.exports = { run, cancel };
