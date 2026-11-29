// "Open with" for the main process.
//
// Linux: applications come from the freedesktop desktop entries (*.desktop) and MIME associations
// (mimeinfo.cache, mimeapps.list) in the XDG data and config directories, the same sources the system's
// file manager uses, so Flatpak apps are included. Windows uses the system's own "Open with" dialog.
'use strict';

const childProcess = require('child_process');
const fs = require('fs/promises');
const fsSync = require('fs');
const os = require('os');
const path = require('path');

// ---------- XDG directories ----------

function dataDirs() {
  const home = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
  const system = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
  return [home, ...system];
}

function configDirs() {
  const home = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const system = (process.env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean);
  return [home, ...system];
}

const appDirs = () => dataDirs().map((d) => path.join(d, 'applications'));

// ---------- ini-style files ----------

/** Parses "[Group]" / "key=value" files into { group: { key: value } }. */
function parseIni(text) {
  const groups = {};
  let current = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const g = /^\[(.+)\]$/.exec(line);
    if (g) {
      current = groups[g[1]] ??= {};
    } else if (current) {
      const eq = line.indexOf('=');
      if (eq > 0) current[line.slice(0, eq).trim()] ??= line.slice(eq + 1).trim();
    }
  }
  return groups;
}

const splitList = (value) => (value || '').split(';').map((s) => s.trim()).filter(Boolean);

async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

// ---------- desktop entries ----------

function onPath(cmd) {
  if (cmd.includes('/')) return fsSync.existsSync(cmd);
  return (process.env.PATH || '').split(':').some((dir) => dir && fsSync.existsSync(path.join(dir, cmd)));
}

function localized(entry, key) {
  const lang = (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').split('.')[0];
  return entry[`${key}[${lang}]`] || entry[`${key}[${lang.split('_')[0]}]`] || entry[key];
}

async function listDesktopFiles(dir, prefix = '') {
  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of dirents) {
    if (d.isDirectory()) out.push(...(await listDesktopFiles(path.join(dir, d.name), `${prefix}${d.name}-`)));
    else if (d.name.endsWith('.desktop')) out.push({ id: prefix + d.name, file: path.join(dir, d.name) });
  }
  return out;
}

let appCache = null; // { at, apps: Map(id -> app) }
const CACHE_MS = 30000;

/** All launchable applications by desktop id; the first directory wins (user entries override system). */
async function loadApps() {
  if (appCache && Date.now() - appCache.at < CACHE_MS) return appCache.apps;
  const apps = new Map();
  for (const dir of appDirs()) {
    for (const { id, file } of await listDesktopFiles(dir)) {
      if (apps.has(id)) continue;
      const text = await readText(file);
      const entry = text && parseIni(text)['Desktop Entry'];
      if (!entry) {
        apps.set(id, null);
        continue;
      }
      const hidden = entry.Hidden === 'true' || entry.NoDisplay === 'true';
      const usable =
        entry.Type === 'Application' && entry.Exec && !hidden && entry.Terminal !== 'true' && (!entry.TryExec || onPath(entry.TryExec));
      // A null entry still "claims" the id, so a hidden user override hides the system one
      apps.set(id, usable ? { id, file, name: localized(entry, 'Name') || id, exec: entry.Exec, icon: entry.Icon } : null);
    }
  }
  appCache = { at: Date.now(), apps };
  return apps;
}

// ---------- MIME types ----------

