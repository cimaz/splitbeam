const { app, BrowserWindow, ipcMain, shell, Menu, clipboard, dialog, net, protocol } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const os = require('os');
const childProcess = require('child_process');
const remote = require('./sftp');
const sync = require('./sync');
const transfers = require('./transfer');
const archive = require('./archive');
const openWith = require('./openwith');
const drives = require('./drives');
const preview = require('./preview');

// The preview dialog loads pictures, sound and video through this scheme rather than from file:,
// so that the window keeps its strict content policy and only the previewed file is readable.
protocol.registerSchemesAsPrivileged([
  { scheme: preview.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (process.argv.includes('--version')) {
  console.log(`${app.getName()} ${app.getVersion()}`);
  process.exit(0);
}

let stopDrives = null; // stops watching for drives being plugged in and out

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 400,
    title: 'SplitBeam',
    backgroundColor: '#1e1f24',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

async function listDir(dir) {
  const dirents = await fs.readdir(dir, { withFileTypes: true });
  const entries = await Promise.all(
    dirents.map(async (d) => {
      const full = path.join(dir, d.name);
      let stat = null;
      try {
        stat = await fs.stat(full); // follows symlinks
      } catch {
        // broken symlink or permission denied
      }
      return {
        name: d.name,
        path: full,
        isDir: stat ? stat.isDirectory() : d.isDirectory(),
        isLink: d.isSymbolicLink(),
        size: stat ? stat.size : 0,
        mtime: stat ? stat.mtimeMs : 0,
        hidden: d.name.startsWith('.'),
      };
    })
  );
  return { path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), entries };
}

async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

// ---------- folder sync ----------

function registerSyncIpc() {
  ipcMain.handle('sync:plan', (_e, source, target, deleteExtra) => sync.plan(source, target, deleteExtra));
  ipcMain.handle('sync:run', (e, id) => sync.run(id, (progress) => e.sender.send('sync:progress', progress)));
  ipcMain.handle('sync:cancel', () => sync.cancel());
}

// ---------- local / remote dispatch ----------

const joinAny = (dir, name) => (remote.isRemote(dir) ? remote.join(dir, name) : path.join(dir, name));
const existsAny = (p) => (remote.isRemote(p) ? remote.exists(p) : exists(p));

function checkName(name) {
  if (!name || name.includes('/') || name.includes(path.sep) || name === '.' || name === '..') {
    throw new Error('Invalid name');
  }
}

// ---------- terminal ----------

/** Starts `cmd` detached; resolves true once it is running, false if it could not be started. */
function trySpawn(cmd, args, options) {
  return new Promise((resolve) => {
    const child = childProcess.spawn(cmd, args, { detached: true, stdio: 'ignore', ...options });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

/** Environment for the terminal without the AppImage's own variables, which would leak into the shell. */
function terminalEnv() {
  const env = { ...process.env };
  if (env.APPDIR) {
    for (const key of ['LD_LIBRARY_PATH', 'PATH', 'XDG_DATA_DIRS']) {
      if (env[key]) env[key] = env[key].split(':').filter((p) => !p.startsWith(env.APPDIR)).join(':');
    }
    for (const key of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete env[key];
  }
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function openTerminal(dir) {
  if (!(await fs.stat(dir)).isDirectory()) throw new Error('Not a folder');
  const options = { cwd: dir, env: terminalEnv() };
  let candidates;
  if (process.platform === 'win32') {
    candidates = [
      ['wt.exe', ['-d', dir]],
      ['cmd.exe', ['/c', 'start', 'cmd.exe']],
    ];
  } else if (process.platform === 'darwin') {
    candidates = [['open', ['-a', 'Terminal', dir]]];
  } else {
    // The user's choice first, then the system default, then common terminals (all start in `cwd`)
    candidates = [
      process.env.TERMINAL && [process.env.TERMINAL, []],
      ['x-terminal-emulator', []],
      ['gnome-terminal', [`--working-directory=${dir}`]],
      ['konsole', ['--workdir', dir]],
      ['xfce4-terminal', [`--working-directory=${dir}`]],
      ['mate-terminal', [`--working-directory=${dir}`]],
      ['tilix', [`--working-directory=${dir}`]],
      ['kitty', ['--directory', dir]],
      ['alacritty', ['--working-directory', dir]],
      ['xterm', []],
    ].filter(Boolean);
  }
  for (const [cmd, args] of candidates) {
    if (await trySpawn(cmd, args, options)) return cmd;
  }
  throw new Error('No terminal application was found. Set the TERMINAL environment variable to your terminal.');
}

// ---------- update check ----------

// "owner/repo" from the homepage in package.json, e.g. https://github.com/cimaz/splitbeam
const GITHUB_REPO = require('../package.json').homepage.replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');

/** Compares "1.2.3" style versions (an optional leading "v" and "-prerelease" suffix are handled). */
function compareVersions(a, b) {
  const parse = (v) => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: main.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1; // 1.0.0 is newer than 1.0.0-beta
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** The download that fits how this copy was installed: the AppImage, the .deb, or none (release page). */
function pickAsset(assets) {
  if (process.env.APPIMAGE) return assets.find((a) => a.name.endsWith('.AppImage'));
  if (!app.isPackaged) return null;
  if (process.platform === 'linux') return assets.find((a) => a.name.endsWith('.deb'));
  if (process.platform === 'win32') {
    // The portable build sets PORTABLE_EXECUTABLE_FILE; otherwise it was installed with the setup
    const kind = process.env.PORTABLE_EXECUTABLE_FILE ? '-portable-' : '-setup-';
    return assets.find((a) => a.name.endsWith('.exe') && a.name.includes(kind));
  }
  return null;
}

/** Asks GitHub for the latest published release. Resolves to null when offline or nothing is published. */
async function checkForUpdate() {
  try {
    const res = await net.fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `SplitBeam/${app.getVersion()}` },
    });
    if (!res.ok) return null; // 404 until the first release is published
    const release = await res.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    if (!latest) return null;
    const asset = pickAsset(release.assets || []);
    return {
      current: app.getVersion(),
      latest,
      newer: compareVersions(latest, app.getVersion()) > 0,
      pageUrl: release.html_url,
      downloadUrl: asset ? asset.browser_download_url : release.html_url,
      assetName: asset ? asset.name : null,
    };
  } catch {
    return null;
  }
}

function registerSftpIpc() {
  ipcMain.handle('sftp:connect', (_e, profile, secret) => remote.connect(profile, secret));
  ipcMain.handle('sftp:disconnect', (_e, key) => remote.disconnect(key));
  ipcMain.handle('sftp:trustHost', (_e, id, fingerprint) => remote.trustHost(id, fingerprint));
  ipcMain.handle('sftp:connected', () => remote.connectedKeys());
}

function registerPreviewIpc() {
  ipcMain.handle('preview:capabilities', () => preview.capabilities());
  ipcMain.handle('preview:info', (_e, p) => preview.info(p));
  ipcMain.handle('preview:text', (_e, p) => preview.text(p));
  ipcMain.handle('preview:dir', (_e, p) => preview.dirStats(p));
  ipcMain.handle('preview:media', (_e, p) => preview.media(p));
  ipcMain.handle('preview:native', (_e, p) => preview.native(p));
  ipcMain.handle('preview:release', () => preview.release());
}

function registerIpc() {
  registerSyncIpc();
  registerSftpIpc();
  registerPreviewIpc();
  ipcMain.handle('drives:list', () => drives.list());
  ipcMain.handle('drives:eject', (_e, mountPath) => drives.eject(mountPath));
  ipcMain.handle('fs:list', (_e, dir) => {
    if (remote.isRemote(dir)) return remote.list(dir);
    if (dir === '~' || dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(1));
    return listDir(path.resolve(dir));
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    repoUrl: `https://github.com/${GITHUB_REPO}`,
    license: require('../package.json').license,
  }));
  ipcMain.handle('update:check', () => checkForUpdate());
  ipcMain.handle('update:open', (_e, url) => {
    // Only ever open this project's GitHub pages
    const base = `https://github.com/${GITHUB_REPO}`;
    if (url !== base && !url.startsWith(base + '/')) throw new Error('Refusing to open an unexpected URL');
    return shell.openExternal(url);
  });
  ipcMain.handle('fs:home', () => os.homedir());
  ipcMain.handle('fs:defaultFavorites', async () => {
    const candidates = [
      { name: 'Home', path: os.homedir() },
      { name: 'Desktop', path: app.getPath('desktop') },
      { name: 'Documents', path: app.getPath('documents') },
      { name: 'Downloads', path: app.getPath('downloads') },
    ];
    if (process.platform === 'win32') {
      // Other drives (D:\, E:\, ...) so they are one click away
      const systemDrive = (process.env.SystemDrive || 'C:').toUpperCase();
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        if (`${letter}:` !== systemDrive) candidates.push({ name: `${letter}:`, path: `${letter}:\\` });
      }
    }
    const present = await Promise.all(candidates.map((c) => exists(c.path)));
    return candidates.filter((_c, i) => present[i]);
  });
  ipcMain.handle('fs:sep', () => path.sep);
  ipcMain.handle('fs:join', (_e, dir, name) => joinAny(dir, name));
  ipcMain.handle('fs:exists', (_e, p) => existsAny(p));
  ipcMain.handle('fs:isDir', async (_e, p) => {
    if (remote.isRemote(p)) return remote.isDir(p);
    try {
      return (await fs.stat(p)).isDirectory();
    } catch {
      return false;
    }
  });

  // Copy and move report progress over the whole set of files as they go, and can be cancelled
  ipcMain.handle('fs:transfer', (e, items, destDir, isMove) =>
    transfers.run(items, destDir, isMove, (progress) => e.sender.send('transfer:progress', progress))
  );
  ipcMain.handle('fs:transferCancel', () => transfers.cancel());

  ipcMain.handle('fs:rename', async (_e, src, newName) => {
    checkName(newName);
    if (remote.isRemote(src)) return remote.rename(src, newName);
    const dest = path.join(path.dirname(src), newName);
    if (await exists(dest)) throw new Error(`"${newName}" already exists`);
    await fs.rename(src, dest);
  });

  ipcMain.handle('fs:mkdir', async (_e, dir, name) => {
    checkName(name);
    if (remote.isRemote(dir)) return remote.mkdir(dir, name);
    await fs.mkdir(path.join(dir, name));
  });

  ipcMain.handle('fs:createFile', async (_e, dir, name) => {
    checkName(name);
    if (remote.isRemote(dir)) return remote.createFile(dir, name);
    try {
      await fs.writeFile(path.join(dir, name), '', { flag: 'wx' }); // wx: never overwrite
    } catch (err) {
      if (err.code === 'EEXIST') throw new Error(`"${name}" already exists`);
      throw err;
    }
  });

  // Local items go to the trash; remote ones are deleted permanently (servers have no trash)
  ipcMain.handle('fs:trash', (_e, p) => (remote.isRemote(p) ? remote.remove(p) : shell.trashItem(p)));

  ipcMain.handle('shell:open', async (_e, p) => {
    const local = remote.isRemote(p) ? await remote.downloadToTemp(p) : p;
    const err = await shell.openPath(local);
    if (err) throw new Error(err);
  });
  // Open with: remote files are downloaded to a temporary copy first, as for a double-click
  const localCopy = (file) => (remote.isRemote(file) ? remote.downloadToTemp(file) : file);
  ipcMain.handle('openwith:list', (_e, file) => {
    if (process.platform === 'win32') return { native: true };
    if (process.platform !== 'linux') return { apps: [] };
    return openWith.appsFor(file, { local: !remote.isRemote(file) });
  });
  ipcMain.handle('openwith:all', () => (process.platform === 'linux' ? openWith.allApps() : []));
  ipcMain.handle('openwith:launch', async (_e, file, appId) => openWith.launchApp(appId, await localCopy(file), terminalEnv()));
  ipcMain.handle('openwith:launchProgram', async (_e, file, program) =>
    openWith.launchProgram(program, await localCopy(file), terminalEnv())
  );
  ipcMain.handle('openwith:native', async (_e, file) => openWith.nativeDialog(await localCopy(file)));
  ipcMain.handle('openwith:pickProgram', async (e) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Choose a program',
      defaultPath: { win32: process.env.ProgramFiles, darwin: '/Applications' }[process.platform] || '/usr/bin',
      properties: ['openFile'],
    });
    return canceled ? null : filePaths[0];
  });
  ipcMain.handle('archive:extractHere', (_e, file) => {
    if (remote.isRemote(file)) throw new Error('Not available for network locations');
    return archive.extractHere(file);
  });
  ipcMain.handle('archive:compress', (_e, files) => {
    if ((files || []).some((f) => remote.isRemote(f))) throw new Error('Not available for network locations');
    return archive.compress(files);
  });
  ipcMain.handle('shell:terminal', (_e, dir) => {
    if (remote.isRemote(dir)) throw new Error('Not available for network locations');
    return openTerminal(dir);
  });
  ipcMain.handle('shell:reveal', (_e, p) => {
    if (remote.isRemote(p)) throw new Error('Not available for network locations');
    shell.showItemInFolder(p);
  });
  ipcMain.handle('dialog:openFile', async (e, defaultPath) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      defaultPath: defaultPath && defaultPath.startsWith('~') ? path.join(os.homedir(), defaultPath.slice(1)) : defaultPath,
      properties: ['openFile', 'showHiddenFiles'],
    });
    return canceled ? null : filePaths[0];
  });
  ipcMain.handle('clipboard:writeText', (_e, text) => clipboard.writeText(text));

  // Shows a native context menu built from [{ id, label, enabled, accelerator } | { label, submenu: [...] } |
  // { type: 'separator' }]
  // at the mouse (or at `pos` = { x, y }) and resolves with the chosen item's id, or null if dismissed.
  ipcMain.handle(
    'menu:popup',
    (e, items, pos) =>
      new Promise((resolve) => {
        const toTemplate = (list) =>
          list.map((item) =>
            item.type === 'separator'
              ? { type: 'separator' }
              : item.submenu
                ? { label: item.label, enabled: item.enabled !== false, submenu: toTemplate(item.submenu) }
                : {
                    label: item.label,
                    enabled: item.enabled !== false,
                    accelerator: item.accelerator,
                    registerAccelerator: false, // display only; the renderer handles the keys
                    click: () => resolve(item.id),
                  }
          );
        Menu.buildFromTemplate(toTemplate(items)).popup({
          window: BrowserWindow.fromWebContents(e.sender),
          ...(pos && { x: Math.round(pos.x), y: Math.round(pos.y) }),
          // The close callback can fire before click on some platforms, so let click win
          callback: () => setTimeout(() => resolve(null), 100),
        });
      })
  );
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  remote.init(app.getPath('userData'), (key, connected) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('sftp:status', { key, connected });
  });
  registerIpc();
  protocol.handle(preview.SCHEME, (request) => preview.serve(request));
  stopDrives = drives.watch((list) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('drives:changed', list);
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (stopDrives) stopDrives();
  remote.endAll();
  preview.release();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