function run(cmd, args) {
  return new Promise((resolve) => {
    childProcess.execFile(cmd, args, { timeout: 5000 }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });
}

let globsCache = null;

/** MIME type from the file name using shared-mime-info's glob list (for files not on this computer). */
async function mimeFromName(name) {
  if (!globsCache) {
    globsCache = [];
    for (const dir of dataDirs()) {
      const text = await readText(path.join(dir, 'mime/globs2'));
      if (!text) continue;
      for (const line of text.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const [weight, mime, glob] = line.split(':');
        if (glob) globsCache.push({ weight: Number(weight), mime, glob: glob.toLowerCase() });
      }
    }
    globsCache.sort((a, b) => b.weight - a.weight || b.glob.length - a.glob.length);
  }
  const lower = name.toLowerCase();
  const hit = globsCache.find(({ glob }) =>
    glob.startsWith('*') && !/[*?[]/.test(glob.slice(1)) ? lower.endsWith(glob.slice(1)) : lower === glob
  );
  return hit ? hit.mime : 'application/octet-stream';
}

async function mimeOf(file, { local = true } = {}) {
  if (local) {
    const type = (await run('xdg-mime', ['query', 'filetype', file])) || (await run('file', ['--brief', '--mime-type', file]));
    if (type) return type;
  }
  return mimeFromName(path.basename(file));
}

let parentsCache = null;

/** The MIME type, then the types it is a subclass of (e.g. text/markdown -> text/plain). */
async function withParents(mime) {
  if (!parentsCache) {
    parentsCache = new Map();
    for (const dir of dataDirs()) {
      const text = await readText(path.join(dir, 'mime/subclasses'));
      for (const line of (text || '').split('\n')) {
        const [child, parent] = line.trim().split(/\s+/);
        if (child && parent) {
          if (!parentsCache.has(child)) parentsCache.set(child, []);
          if (!parentsCache.get(child).includes(parent)) parentsCache.get(child).push(parent);
        }
      }
    }
  }
  const out = [];
  const visit = (m) => {
    if (!m || out.includes(m)) return;
    out.push(m);
    for (const p of parentsCache.get(m) || []) visit(p);
    if (m.startsWith('text/') && m !== 'text/plain') visit('text/plain');
  };
  visit(mime);
  return out.filter((m) => m !== 'application/octet-stream');
}

/** Desktop ids for one MIME type: user-added associations, then installed handlers, minus removed ones. */
async function handlersFor(mime) {
  const desktops = (process.env.XDG_CURRENT_DESKTOP || '').toLowerCase().split(':').filter(Boolean);
  const listFiles = [];
  for (const dir of [...configDirs(), ...appDirs()]) {
    for (const d of desktops) listFiles.push(path.join(dir, `${d}-mimeapps.list`));
    listFiles.push(path.join(dir, 'mimeapps.list'));
  }
  const added = [];
  const removed = new Set();
  const defaults = [];
  for (const file of listFiles) {
    const text = await readText(file);
    if (!text) continue;
    const ini = parseIni(text);
    added.push(...splitList(ini['Added Associations']?.[mime]));
    defaults.push(...splitList(ini['Default Applications']?.[mime]));
    for (const id of splitList(ini['Removed Associations']?.[mime])) removed.add(id);
  }
  const cached = [];
  for (const dir of appDirs()) {
    const text = await readText(path.join(dir, 'mimeinfo.cache'));
    if (text) cached.push(...splitList(parseIni(text)['MIME Cache']?.[mime]));
  }
  return { ids: [...added, ...cached].filter((id) => !removed.has(id)), defaults };
}

/** Applications that can open `file`, the default first. */
async function appsFor(file, { local = true } = {}) {
  const apps = await loadApps();
  const mime = await mimeOf(file, { local });
  const result = [];
  const seen = new Set();
  let defaultId = (await run('xdg-mime', ['query', 'default', mime])) || null;
  for (const m of await withParents(mime)) {
    const { ids, defaults } = await handlersFor(m);
    if (!defaultId && m === mime) defaultId = defaults.find((id) => apps.get(id)) || null;
    for (const id of ids) {
      const app = apps.get(id);
      if (app && !seen.has(id)) {
        seen.add(id);
        result.push({ id, name: app.name, isDefault: id === defaultId });
      }
    }
  }
  result.sort((a, b) => b.isDefault - a.isDefault); // keep the system's order otherwise
  if (defaultId && !seen.has(defaultId) && apps.get(defaultId)) {
    result.unshift({ id: defaultId, name: apps.get(defaultId).name, isDefault: true });
  }
  return { mime, apps: result };
}

async function allApps() {
  const apps = await loadApps();
  return [...apps.values()]
    .filter(Boolean)
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// ---------- launching ----------

/** Splits a desktop entry Exec value into arguments (Desktop Entry Specification quoting rules). */
function splitExec(exec) {
  // General string escapes first (\s \n \t \r \\), then the Exec quoting rules
  const value = exec.replace(/\\(.)/g, (m, c) => ({ s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' })[c] ?? m);
  const args = [];
  let cur = '';
  let inQuotes = false;
  let has = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (inQuotes) {
      if (c === '\\' && i + 1 < value.length && '"`$\\'.includes(value[i + 1])) cur += value[++i];
      else if (c === '"') inQuotes = false;
      else cur += c;
    } else if (c === '"') {
      inQuotes = has = true;
    } else if (c === ' ' || c === '\t') {
      if (has || cur) args.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) args.push(cur);
  return args;
}

/** The command line for opening `file` with `app`, with %f/%F/%u/%U and the other field codes expanded. */
function buildCommand(app, file) {
  const args = [];
  let used = false;
  for (const arg of splitExec(app.exec)) {
    if (/^%[fFuU]$/.test(arg)) {
      args.push(file);
      used = true;
    } else if (arg === '%i') {
      if (app.icon) args.push('--icon', app.icon);
    } else if (/^%[dDnNvmck]$/.test(arg)) {
      // deprecated or not needed
    } else {
      args.push(
        arg.replace(/%([%fFuUck])/g, (m, c) => {
          if (c === '%') return '%';
          if ('fFuU'.includes(c)) {
            used = true;
            return file;
          }
          return c === 'c' ? app.name : app.file;
        })
      );
    }
  }
  if (!used) args.push(file);
  return args;
}

function spawnDetached(cmd, args, options) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(cmd, args, { detached: true, stdio: 'ignore', ...options });
    child.once('error', (err) =>
      reject(err.code === 'ENOENT' ? new Error(`Program not found: ${cmd}`) : err)
    );
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function launchApp(appId, file, env) {
  const app = (await loadApps()).get(appId);
  if (!app) throw new Error('That application is no longer installed');
  const [cmd, ...args] = buildCommand(app, file);
  await spawnDetached(cmd, args, { cwd: path.dirname(file), env });
}

async function launchProgram(program, file, env) {
  if (process.platform === 'darwin' && program.endsWith('.app')) {
    return spawnDetached('open', ['-a', program, file], { env });
  }
  return spawnDetached(program, [file], { cwd: path.dirname(file), env });
}

/** Windows: the system's own "Open with" dialog. */
function nativeDialog(file) {
  return spawnDetached('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', file], {});
}

module.exports = { appsFor, allApps, launchApp, launchProgram, nativeDialog, splitExec, buildCommand };
