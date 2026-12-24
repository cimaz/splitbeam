'use strict';

// `api` is the global exposed by preload.js via contextBridge.
const STORAGE_KEY = 'splitbeam.state';
const ROW_HEIGHT = 24;

const ICON_FOLDER =
  '<svg class="icon icon-folder" viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 3A1.5 1.5 0 0 1 3 1.5h3.1l1.6 1.8H13A1.5 1.5 0 0 1 14.5 4.8v7.7A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
const ICON_UP =
  '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';

const ICON_SERVER =
  '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/><path d="M4.5 4.75h1M4.5 11.25h1" stroke-width="1.6" stroke-linecap="round"/></svg>';

const ICON_DRIVE =
  '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 8h4" stroke-width="1.6" stroke-linecap="round"/><circle cx="11.6" cy="8" r="1.1" fill="currentColor" stroke="none"/></svg>';
const ICON_DISC =
  '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="8" cy="8" r="6.2"/><circle cx="8" cy="8" r="1.7"/></svg>';

let sep = '/';
let homeDir = '/';
let showHidden = false;
let activePane = null;
let dragSource = null;
let favorites = [];
let connections = []; // saved SFTP servers (no secrets)
let drives = []; // external drives the system has mounted, as reported by the main process
let skippedUpdate = null; // version the user chose to skip
const onlineKeys = new Set(); // user@host:port of live SFTP sessions
const panes = {};

// ---------- helpers ----------

function cleanError(err) {
  const msg = String(err && err.message ? err.message : err);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// Same list as src/archive.js: files "Extract here" can unpack
const ARCHIVE_RE = /\.(zip|7z|rar|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst)$/i;

function isRemotePath(p) {
  return typeof p === 'string' && p.startsWith('sftp://');
}

/** True when `p` is `base` itself or something inside it. */
function isInside(p, base) {
  if (!p || !base) return false;
  const fold = (x) => (sep === '\\' ? x.toLowerCase() : x);
  const a = fold(p);
  const b = fold(base);
  if (a === b) return true;
  return a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function basename(p) {
  // SFTP locations always use "/"; Windows paths may use either "\" or "/"
  const seps = isRemotePath(p) ? ['/'] : sep === '\\' ? ['\\', '/'] : ['/'];
  const trimmed = p.length > 1 && seps.some((s) => p.endsWith(s)) ? p.slice(0, -1) : p;
  return trimmed.slice(Math.max(...seps.map((s) => trimmed.lastIndexOf(s))) + 1);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function describe(paths) {
  return paths.length === 1 ? `"${basename(paths[0])}"` : `${paths.length} items`;
}

function loadState() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        showHidden,
        favorites,
        connections,
        skippedUpdate,
        active: activePane && activePane.side,
        left: { path: panes.left.path, sort: panes.left.sort },
        right: { path: panes.right.path, sort: panes.right.sort },
      })
    );
  } catch {
    // storage unavailable; not critical
  }
}

// ---------- dialog ----------

const dialogEl = document.getElementById('dialog');
const dlgMessage = dialogEl.querySelector('.dlg-message');
const dlgInput = dialogEl.querySelector('.dlg-input');
const dlgButtons = dialogEl.querySelector('.dlg-buttons');

/**
 * Shows a modal dialog. Resolves to { value, text } where value is the clicked
 * button's value ('' when cancelled with Escape) and text is the input content.
 */
function showDialog({ message, input = null, password = false, selectEnd = null, buttons }) {
  return new Promise((resolve) => {
    dlgMessage.textContent = message;
    dlgInput.hidden = input === null;
    dlgInput.type = password ? 'password' : 'text';
    dlgInput.value = input ?? '';
    dlgButtons.replaceChildren();
    let primary = null;
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.textContent = b.label;
      btn.value = b.value;
      if (b.kind) btn.className = b.kind;
      if (b.kind === 'primary' || b.kind === 'danger') primary = btn;
      dlgButtons.append(btn);
    }
    dialogEl.returnValue = '';
    dialogEl.addEventListener(
      'close',
      () => {
        // Passwords are returned exactly as typed and not left behind in the field
        const text = password ? dlgInput.value : dlgInput.value.trim();
        dlgInput.value = '';
        resolve({ value: dialogEl.returnValue, text });
        if (activePane) activePane.list.focus();
      },
      { once: true }
    );
    dlgInput.onkeydown = (e) => {
      if (e.key === 'Enter' && primary) {
        e.preventDefault();
        dialogEl.close(primary.value);
      }
    };
    dialogEl.showModal();
    if (input !== null) {
      dlgInput.focus();
      dlgInput.setSelectionRange(0, selectEnd ?? dlgInput.value.length);
    } else if (primary) {
      primary.focus();
    }
  });
}

const alertError = (message) =>
  showDialog({ message, buttons: [{ label: 'OK', value: 'ok', kind: 'primary' }] });

// ---------- pane ----------

class Pane {
  constructor(side, el) {
    this.side = side;
    this.el = el;
    this.path = null;
    this.parent = null;
    this.entries = [];
    this.view = [];
    this.cursor = 0;
    this.selected = new Set();
    this.anchor = 0;
    this.sort = { key: 'name', desc: false };
    this.history = [];
    this.historyIndex = -1;
    this.typeahead = '';
    this.typeaheadTimer = null;

    el.append(document.getElementById('pane-template').content.cloneNode(true));
    this.list = el.querySelector('.list');
    this.pathInput = el.querySelector('.path');
    this.status = el.querySelector('.status');
    this.sortButtons = el.querySelectorAll('.colhead button');

    this.bindEvents();
  }

  get other() {
    return this.side === 'left' ? panes.right : panes.left;
  }

  bindEvents() {
    this.el.addEventListener('mousedown', (e) => {
      setActive(this);
      if (e.button === 3) this.back();
      if (e.button === 4) this.forward();
    });

    this.el.querySelector('.up').addEventListener('click', () => this.goUp());
    this.el.querySelector('.home').addEventListener('click', () => this.navigate(homeDir));

    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.navigate(this.pathInput.value.trim()).then(() => this.list.focus());
      } else if (e.key === 'Escape') {
        this.pathInput.value = this.path;
        this.list.focus();
      }
      e.stopPropagation();
    });
    this.pathInput.addEventListener('blur', () => {
      this.pathInput.value = this.path;
    });

    for (const btn of this.sortButtons) {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sort;
        this.sort = { key, desc: this.sort.key === key ? !this.sort.desc : false };
        const current = this.view[this.cursor];
        this.applyView();
        this.focusName(current && current.name);
        this.render();
        saveState();
      });
    }

    this.list.addEventListener('mousedown', (e) => {
      const row = e.target.closest('.row');
      if (!row || e.button !== 0) return;
      const i = Number(row.dataset.index);
      if (e.ctrlKey || e.metaKey) {
        this.toggleSelect(i);
        this.anchor = i;
      } else if (e.shiftKey) {
        this.selectRange(this.anchor, i);
      } else {
        this.anchor = i;
      }
      this.cursor = i;
      // Update rows in place: replacing them would break dblclick and dragstart,
      // which need the same element under both clicks.
      this.updateRows();
    });

    this.list.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.row');
      if (row) this.openEntry(this.view[Number(row.dataset.index)]);
    });

    this.list.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      setActive(this);
      const row = e.target.closest('.row');
      const entry = row && this.view[Number(row.dataset.index)];
      if (!entry || entry.isParent) return showFolderMenu(this);
      // Right-clicking outside the selection targets just that item, like other file managers
      if (!this.selected.has(entry.path)) this.selected.clear();
      this.cursor = Number(row.dataset.index);
      this.anchor = this.cursor;
      this.updateRows();
      showItemMenu(this, entry);
    });

    // Drag and drop between panes
    this.list.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.row');
      const entry = row && this.view[Number(row.dataset.index)];
      if (!entry || entry.isParent) return e.preventDefault();
      const paths = this.selected.has(entry.path) ? [...this.selected] : [entry.path];
      dragSource = { pane: this, paths };
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('text/plain', paths.join('\n'));
    });
    this.list.addEventListener('dragend', () => {
      dragSource = null;
    });
    this.el.addEventListener('dragover', (e) => {
      if (!dragSource || dragSource.pane === this) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? 'copy' : 'move';
      this.el.classList.add('drop-target');
    });
    this.el.addEventListener('dragleave', (e) => {
      if (!this.el.contains(e.relatedTarget)) this.el.classList.remove('drop-target');
    });
    this.el.addEventListener('drop', (e) => {
      this.el.classList.remove('drop-target');
      if (!dragSource || dragSource.pane === this) return;
      e.preventDefault();
      const { pane, paths } = dragSource;
      dragSource = null;
      transfer(e.ctrlKey || e.metaKey ? 'copy' : 'move', pane, paths, this.path);
    });
  }

  async load(dir, { focus = null, record = true } = {}) {
    let result;
    try {
      result = await api.list(dir);
    } catch (err) {
      const conn = /^Not connected/.test(cleanError(err)) && connectionForPath(dir);
      const url = conn && (await connectServer(conn, this));
      try {
        if (!url) throw err;
        result = await api.list(dir);
      } catch (err2) {
        this.setStatus(cleanError(err2), true);
        return false;
      }
    }
    const changedDir = result.path !== this.path;
    this.path = result.path;
    this.parent = result.parent;
    this.entries = result.entries;
    this.pathInput.value = this.path;

    if (changedDir) {
      this.selected.clear();
      this.cursor = 0;
      this.anchor = 0;
      this.list.scrollTop = 0;
      if (record) {
        this.history = this.history.slice(0, this.historyIndex + 1);
        this.history.push(this.path);
        this.historyIndex = this.history.length - 1;
      }
    } else {
      const existing = new Set(this.entries.map((e) => e.path));
      for (const p of this.selected) if (!existing.has(p)) this.selected.delete(p);
    }

    const current = !changedDir && this.view[this.cursor];
    this.applyView();
    this.focusName(focus ?? (current && current.name));
    this.render();
    if (this === activePane) renderSidebar();
    saveState();
    return true;
  }

  navigate(dir, opts) {
    return this.load(dir, opts);
  }

  refresh() {
    return this.path ? this.load(this.path) : Promise.resolve(false);
  }

  goUp() {
    if (this.parent) this.navigate(this.parent, { focus: basename(this.path) });
  }

  back() {
    if (this.historyIndex <= 0) return;
    this.historyIndex--;
    this.load(this.history[this.historyIndex], { record: false });
  }

  forward() {
    if (this.historyIndex >= this.history.length - 1) return;
    this.historyIndex++;
    this.load(this.history[this.historyIndex], { record: false });
  }

  applyView() {
    const { key, desc } = this.sort;
    const dir = desc ? -1 : 1;
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const visible = this.entries.filter((e) => showHidden || !e.hidden);
    visible.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (key !== 'name' && a[key] !== b[key]) return (a[key] - b[key]) * dir;
      return byName(a, b) * (key === 'name' ? dir : 1);
    });
    this.view = this.parent ? [{ name: '..', path: this.parent, isDir: true, isParent: true }, ...visible] : visible;
    for (const p of this.selected) {
      if (!visible.some((e) => e.path === p)) this.selected.delete(p);
    }
  }

  focusName(name) {
    const i = name ? this.view.findIndex((e) => e.name === name) : -1;
    this.cursor = i >= 0 ? i : Math.min(this.cursor, Math.max(0, this.view.length - 1));
  }

  render() {
    const frag = document.createDocumentFragment();
    this.view.forEach((entry, i) => {
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.index = i;
      if (entry.isDir) row.classList.add('dir');
      if (entry.hidden) row.classList.add('hidden');
      if (entry.isLink) row.classList.add('link');
      if (i === this.cursor) row.classList.add('cursor');
      if (this.selected.has(entry.path)) row.classList.add('selected');
      row.draggable = !entry.isParent;

      const name = document.createElement('span');
      name.className = 'name';
      name.innerHTML = entry.isParent ? ICON_UP : entry.isDir ? ICON_FOLDER : fileIcon(entry.name);
      const label = document.createElement('span');
      label.textContent = entry.name;
      name.append(label);
      if (entry.isLink) name.title = 'Symbolic link';

      const size = document.createElement('span');
      size.className = 'size';
      size.textContent = entry.isParent ? '' : entry.isDir ? '<DIR>' : formatSize(entry.size);

      const mtime = document.createElement('span');
      mtime.className = 'mtime';
      mtime.textContent = entry.isParent ? '' : formatDate(entry.mtime);

      row.append(name, size, mtime);
      frag.append(row);
    });
    this.list.replaceChildren(frag);

    for (const btn of this.sortButtons) {
      btn.classList.toggle('sorted', btn.dataset.sort === this.sort.key);
      btn.classList.toggle('desc', this.sort.desc);
    }

    this.scrollToCursor();
    this.updateStatus();
  }

  scrollToCursor() {
    const row = this.list.children[this.cursor];
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  setCursor(i) {
    if (!this.view.length) return;
    const next = Math.max(0, Math.min(this.view.length - 1, i));
    const rows = this.list.children;
    if (rows[this.cursor]) rows[this.cursor].classList.remove('cursor');
    this.cursor = next;
    if (rows[next]) rows[next].classList.add('cursor');
    this.scrollToCursor();
  }

  /** Refreshes cursor/selection highlighting without rebuilding the rows. */
  updateRows() {
    const rows = this.list.children;
    for (let i = 0; i < rows.length; i++) {
      rows[i].classList.toggle('cursor', i === this.cursor);
      rows[i].classList.toggle('selected', this.selected.has(this.view[i].path));
    }
    this.scrollToCursor();
    this.updateStatus();
  }

  pageSize() {
    return Math.max(1, Math.floor(this.list.clientHeight / ROW_HEIGHT) - 1);
  }

  toggleSelect(i) {
    const entry = this.view[i];
    if (!entry || entry.isParent) return;
    if (this.selected.has(entry.path)) this.selected.delete(entry.path);
    else this.selected.add(entry.path);
  }

  selectRange(from, to) {
    const [a, b] = from < to ? [from, to] : [to, from];
    for (let i = a; i <= b; i++) {
      const entry = this.view[i];
      if (entry && !entry.isParent) this.selected.add(entry.path);
    }
  }

  selectAll() {
    for (const e of this.view) if (!e.isParent) this.selected.add(e.path);
    this.render();
  }

  clearSelection() {
    this.selected.clear();
    this.render();
  }

  /** Selected items, or the item under the cursor if nothing is selected. */
  targets() {
    if (this.selected.size) return [...this.selected];
    const entry = this.view[this.cursor];
    return entry && !entry.isParent ? [entry.path] : [];
  }

  async openEntry(entry) {
    if (!entry) return;
    if (entry.isParent) return this.goUp();
    if (entry.isDir) return this.navigate(entry.path);
    try {
      if (isRemotePath(entry.path)) this.setStatus(`Downloading ${entry.name}\u2026`);
      await api.open(entry.path);
      if (isRemotePath(entry.path)) this.updateStatus();
    } catch (err) {
      this.setStatus(cleanError(err), true);
    }
  }

  typeAhead(char) {
    clearTimeout(this.typeaheadTimer);
    this.typeahead += char.toLowerCase();
    this.typeaheadTimer = setTimeout(() => (this.typeahead = ''), 900);
    const i = this.view.findIndex((e) => !e.isParent && e.name.toLowerCase().startsWith(this.typeahead));
    if (i >= 0) this.setCursor(i);
  }

  setStatus(text, isError = false) {
    this.status.textContent = text;
    this.status.classList.toggle('error', isError);
    this.status.title = text;
  }

  updateStatus() {
    let dirs = 0;
    let files = 0;
    let selSize = 0;
    for (const e of this.view) {
      if (e.isParent) continue;
      if (e.isDir) dirs++;
      else files++;
      if (this.selected.has(e.path) && !e.isDir) selSize += e.size;
    }
    let text = `${dirs} folder${dirs === 1 ? '' : 's'}, ${files} file${files === 1 ? '' : 's'}`;
    if (this.selected.size) text += `  ·  ${this.selected.size} selected (${formatSize(selSize)})`;
    const hiddenCount = this.entries.length - (dirs + files);
    if (hiddenCount > 0) text += `  ·  ${hiddenCount} hidden`;
    this.setStatus(text);
  }
}

// ---------- operations ----------

function setActive(pane) {
  if (activePane === pane) return;
  if (activePane) activePane.el.classList.remove('active');
  activePane = pane;
  pane.el.classList.add('active');
  if (document.activeElement !== pane.pathInput) pane.list.focus();
  renderSidebar();
  saveState();
}

// ---------- favorites ----------

const favoritesList = document.querySelector('.favorites');

function renderFavorites() {
  const frag = document.createDocumentFragment();
  favorites.forEach((fav, i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    li.title = fav.path;
    li.draggable = true;
    if (activePane && activePane.path === fav.path) li.classList.add('current');

    const name = document.createElement('span');
    name.className = 'fav-name';
    name.textContent = fav.name;

    const remove = document.createElement('button');
    remove.className = 'fav-remove';
    remove.title = 'Remove from favorites';
    remove.textContent = '×';

    li.insertAdjacentHTML('afterbegin', ICON_FOLDER);
    li.append(name, remove);
    frag.append(li);
  });
  favoritesList.replaceChildren(frag);
}

/** Adds `dir` (default: the pane's current folder) to favorites after asking for a name. */
async function addFavorite(pane, dir = pane && pane.path) {
  if (!dir) return;
  if (isRemotePath(dir)) {
    pane.setStatus('Network locations live in the Network list, not in favorites');
    return;
  }
  const existing = favorites.findIndex((f) => f.path === dir);
  if (existing >= 0) {
    // Point at the existing entry so it is obvious why nothing was added
    const li = favoritesList.querySelector(`li[data-index="${existing}"]`);
    if (li) {
      li.scrollIntoView({ block: 'nearest' });
      li.classList.remove('flash');
      void li.offsetWidth; // restart the animation
      li.classList.add('flash');
    }
    await showDialog({
      message: `"${favorites[existing].name}" is already in your favorites:\n${dir}\n\n` +
        'The + button adds the folder the active pane is showing. Open the folder you want to add first.',
      buttons: [{ label: 'OK', value: 'ok', kind: 'primary' }],
    });
    return;
  }
  const { value, text } = await showDialog({
    message: `Add to favorites:\n${dir}\n\nName`,
    input: basename(dir) || dir,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Add', value: 'go', kind: 'primary' },
    ],
  });
  if (!value) return;
  favorites.push({ name: text || basename(dir) || dir, path: dir });
  renderFavorites();
  saveState();
}

favoritesList.addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  const i = Number(li.dataset.index);
  if (e.target.closest('.fav-remove')) {
    favorites.splice(i, 1);
    renderFavorites();
    saveState();
  } else if (activePane) {
    activePane.navigate(favorites[i].path);
  }
  // Hand keyboard focus back to the active pane
  if (activePane) activePane.list.focus();
});

// Reordering favorites by drag and drop
let favDragIndex = null;

/** Where a drop at this event's position would insert, as an index into favorites. */
function favDropTarget(e) {
  const li = e.target.closest('.favorites li');
  if (!li) return { index: favorites.length, li: null, after: true };
  const rect = li.getBoundingClientRect();
  const after = e.clientY > rect.top + rect.height / 2;
  return { index: Number(li.dataset.index) + (after ? 1 : 0), li, after };
}

function clearFavDropMarkers() {
  for (const el of favoritesList.querySelectorAll('.drop-before, .drop-after')) {
    el.classList.remove('drop-before', 'drop-after');
  }
}

favoritesList.addEventListener('dragstart', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  favDragIndex = Number(li.dataset.index);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', favorites[favDragIndex].path);
  li.classList.add('dragging');
});

favoritesList.addEventListener('dragover', (e) => {
  if (favDragIndex === null) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const { li, after } = favDropTarget(e);
  clearFavDropMarkers();
  const marker = li || favoritesList.lastElementChild;
  if (marker) marker.classList.add(after ? 'drop-after' : 'drop-before');
});

favoritesList.addEventListener('dragleave', (e) => {
  if (!favoritesList.contains(e.relatedTarget)) clearFavDropMarkers();
});

favoritesList.addEventListener('drop', (e) => {
  if (favDragIndex === null) return;
  e.preventDefault();
  let { index } = favDropTarget(e);
  const [moved] = favorites.splice(favDragIndex, 1);
  if (index > favDragIndex) index--;
  favorites.splice(index, 0, moved);
  favDragIndex = null;
  renderFavorites();
  saveState();
});

favoritesList.addEventListener('dragend', () => {
  favDragIndex = null;
  clearFavDropMarkers();
  for (const el of favoritesList.querySelectorAll('.dragging')) el.classList.remove('dragging');
});

document.querySelector('.fav-add').addEventListener('click', () => addFavorite(activePane));

function renderSidebar() {
  renderFavorites();
  renderNetwork();
  renderDrives();
}

// ---------- network (SFTP) ----------

const networkList = document.querySelector('.network');
const connDialog = document.getElementById('conn-dialog');
const connForm = connDialog.querySelector('form');
const connecting = new Set(); // ids of servers being connected

function formatHost(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/** user@host:port, matching the key the main process uses for sessions and URLs. */
function connKey(conn) {
  return `${conn.username}@${formatHost(conn.host)}:${Number(conn.port) || 22}`;
}

function connectionForPath(url) {
  const m = /^sftp:\/\/([^/]+)/.exec(url);
  return m && connections.find((c) => connKey(c) === m[1]);
}

function isOnPane(conn, pane) {
  const base = `sftp://${connKey(conn)}`;
  return !!pane && !!pane.path && (pane.path === base || pane.path.startsWith(base + '/'));
}

function renderNetwork() {
  const frag = document.createDocumentFragment();
  if (!connections.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No servers yet. Click + to add an SFTP server.';
    frag.append(li);
  }
  connections.forEach((conn, i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    li.title = `${connKey(conn)}${conn.remotePath ? ' — ' + conn.remotePath : ''}`;
    li.classList.toggle('online', onlineKeys.has(connKey(conn)));
    li.classList.toggle('connecting', connecting.has(conn.id));
    li.classList.toggle('current', isOnPane(conn, activePane));

    const name = document.createElement('span');
    name.className = 'net-name';
    name.textContent = conn.name;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    const remove = document.createElement('button');
    remove.className = 'net-remove';
    remove.title = 'Remove server';
    remove.textContent = '×';

    li.insertAdjacentHTML('afterbegin', ICON_SERVER);
    li.append(name, dot, remove);
    frag.append(li);
  });
  networkList.replaceChildren(frag);
}

async function askSecret(conn, kind, retry) {
  const { value, text } = await showDialog({
    message: `${retry ? `That ${kind} didn't work. ` : ''}Enter the ${kind} for ${conn.username}@${conn.host}` +
      (kind === 'password' ? '\n\nIt is kept in memory until SplitBeam quits, never saved to disk.' : ''),
    input: '',
    password: true,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Connect', value: 'go', kind: 'primary' },
    ],
  });
  return value ? text : null;
}

async function confirmHostKey(conn, info) {
  const { value } = await showDialog({
    message: info.previous
      ? `WARNING: the identity of ${info.host} has changed!\n\n` +
        'This can mean someone is intercepting the connection, or that the server was reinstalled. ' +
        'Only continue if you know why it changed.\n\n' +
        `Previously: ${info.previous}\nNow:        ${info.fingerprint}`
      : `First connection to ${info.host}.\n\nServer fingerprint:\n${info.fingerprint}\n\n` +
        "If you can, compare it with the server's own fingerprint (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub) before trusting it.",
    buttons: [
      { label: 'Cancel', value: '' },
      info.previous
        ? { label: 'Trust the new key', value: 'go', kind: 'danger' }
        : { label: 'Trust and connect', value: 'go', kind: 'primary' },
    ],
  });
  return Boolean(value);
}

/**
 * Opens (or reuses) the SFTP session for a saved server, asking for passwords, passphrases and
 * host key confirmation as needed. Resolves with the location to open, or null if it failed.
 */
async function connectServer(conn, pane) {
  const profile = {
    host: conn.host,
    port: conn.port,
    username: conn.username,
    auth: conn.auth,
    keyPath: conn.keyPath,
    remotePath: conn.remotePath,
  };
  connecting.add(conn.id);
  renderNetwork();
  if (pane) pane.setStatus(`Connecting to ${conn.name}…`);
  let secret = null;
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const { url } = await api.sftpConnect(profile, secret);
        onlineKeys.add(connKey(conn));
        return url;
      } catch (err) {
        const msg = cleanError(err);
        if (msg.startsWith('SFTP_HOST_KEY ')) {
          const info = JSON.parse(msg.slice('SFTP_HOST_KEY '.length));
          if (!(await confirmHostKey(conn, info))) return null;
          await api.sftpTrustHost(info.host, info.fingerprint);
        } else if (msg === 'SFTP_NEED_SECRET' || (msg === 'SFTP_AUTH' && conn.auth === 'password')) {
          secret = await askSecret(conn, 'password', msg === 'SFTP_AUTH');
          if (secret === null) return null;
        } else if (msg === 'SFTP_PASSPHRASE') {
          secret = await askSecret(conn, 'key passphrase', secret !== null);
          if (secret === null) return null;
        } else if (msg === 'SFTP_AUTH') {
          const offered = conn.auth === 'agent' ? 'the keys in your SSH agent' : 'the SSH key';
          await alertError(`Couldn't sign in to ${conn.name}: the server did not accept ${offered}.`);
          return null;
        } else {
          await alertError(`Couldn't connect to ${conn.name}:\n\n${msg}`);
          return null;
        }
      }
    }
    return null;
  } finally {
    connecting.delete(conn.id);
    renderNetwork();
    if (pane) pane.updateStatus();
  }
}

async function openServer(conn, pane) {
  const url = await connectServer(conn, pane);
  if (url) await pane.navigate(url);
  if (activePane) activePane.list.focus();
}

async function disconnectServer(conn) {
  await api.sftpDisconnect(connKey(conn));
  onlineKeys.delete(connKey(conn));
  for (const pane of Object.values(panes)) {
    if (isOnPane(conn, pane)) await pane.navigate(homeDir);
  }
  renderNetwork();
}

async function removeServer(conn) {
  const { value } = await showDialog({
    message: `Remove "${conn.name}" from the Network list?`,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Remove', value: 'go', kind: 'danger' },
    ],
  });
  if (!value) return;
  if (onlineKeys.has(connKey(conn))) await disconnectServer(conn);
  connections = connections.filter((c) => c !== conn);
  renderNetwork();
  saveState();
}

/** Shows the add/edit form; resolves when it closes. */
function editServer(conn = null) {
  const f = connForm.elements;
  connDialog.querySelector('.conn-title').textContent = conn ? `Edit ${conn.name}` : 'Add SFTP server';
  f.name.value = conn ? conn.name : '';
  f.host.value = conn ? conn.host : '';
  f.port.value = conn ? conn.port : 22;
  f.username.value = conn ? conn.username : '';
  f.auth.value = conn ? conn.auth : 'password';
  f.keyPath.value = conn ? conn.keyPath || '' : '';
  f.remotePath.value = conn ? conn.remotePath || '' : '';
  updateKeyRow();
  connDialog.returnValue = '';

  return new Promise((resolve) => {
    connDialog.addEventListener(
      'close',
      async () => {
        if (connDialog.returnValue === 'save') {
          const next = {
            id: conn ? conn.id : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
            name: f.name.value.trim() || f.host.value.trim(),
            host: f.host.value.trim(),
            port: Number(f.port.value) || 22,
            username: f.username.value.trim(),
            auth: f.auth.value,
            keyPath: f.auth.value === 'key' ? f.keyPath.value.trim() : '',
            remotePath: f.remotePath.value.trim(),
          };
          if (conn) {
            // Sign-in details changed: drop the old session so the next open uses them
            const changed = ['host', 'port', 'username', 'auth', 'keyPath'].some((k) => conn[k] !== next[k]);
            if (changed && onlineKeys.has(connKey(conn))) await disconnectServer(conn);
            Object.assign(conn, next);
          } else {
            connections.push(next);
          }
          renderNetwork();
          saveState();
        }
        if (activePane) activePane.list.focus();
        resolve();
      },
      { once: true }
    );
    connDialog.showModal();
    f[conn ? 'name' : 'host'].focus();
  });
}

function updateKeyRow() {
  connDialog.querySelector('.key-row').hidden = connForm.elements.auth.value !== 'key';
  connForm.elements.keyPath.required = connForm.elements.auth.value === 'key';
}

connForm.elements.auth.addEventListener('change', updateKeyRow);
connDialog.querySelector('.key-browse').addEventListener('click', async () => {
  const picked = await api.pickFile(connForm.elements.keyPath.value.trim() || '~/.ssh');
  if (picked) connForm.elements.keyPath.value = picked;
});

document.querySelector('.net-add').addEventListener('click', () => editServer());

networkList.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-index]');
  if (!li) return;
  const conn = connections[Number(li.dataset.index)];
  if (e.target.closest('.net-remove')) removeServer(conn);
  else if (activePane) openServer(conn, activePane);
});

networkList.addEventListener('contextmenu', async (e) => {
  e.preventDefault();
  const li = e.target.closest('li[data-index]');
  if (!li) return editServer();
  const conn = connections[Number(li.dataset.index)];
  const choice = await api.popupMenu([
    { id: 'open', label: 'Open' },
    { id: 'openOther', label: 'Open in other pane' },
    SEPARATOR,
    { id: 'edit', label: 'Edit…' },
    { id: 'disconnect', label: 'Disconnect', enabled: onlineKeys.has(connKey(conn)) },
    SEPARATOR,
    { id: 'remove', label: 'Remove' },
  ]);
  if (choice === 'open') openServer(conn, activePane);
  else if (choice === 'openOther') openServer(conn, activePane.other);
  else if (choice === 'edit') editServer(conn);
  else if (choice === 'disconnect') disconnectServer(conn);
  else if (choice === 'remove') removeServer(conn);
});

// ---------- drives ----------

const drivesList = document.querySelector('.drives');

const DRIVE_KIND = {
  drive: 'Drive',
  removable: 'Removable drive',
  optical: 'Optical disc',
  network: 'Network drive',
};

function driveTooltip(d) {
  const parts = [DRIVE_KIND[d.kind] || DRIVE_KIND.drive];
  if (d.fs) parts.push(d.fs);
  if (d.total) parts.push(`${formatSize(d.free)} free of ${formatSize(d.total)}`);
  if (d.readOnly) parts.push('read-only');
  return `${d.path}\n${parts.join('  \u00B7  ')}`;
}

function renderDrives() {
  const frag = document.createDocumentFragment();
  if (!drives.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No external drives. Plug one in and it appears here.';
    frag.append(li);
  }
  drives.forEach((d, i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    li.title = driveTooltip(d);
    li.classList.toggle('current', !!activePane && isInside(activePane.path, d.path));

    const name = document.createElement('span');
    name.className = 'drv-name';
    name.textContent = d.name;

    const free = document.createElement('span');
    free.className = 'drv-free';
    if (d.total) free.textContent = formatSize(d.free);

    li.insertAdjacentHTML('afterbegin', d.kind === 'optical' ? ICON_DISC : ICON_DRIVE);
    li.append(name, free);
    frag.append(li);
  });
  drivesList.replaceChildren(frag);
}

async function openDrive(d, pane) {
  if (!pane) return;
  if (!(await api.exists(d.path))) {
    pane.setStatus(`${d.name} is no longer connected`, true);
    refreshDrives();
    return;
  }
  await pane.navigate(d.path);
  if (activePane) activePane.list.focus();
}

async function refreshDrives() {
  drives = await api.drives();
  renderDrives();
}

/**
 * Unmounts a drive so it can be pulled out safely. Panes inside it leave first, and whatever the
 * system says if it will not let go — a file still open on the drive, usually — is shown as is.
 */
async function ejectDrive(d) {
  const pane = activePane;
  const inside = Object.values(panes).filter((p) => isInside(p.path, d.path));
  const wasAt = inside.map((p) => p.path);
  for (const p of inside) await p.navigate(homeDir);
  if (pane) pane.setStatus(`Ejecting ${d.name}\u2026`);
  try {
    await api.driveEject(d.path);
    if (pane) pane.setStatus(d.kind === 'optical' ? `${d.name} ejected` : `${d.name} can be unplugged safely`);
  } catch (err) {
    // The drive is still there, so put the panes back where the eject took them from
    await Promise.all(inside.map((p, i) => p.navigate(wasAt[i])));
    await alertError(`Couldn't eject ${d.name}:\n\n${cleanError(err)}`);
  }
  await refreshDrives();
}

/** Panes showing a drive that has just been pulled out go back home, so they are not left stranded. */
async function leaveUnpluggedDrives(gone) {
  for (const d of gone) {
    for (const pane of Object.values(panes)) {
      if (isInside(pane.path, d.path)) await pane.navigate(homeDir);
    }
  }
}

drivesList.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-index]');
  if (!li) return;
  openDrive(drives[Number(li.dataset.index)], activePane);
});

drivesList.addEventListener('contextmenu', async (e) => {
  e.preventDefault();
  const li = e.target.closest('li[data-index]');
  if (!li) return;
  const d = drives[Number(li.dataset.index)];
  const choice = await api.popupMenu([
    { id: 'open', label: 'Open' },
    { id: 'openOther', label: 'Open in other pane' },
    SEPARATOR,
    { id: 'favorite', label: 'Add to favorites' },
    { id: 'copyPath', label: 'Copy path' },
    // A mapped network drive is disconnected from the desktop, not ejected here
    ...(d.kind === 'network' ? [] : [SEPARATOR, { id: 'eject', label: d.kind === 'optical' ? 'Eject disc' : 'Eject' }]),
  ]);
  if (choice === 'open') openDrive(d, activePane);
  else if (choice === 'openOther') openDrive(d, activePane && activePane.other);
  else if (choice === 'favorite') addFavorite(activePane, d.path);
  else if (choice === 'copyPath') api.copyText(d.path);
  else if (choice === 'eject') ejectDrive(d);
});

document.querySelector('.drv-refresh').addEventListener('click', () => refreshDrives());

// ---------- open with ----------

/** "Open with" submenu: matching applications (default first), then Other application. */
function openWithMenu(info) {
  if (info.native) return { id: 'ow-native', label: 'Open with\u2026' };
  const apps = info.apps.map((app, i) => ({ id: `ow:${i}`, label: app.isDefault ? `${app.name} (default)` : app.name }));
  return {
    label: 'Open with',
    submenu: [...apps, ...(apps.length ? [SEPARATOR] : []), { id: 'ow-other', label: 'Other application\u2026' }],
  };
}

async function launchWith(pane, entry, appId, appName) {
  if (isRemotePath(entry.path)) pane.setStatus(`Downloading ${entry.name}\u2026`);
  try {
    await api.openWithLaunch(entry.path, appId);
    pane.updateStatus();
  } catch (err) {
    pane.updateStatus();
    alertError(`Couldn't open "${entry.name}" with ${appName}:\n\n${cleanError(err)}`);
  }
}

async function openWithNative(pane, entry) {
  try {
    await api.openWithNative(entry.path);
  } catch (err) {
    alertError(cleanError(err));
  }
}

const owDialog = document.getElementById('openwith-dialog');
const owFilter = owDialog.querySelector('.ow-filter');
const owList = owDialog.querySelector('.ow-list');

/** "Other application": every installed application, searchable, plus browsing for any program. */
async function pickApplication(pane, entry, recommended) {
  const all = await api.openWithAll().catch(() => []);
  const recommendedIds = new Set(recommended.map((a) => a.id));
  const others = all.filter((a) => !recommendedIds.has(a.id));
  let chosen = null;

  owDialog.querySelector('.ow-title').textContent = `Open "${entry.name}" with`;
  owFilter.value = '';

  const visibleApps = () => [...owList.querySelectorAll('li.app')];
  const choose = (li) => {
    for (const el of visibleApps()) el.classList.toggle('chosen', el === li);
    chosen = li ? { id: li.dataset.id, name: li.textContent } : null;
    if (li) li.scrollIntoView({ block: 'nearest' });
    owDialog.querySelector('.ow-open').disabled = !chosen;
  };
  const render = () => {
    const q = owFilter.value.trim().toLowerCase();
    const match = (a) => !q || a.name.toLowerCase().includes(q);
    const frag = document.createDocumentFragment();
    const section = (title, apps) => {
      const shown = apps.filter(match);
      if (!shown.length) return;
      const h = document.createElement('li');
      h.className = 'heading';
      h.textContent = title;
      frag.append(h);
      for (const a of shown) {
        const li = document.createElement('li');
        li.className = 'app';
        li.dataset.id = a.id;
        li.textContent = a.name;
        frag.append(li);
      }
    };
    section('Recommended', recommended);
    section(recommended.length ? 'Other applications' : 'Applications', others);
    if (!frag.childNodes.length) {
      const li = document.createElement('li');
      li.className = 'none';
      li.textContent = q ? 'No application matches.' : 'No applications found. Use "Browse for a program".';
      frag.append(li);
    }
    owList.replaceChildren(frag);
    choose(owList.querySelector('li.app'));
  };

  return new Promise((resolve) => {
    const finish = async (action) => {
      owDialog.close();
      if (action === 'open' && chosen) await launchWith(pane, entry, chosen.id, chosen.name);
      if (action === 'browse') {
        const program = await api.pickProgram();
        if (program) {
          try {
            await api.openWithProgram(entry.path, program);
          } catch (err) {
            alertError(`Couldn't open "${entry.name}" with ${program}:\n\n${cleanError(err)}`);
          }
        }
      }
      if (activePane) activePane.list.focus();
      resolve();
    };
    owDialog.querySelector('.ow-open').onclick = () => finish('open');
    owDialog.querySelector('.ow-cancel').onclick = () => finish(null);
    owDialog.querySelector('.ow-browse').onclick = () => finish('browse');
    owDialog.oncancel = (e) => {
      e.preventDefault();
      finish(null);
    };
    owList.onclick = (e) => {
      const li = e.target.closest('li.app');
      if (li) choose(li);
    };
    owList.ondblclick = (e) => {
      const li = e.target.closest('li.app');
      if (li) {
        choose(li);
        finish('open');
      }
    };
    owFilter.oninput = render;
    owFilter.onkeydown = (e) => {
      const apps = visibleApps();
      const i = apps.findIndex((li) => li.classList.contains('chosen'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = apps[Math.max(0, Math.min(apps.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) choose(next);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (chosen) finish('open');
      }
    };
    render();
    owDialog.showModal();
    owFilter.focus();
  });
}

// ---------- preview ----------

const pvDialog = document.getElementById('preview-dialog');
const pvIcon = pvDialog.querySelector('.pv-icon');
const pvName = pvDialog.querySelector('.pv-name');
const pvBody = pvDialog.querySelector('.pv-body');
const pvMeta = pvDialog.querySelector('.pv-meta');

let previewKinds = {}; // extension -> 'image' | 'audio' | 'video', as the main process lists them
let previewNative = false; // macOS hands the space bar to Quick Look rather than to the dialog
let previewEntry = null; // the item the dialog is showing
let previewToken = 0; // a reply about an item the cursor has already left is dropped
let previewMetaParts = [];

function previewExt(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function setPreviewMeta(parts) {
  previewMetaParts = parts.filter(Boolean);
  pvMeta.textContent = previewMetaParts.join('  \u00B7  ');
}

function addPreviewMeta(part) {
  setPreviewMeta([...previewMetaParts, part]);
}

/** Empties the body, stopping anything that was playing instead of leaving it detached and audible. */
function clearPreviewBody() {
  for (const media of pvBody.querySelectorAll('audio, video')) {
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
  pvBody.replaceChildren();
}

/** A centred message in the body, with the item's icon above it and, optionally, what F3 does. */
function previewNote(message, { icon = null, hint = false } = {}) {
  const note = document.createElement('div');
  note.className = 'pv-note';
  if (icon) {
    const big = document.createElement('span');
    big.className = 'pv-big';
    big.innerHTML = icon;
    note.append(big);
  }
  const text = document.createElement('p');
  text.textContent = message;
  note.append(text);
  if (hint) {
    const openHint = document.createElement('p');
    openHint.className = 'pv-open-hint';
    openHint.textContent = 'F3 opens it in the application you use for it.';
    note.append(openHint);
  }
  clearPreviewBody();
  pvBody.append(note);
}

/** How many items a folder holds, without going inside them. */
async function previewFolder(entry, stale) {
  try {
    const { dirs, files, hidden } = await api.previewDir(entry.path);
    if (stale()) return;
    previewNote(`${dirs} folder${dirs === 1 ? '' : 's'}, ${files} file${files === 1 ? '' : 's'}`, {
      icon: ICON_FOLDER,
    });
    if (hidden) addPreviewMeta(`${hidden} hidden`);
  } catch (err) {
    if (!stale()) previewNote(cleanError(err), { icon: ICON_FOLDER });
  }
}

/** A picture, a sound or a video, streamed from the main process rather than read in here. */
async function previewMedia(pane, entry, kind, stale) {
  const isRemote = isRemotePath(entry.path);
  let url;
  try {
    if (isRemote) pane.setStatus(`Downloading ${entry.name}\u2026`);
    ({ url } = await api.previewMedia(entry.path));
    if (isRemote) pane.updateStatus();
  } catch (err) {
    if (isRemote) pane.updateStatus();
    if (!stale()) previewNote(cleanError(err), { icon: fileIcon(entry.name) });
    return;
  }
  if (stale()) return;

  if (kind === 'image') {
    const img = document.createElement('img');
    img.className = 'pv-image';
    img.alt = entry.name;
    img.addEventListener('load', () => {
      if (!stale()) addPreviewMeta(`${img.naturalWidth} \u00D7 ${img.naturalHeight}`);
    });
    img.addEventListener('error', () => {
      if (!stale()) previewNote('This picture could not be shown.', { icon: fileIcon(entry.name), hint: true });
    });
    img.src = url;
    clearPreviewBody();
    pvBody.append(img);
    return;
  }

  const player = document.createElement(kind); // audio or video, played only when asked
  player.className = `pv-${kind}`;
  player.controls = true;
  player.preload = 'metadata';
  player.addEventListener('error', () => {
    if (!stale()) previewNote('This file could not be played here.', { icon: fileIcon(entry.name), hint: true });
  });
  player.src = url;
  clearPreviewBody();
  pvBody.append(player);
}

/** The start of anything that reads as text; whatever does not gets its details and a pointer to F3. */
async function previewText(pane, entry, info, stale) {
  if (!info.size) {
    previewNote('This file is empty.', { icon: fileIcon(entry.name) });
    return;
  }
  const isRemote = isRemotePath(entry.path);
  let result;
  try {
    if (isRemote) pane.setStatus(`Downloading ${entry.name}\u2026`);
    result = await api.previewText(entry.path);
    if (isRemote) pane.updateStatus();
  } catch (err) {
    if (isRemote) pane.updateStatus();
    if (!stale()) previewNote(cleanError(err), { icon: fileIcon(entry.name) });
    return;
  }
  if (stale()) return;

  if (result.binary) {
    previewNote('No preview for this kind of file.', { icon: fileIcon(entry.name), hint: true });
    return;
  }
  const pre = document.createElement('pre');
  pre.className = 'pv-text';
  pre.textContent = result.text;
  clearPreviewBody();
  pvBody.append(pre);
  if (result.truncated) addPreviewMeta(`first ${formatSize(result.shown)} shown`);
}

/** Fills the dialog for one item. Everything it asks for is dropped if the cursor moves on first. */
async function showPreview(pane, entry) {
  const token = ++previewToken;
  const stale = () => token !== previewToken || !pvDialog.open;
  previewEntry = entry;
  pvName.textContent = entry.name;
  pvName.title = entry.path;
  pvIcon.innerHTML = entry.isDir ? ICON_FOLDER : fileIcon(entry.name);
  clearPreviewBody();
  setPreviewMeta([]);

  let info;
  try {
    info = await api.previewInfo(entry.path);
  } catch (err) {
    if (!stale()) previewNote(cleanError(err), { icon: entry.isDir ? ICON_FOLDER : fileIcon(entry.name) });
    return;
  }
  if (stale()) return;

  setPreviewMeta([
    info.isDir ? null : formatSize(info.size),
    formatDate(info.mtime),
    info.mode,
    info.isLink ? (info.linkTarget ? `\u2192 ${info.linkTarget}` : 'symbolic link') : null,
  ]);

  if (info.broken) {
    previewNote('This link points to something that is no longer there.', { icon: fileIcon(entry.name) });
    return;
  }
  if (info.isDir) return previewFolder(entry, stale);
  const kind = previewKinds[previewExt(entry.name)];
  if (kind) return previewMedia(pane, entry, kind, stale);
  return previewText(pane, entry, info, stale);
}

/**
 * Space. On macOS this is the system's Quick Look, the same panel Finder opens, so
 * the previews and the formats are the ones the Mac already has; everywhere else,
 * and if Quick Look will not start, it is the dialog above.
 */
async function openPreview(pane) {
  const entry = pane.view[pane.cursor];
  if (!entry || entry.isParent) return;
  if (previewNative) {
    const isRemote = isRemotePath(entry.path);
    try {
      if (isRemote) pane.setStatus(`Downloading ${entry.name}\u2026`);
      await api.previewNative(entry.path);
      if (isRemote) pane.updateStatus();
      return;
    } catch (err) {
      // Quick Look is missing or would not start: say so and fall back to the dialog
      if (isRemote) pane.updateStatus();
      pane.setStatus(cleanError(err), true);
    }
  }
  return showPreviewDialog(pane, entry);
}

function showPreviewDialog(pane, entry) {
  if (!pvDialog.open) {
    pvDialog.showModal();
    pvBody.focus(); // so the arrow keys reach the keyboard handler and Page keys scroll the body
  }
  return showPreview(pane, entry);
}

function closePreview() {
  if (pvDialog.open) pvDialog.close();
}

pvDialog.addEventListener('close', () => {
  previewToken++;
  previewEntry = null;
  clearPreviewBody();
  api.previewRelease().catch(() => {});
  if (activePane) activePane.list.focus();
});

pvDialog.querySelector('.pv-close').addEventListener('click', () => closePreview());

// A click on the backdrop lands on the dialog itself, since its content covers the rest
pvDialog.addEventListener('mousedown', (e) => {
  if (e.target === pvDialog) closePreview();
});

/** Keys while the preview is open; true when this handled the key. */
function previewKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const pane = activePane;
  switch (e.key) {
    case ' ':
    case 'Escape':
      closePreview();
      return true;
    case 'ArrowDown':
    case 'ArrowUp': {
      if (!pane) return true;
      const next = pane.cursor + (e.key === 'ArrowDown' ? 1 : -1);
      const entry = pane.view[next];
      if (!entry || entry.isParent) return true;
      pane.setCursor(next);
      showPreview(pane, entry);
      return true;
    }
    case 'Enter':
    case 'F3':
    case 'F4': {
      const entry = previewEntry;
      closePreview();
      if (pane && entry) pane.openEntry(entry);
      return true;
    }
    default:
      return false; // PageUp/PageDown, Home/End and the wheel scroll the preview itself
  }
}

// ---------- context menus ----------

const SEPARATOR = { type: 'separator' };

async function copyText(pane, text, what) {
  try {
    await api.copyText(text);
    pane.setStatus(`Copied ${what} to clipboard`);
  } catch (err) {
    pane.setStatus(cleanError(err), true);
  }
}

/** Menu position below the cursor row, for menus opened from the keyboard. */
function cursorMenuPosition(pane) {
  const row = pane.list.children[pane.cursor];
  const r = (row || pane.list).getBoundingClientRect();
  return { x: r.left + 24, y: row ? r.bottom : r.top };
}

async function showItemMenu(pane, entry, pos) {
  const targets = pane.targets();
  const multi = targets.length > 1;
  const count = multi ? ` ${targets.length} items` : '';
  const remote = isRemotePath(entry.path);
  const archives = targets.filter((p) => ARCHIVE_RE.test(basename(p)));
  const isArchive = !entry.isDir && ARCHIVE_RE.test(entry.name);
  const openWith = entry.isDir ? null : await api.openWithList(entry.path).catch(() => ({ apps: [] }));
  const choice = await api.popupMenu(
    [
      { id: 'open', label: entry.isDir ? 'Open' : 'Open with default app', accelerator: 'Enter' },
      { id: 'preview', label: 'Preview', accelerator: 'Space' },
      openWith && openWithMenu(openWith),
      isArchive && {
        id: 'extract',
        label: archives.length > 1 ? `Extract ${archives.length} archives here` : 'Extract here',
        enabled: !remote,
      },
      { id: 'compress', label: multi ? `Compress ${targets.length} items to zip` : 'Compress to zip', enabled: !remote },
      entry.isDir && { id: 'openOther', label: 'Open in other pane' },
      { id: 'reveal', label: 'Show in system file manager', enabled: !remote },
      SEPARATOR,
      { id: 'copy', label: `Copy${count} to other pane`, accelerator: 'F5' },
      { id: 'move', label: `Move${count} to other pane`, accelerator: 'F6' },
      { id: 'rename', label: 'Rename', accelerator: 'F2', enabled: !multi },
      { id: 'trash', label: remote ? `Delete${count}` : `Move${count} to trash`, accelerator: 'F8' },
      SEPARATOR,
      { id: 'copyPath', label: multi ? 'Copy paths' : 'Copy path' },
      { id: 'copyName', label: multi ? 'Copy names' : 'Copy name' },
      entry.isDir && {
        id: 'favorite',
        label: 'Add to favorites',
        enabled: !remote && !favorites.some((f) => f.path === entry.path),
      },
      SEPARATOR,
      { id: 'mkdir', label: 'New folder', accelerator: 'F7' },
      { id: 'mkfile', label: 'New file', accelerator: 'Shift+F4' },
    ].filter(Boolean),
    pos
  );

  if (typeof choice === 'string' && choice.startsWith('ow:')) {
    const app = openWith.apps[Number(choice.slice(3))];
    return launchWith(pane, entry, app.id, app.name);
  }
  switch (choice) {
    case 'open':
      return pane.openEntry(entry);
    case 'ow-other':
      return pickApplication(pane, entry, openWith.apps);
    case 'ow-native':
      return openWithNative(pane, entry);
    case 'extract':
      return extractHere(pane, archives.length ? archives : [entry.path]);
    case 'compress':
      return compress(pane, targets);
    case 'openOther':
      return pane.other.navigate(entry.path);
    case 'reveal':
      return api.reveal(entry.path);
    case 'copyPath':
      return copyText(pane, targets.join('\n'), multi ? 'paths' : 'path');
    case 'copyName':
      return copyText(pane, targets.map(basename).join('\n'), multi ? 'names' : 'name');
    case 'favorite':
      return addFavorite(pane, entry.path);
    case 'preview':
    case 'copy':
    case 'move':
    case 'rename':
    case 'trash':
    case 'mkdir':
    case 'mkfile':
      return runAction(choice);
  }
}

async function showFolderMenu(pane, pos) {
  const remote = isRemotePath(pane.path);
  const choice = await api.popupMenu([
    { id: 'mkdir', label: 'New folder', accelerator: 'F7' },
    { id: 'mkfile', label: 'New file', accelerator: 'Shift+F4' },
    { id: 'refresh', label: 'Refresh', accelerator: 'CmdOrCtrl+R' },
    { id: 'hidden', label: showHidden ? 'Hide hidden files' : 'Show hidden files', accelerator: 'CmdOrCtrl+H' },
    SEPARATOR,
    { id: 'mirror', label: 'Open this folder in other pane', accelerator: 'CmdOrCtrl+M' },
    { id: 'openExternal', label: 'Open in system file manager', enabled: !remote },
    { id: 'terminal', label: 'Open terminal', enabled: !remote },
    SEPARATOR,
    { id: 'copyPath', label: 'Copy folder path' },
    {
      id: 'favorite',
      label: 'Add folder to favorites',
      accelerator: 'CmdOrCtrl+D',
      enabled: !remote && !favorites.some((f) => f.path === pane.path),
    },
  ], pos);

  switch (choice) {
    case 'refresh':
      return pane.refresh();
    case 'openExternal':
      return api.open(pane.path).catch((err) => pane.setStatus(cleanError(err), true));
    case 'terminal':
      return api.openTerminal(pane.path).catch((err) => alertError(`Couldn't open a terminal:\n\n${cleanError(err)}`));
    case 'copyPath':
      return copyText(pane, pane.path, 'folder path');
    case 'favorite':
      return addFavorite(pane);
    case 'mkdir':
    case 'mkfile':
    case 'hidden':
    case 'mirror':
      return runAction(choice);
  }
}

async function transfer(kind, srcPane, paths, destDir) {
  if (!paths.length) return;
  const verb = kind === 'copy' ? 'Copy' : 'Move';
  if (srcPane.path === destDir) {
    srcPane.setStatus(`Cannot ${kind} into the same folder`, true);
    return;
  }

  const conflicts = [];
  for (const p of paths) {
    if (await api.exists(await api.join(destDir, basename(p)))) conflicts.push(p);
  }

  let message = `${verb} ${describe(paths)} to\n${destDir}`;
  const buttons = [{ label: 'Cancel', value: '' }];
  if (conflicts.length) {
    message += `\n\n${describe(conflicts)} already exist${conflicts.length === 1 ? 's' : ''} in the destination.`;
    if (conflicts.length < paths.length) buttons.push({ label: 'Skip existing', value: 'skip' });
    buttons.push({ label: 'Overwrite', value: 'overwrite', kind: 'danger' });
  } else {
    buttons.push({ label: verb, value: 'go', kind: 'primary' });
  }

  const { value } = await showDialog({ message, buttons });
  if (!value) return;

  const todo = value === 'skip' ? paths.filter((p) => !conflicts.includes(p)) : paths;
  await runTransfer(kind, todo, destDir);

  srcPane.selected.clear();
  await Promise.all([srcPane.refresh(), srcPane.other.refresh()]);
}

// ---------- copy and move progress ----------

const trEl = document.getElementById('transfer-dialog');
const trTitle = trEl.querySelector('.tr-title');
const trSummary = trEl.querySelector('.tr-summary');
const trBar = trEl.querySelector('.tr-bar');
const trCurrent = trEl.querySelector('.tr-current');
const trErrors = trEl.querySelector('.tr-errors');
const trCancelBtn = trEl.querySelector('.tr-cancel');
const TR_ERROR_LIMIT = 200;
// Below this, the whole thing is over before a dialog would be read, so none is shown
const TR_SHOW_AFTER = 300;

let trRunning = false;

let trSep = '/'; // separator the paths being copied are shown with

/** The paths come back "/"-separated, as the source side joined them. */
function trShow(rel) {
  return trSep === '/' ? rel : rel.replaceAll('/', trSep);
}

/** The bar while the files are still being counted: no total yet, so it only says what it has found. */
function showScanProgress({ totalFiles, totalBytes, current }) {
  trBar.removeAttribute('value'); // indeterminate
  const found = totalFiles === 1 ? '1 file' : `${totalFiles} files`;
  trSummary.textContent = `Counting\u2026 ${found}, ${formatSize(totalBytes)}`;
  trCurrent.textContent = trShow(current);
}

function showCopyProgress({ files, totalFiles, bytes, totalBytes, current }) {
  // Bytes make the smoothest bar, but a set of empty files has none to go by
  trBar.max = totalBytes || Math.max(1, totalFiles);
  trBar.value = Math.min(totalBytes ? bytes : files, trBar.max);
  const counts = `${files} of ${totalFiles === 1 ? '1 file' : `${totalFiles} files`}`;
  trSummary.textContent = totalBytes ? `${counts}  \u00b7  ${formatSize(bytes)} of ${formatSize(totalBytes)}` : counts;
  trCurrent.textContent = trShow(current);
}

function trErrorItem(rel, message) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.className = 'rel';
  name.textContent = trShow(rel);
  const why = document.createElement('span');
  why.className = 'why';
  why.textContent = message;
  li.append(name, why);
  return li;
}

/** Waits for the dialog to be closed, so the caller does not refresh the panes under it. */
function trWaitForClose() {
  return new Promise((resolve) => trEl.addEventListener('close', resolve, { once: true }));
}

/**
 * Copies or moves `items` into `destDir`, showing how far the whole set has got. The dialog closes
 * itself when everything arrived, and stays with what failed when it did not.
 */
async function runTransfer(kind, items, destDir) {
  if (!items.length || trRunning) return;
  const isMove = kind === 'move';
  trRunning = true;
  trSep = isRemotePath(items[0]) ? '/' : sep;
  trTitle.textContent = isMove ? 'Moving' : 'Copying';
  trSummary.classList.remove('error');
  trSummary.textContent = 'Counting\u2026';
  trBar.removeAttribute('value');
  trCurrent.textContent = '';
  trErrors.replaceChildren();
  trCancelBtn.textContent = 'Cancel';
  trCancelBtn.disabled = false;

  let open = false;
  const openTimer = setTimeout(() => {
    open = true;
    trEl.showModal();
  }, TR_SHOW_AFTER);

  const unsubscribe = api.onTransferProgress((progress) => {
    if (progress.phase === 'scan') showScanProgress(progress);
    else showCopyProgress(progress);
  });

  let result = null;
  let failure = null;
  try {
    result = await api.transfer(items, destDir, isMove);
  } catch (err) {
    failure = cleanError(err);
  } finally {
    unsubscribe();
    clearTimeout(openTimer);
    trRunning = false;
  }

  const verb = isMove ? 'Moved' : 'Copied';
  if (failure) {
    trSummary.textContent = failure;
    trSummary.classList.add('error');
    trCurrent.textContent = '';
  } else {
    const head = result.cancelled
      ? `Cancelled after ${result.files} of ${result.totalFiles} files`
      : `${verb} ${result.files} of ${result.totalFiles === 1 ? '1 file' : `${result.totalFiles} files`}`;
    trSummary.textContent = result.errors.length ? `${head} \u2014 ${result.errors.length} failed` : head;
    trSummary.classList.toggle('error', result.errors.length > 0);
    trCurrent.textContent = '';
    trBar.max = result.totalBytes || Math.max(1, result.totalFiles);
    trBar.value = result.cancelled ? Math.min(result.totalBytes ? result.bytes : result.files, trBar.max) : trBar.max;
    trErrors.replaceChildren(...result.errors.slice(0, TR_ERROR_LIMIT).map((e) => trErrorItem(e.rel, e.message)));
    if (result.errors.length > TR_ERROR_LIMIT) {
      trErrors.append(trErrorItem('', `\u2026and ${result.errors.length - TR_ERROR_LIMIT} more`));
    }
  }

  // Only something the user has to read keeps the dialog up: what failed, or how far a cancelled
  // transfer got before it stopped
  const keep = Boolean(failure) || result.errors.length > 0 || result.cancelled;
  if (!keep) {
    if (open) trEl.close();
    return;
  }
  trCancelBtn.textContent = 'Close';
  trCancelBtn.disabled = false; // cancelling disabled it; it closes the dialog now
  if (!open) trEl.showModal();
  await trWaitForClose();
}

trCancelBtn.addEventListener('click', () => {
  if (!trRunning) {
    trEl.close();
    return;
  }
  api.transferCancel();
  trCancelBtn.textContent = 'Cancelling\u2026';
  trCancelBtn.disabled = true;
});
// Escape stops the transfer rather than leaving it running out of sight
trEl.addEventListener('cancel', (e) => {
  if (!trRunning) return;
  e.preventDefault();
  trCancelBtn.click();
});
trEl.addEventListener('close', () => {
  if (activePane) activePane.list.focus();
});

async function makeDir(pane) {
  const { value, text } = await showDialog({
    message: `Create a new folder in\n${pane.path}`,
    input: '',
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Create', value: 'go', kind: 'primary' },
    ],
  });
  if (!value || !text) return;
  try {
    await api.mkdir(pane.path, text);
    await pane.load(pane.path, { focus: text });
    if (pane.other.path === pane.path) pane.other.refresh();
  } catch (err) {
    alertError(cleanError(err));
  }
}

async function extractHere(pane, paths) {
  const errors = [];
  let created = null;
  for (const p of paths) {
    pane.setStatus(`Extracting ${basename(p)}\u2026`);
    try {
      created = await api.extractHere(p);
    } catch (err) {
      errors.push(`${basename(p)}: ${cleanError(err)}`);
    }
  }
  pane.selected.clear();
  await pane.load(pane.path, { focus: created });
  if (pane.other.path === pane.path) pane.other.refresh();
  if (errors.length) alertError(`Some archives could not be extracted:\n\n${errors.join('\n\n')}`);
}

async function compress(pane, paths) {
  const what = paths.length > 1 ? `${paths.length} items` : basename(paths[0]);
  pane.setStatus(`Compressing ${what}\u2026`);
  let created = null;
  let error = null;
  try {
    created = await api.compress(paths);
  } catch (err) {
    error = cleanError(err);
  }
  pane.selected.clear();
  await pane.load(pane.path, { focus: created });
  if (pane.other.path === pane.path) pane.other.refresh();
  if (error) alertError(`${what} could not be compressed into a zip:\n\n${error}`);
}

async function makeFile(pane) {
  const { value, text } = await showDialog({
    message: `Create a new file in\n${pane.path}`,
    input: 'New file.txt',
    selectEnd: 'New file'.length,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Create', value: 'go', kind: 'primary' },
    ],
  });
  if (!value || !text) return;
  try {
    await api.createFile(pane.path, text);
    await pane.load(pane.path, { focus: text });
    if (pane.other.path === pane.path) pane.other.refresh();
  } catch (err) {
    alertError(cleanError(err));
  }
}

async function rename(pane) {
  const entry = pane.view[pane.cursor];
  if (!entry || entry.isParent) return;
  const dot = entry.isDir ? -1 : entry.name.lastIndexOf('.');
  const { value, text } = await showDialog({
    message: `Rename "${entry.name}" to`,
    input: entry.name,
    selectEnd: dot > 0 ? dot : null,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: 'Rename', value: 'go', kind: 'primary' },
    ],
  });
  if (!value || !text || text === entry.name) return;
  try {
    await api.rename(entry.path, text);
    pane.selected.delete(entry.path);
    await pane.load(pane.path, { focus: text });
    if (pane.other.path === pane.path) pane.other.refresh();
  } catch (err) {
    alertError(cleanError(err));
  }
}

async function trash(pane) {
  const paths = pane.targets();
  if (!paths.length) return;
  const remote = isRemotePath(paths[0]);
  const { value } = await showDialog({
    message: remote
      ? `Permanently delete ${describe(paths)}?\n\nNetwork locations have no trash, so this can't be undone.`
      : `Move ${describe(paths)} to the trash?`,
    buttons: [
      { label: 'Cancel', value: '' },
      { label: remote ? 'Delete' : 'Move to trash', value: 'go', kind: 'danger' },
    ],
  });
  if (!value) return;
  const errors = [];
  for (const p of paths) {
    try {
      await api.trash(p);
    } catch (err) {
      errors.push(`${basename(p)}: ${cleanError(err)}`);
    }
  }
  pane.selected.clear();
  await Promise.all([pane.refresh(), pane.other.refresh()]);
  if (errors.length) alertError(`Some items could not be trashed:\n\n${errors.join('\n')}`);
}

function toggleHidden() {
  showHidden = !showHidden;
  for (const pane of Object.values(panes)) {
    const current = pane.view[pane.cursor];
    pane.applyView();
    pane.focusName(current && current.name);
    pane.render();
  }
  saveState();
}

function swapPanes() {
  const { left, right } = panes;
  const [l, r] = [left.path, right.path];
  left.navigate(r);
  right.navigate(l);
}

function runAction(action) {
  const pane = activePane;
  switch (action) {
    case 'rename':
      return rename(pane);
    case 'open':
      return pane.openEntry(pane.view[pane.cursor]);
    case 'preview':
      return openPreview(pane);
    case 'copy':
      return transfer('copy', pane, pane.targets(), pane.other.path);
    case 'move':
      return transfer('move', pane, pane.targets(), pane.other.path);
    case 'mkdir':
      return makeDir(pane);
    case 'mkfile':
      return makeFile(pane);
    case 'trash':
      return trash(pane);
    case 'hidden':
      return toggleHidden();
    case 'swap':
      return swapPanes();
    case 'mirror':
      return pane.other.navigate(pane.path);
    case 'sync':
      return openSync();
    case 'appmenu':
      return showAppMenu();
  }
}

// ---------- sync ----------

const syncEl = document.getElementById('sync-dialog');
const syncSummary = syncEl.querySelector('.sync-summary');
const syncPlanList = syncEl.querySelector('.sync-plan');
const syncDelete = syncEl.querySelector('.sync-delete');
const syncDeleteText = syncEl.querySelector('.sync-delete-text');
const syncProgress = syncEl.querySelector('.sync-progress');
const syncProgressBar = syncProgress.querySelector('progress');
const syncCurrent = syncEl.querySelector('.sync-current');
const syncRunBtn = syncEl.querySelector('.sync-run');
const syncCancelBtn = syncEl.querySelector('.sync-cancel');
const syncRadios = syncEl.querySelectorAll('input[name="sync-direction"]');
const SYNC_LIST_LIMIT = 500;
const SYNC_LABELS = { new: 'new', update: 'update', replace: 'replace', delete: 'trash' };

let syncPlanId = null;
let syncToken = 0;
let syncRunning = false;
let syncSep = '/'; // separator the compared paths are shown with
let syncTargetRemote = false; // a server target has no trash, so extra items are deleted for good

/** The selected direction: the radio value names the source pane. */
function syncDirection() {
  const from = [...syncRadios].find((r) => r.checked).value;
  const source = panes[from];
  return { source: source.path, target: source.other.path };
}

function openSync() {
  for (const side of ['left', 'right']) {
    const p = panes[side];
    syncEl.querySelector(`[data-paths="${side}"]`).textContent = `${p.path}  →  ${p.other.path}`;
  }
  for (const r of syncRadios) r.checked = r.value === activePane.side;
  syncDelete.checked = false;
  setSyncDeleteText();
  syncProgress.hidden = true;
  syncRunBtn.hidden = false;
  syncCancelBtn.textContent = 'Cancel';
  setSyncInputsDisabled(false);
  syncEl.showModal();
  compareSync();
}

/** A server has no trash, so say what the option really does before it is ticked. */
function setSyncDeleteText() {
  syncDeleteText.textContent = isRemotePath(syncDirection().target)
    ? 'Delete items that exist only in the target, for good — servers have no trash (make the target an exact copy)'
    : 'Move items that exist only in the target to the trash (make the target an exact copy)';
}

function setSyncInputsDisabled(disabled) {
  for (const r of syncRadios) r.disabled = disabled;
  syncDelete.disabled = disabled;
}

function setSyncSummary(text, isError = false) {
  syncSummary.textContent = text;
  syncSummary.classList.toggle('error', isError);
}

async function compareSync() {
  const token = ++syncToken;
  syncPlanId = null;
  syncRunBtn.disabled = true;
  syncPlanList.replaceChildren();
  setSyncSummary('Comparing…');
  const { source, target } = syncDirection();
  try {
    const plan = await api.syncPlan(source, target, syncDelete.checked);
    if (token !== syncToken) return; // direction or options changed meanwhile
    syncPlanId = plan.id;
    syncSep = plan.sep;
    syncTargetRemote = plan.targetRemote;
    renderSyncPlan(plan);
    syncRunBtn.disabled = plan.actions.length === 0;
  } catch (err) {
    if (token === syncToken) setSyncSummary(cleanError(err), true);
  }
}

function syncListItem(cls, badge, rel, meta = '', isDir = false) {
  if (syncSep !== '/') rel = rel.replaceAll('/', syncSep);
  const li = document.createElement('li');
  li.className = cls;
  const span = (className, text) => {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  };
  const icon = span('kind', '');
  // `rel` is a relative path, so the icon follows its last segment
  icon.innerHTML = isDir ? ICON_FOLDER : fileIcon(basename(rel));
  // in the order of the grid columns in .sync-plan li
  li.append(span('badge', badge), icon, span('rel', rel), span('meta', meta));
  return li;
}

function renderSyncPlan({ actions, errors, unchanged }) {
  const counts = { new: 0, update: 0, replace: 0, delete: 0 };
  for (const a of actions) counts[a.type]++;
  const parts = [];
  if (counts.new) parts.push(`${counts.new} new`);
  if (counts.update) parts.push(`${counts.update} to update`);
  if (counts.replace) parts.push(`${counts.replace} to replace`);
  if (counts.delete) parts.push(`${counts.delete} to ${syncTargetRemote ? 'delete' : 'trash'}`);
  parts.push(`${unchanged} unchanged`);
  if (errors.length) parts.push(`${errors.length} unreadable`);
  setSyncSummary(actions.length ? parts.join('  ·  ') : `Already in sync — ${parts.join('  ·  ')}`);

  const frag = document.createDocumentFragment();
  for (const e of errors) frag.append(syncListItem('error', 'error', e.rel, e.message, e.isDir));
  for (const a of actions.slice(0, SYNC_LIST_LIMIT)) {
    const name = a.isDir ? a.rel + '/' : a.rel;
    const meta = [a.isDir ? 'folder' : formatSize(a.size), a.targetNewer ? 'target is newer' : ''].filter(Boolean).join(', ');
    const badge = a.type === 'delete' && syncTargetRemote ? 'delete' : SYNC_LABELS[a.type];
    frag.append(syncListItem(a.type, badge, name, meta, a.isDir));
  }
  if (actions.length > SYNC_LIST_LIMIT) {
    const more = document.createElement('li');
    more.className = 'more';
    more.textContent = `…and ${actions.length - SYNC_LIST_LIMIT} more`;
    frag.append(more);
  }
  syncPlanList.replaceChildren(frag);
}

async function runSync() {
  if (syncPlanId === null || syncRunning) return;
  syncRunning = true;
  setSyncInputsDisabled(true);
  syncRunBtn.disabled = true;
  syncProgress.hidden = false;
  syncProgressBar.value = 0;
  syncCurrent.textContent = '';
  const unsubscribe = api.onSyncProgress(({ done, total, current }) => {
    syncProgressBar.max = Math.max(1, total);
    syncProgressBar.value = done;
    const shown = syncSep === '/' ? current : current.replaceAll('/', syncSep);
    syncCurrent.textContent = current ? `${done + 1}/${total}  ${shown}` : '';
  });

  let result = null;
  try {
    result = await api.syncRun(syncPlanId);
  } catch (err) {
    setSyncSummary(cleanError(err), true);
  } finally {
    unsubscribe();
    syncRunning = false;
    syncPlanId = null;
  }

  if (result) {
    const ok = result.done - result.errors.length;
    const head = result.cancelled ? `Cancelled after ${result.done} of ${result.total} items` : `Synced ${ok} of ${result.total} items`;
    setSyncSummary(result.errors.length ? `${head} — ${result.errors.length} failed` : head, result.errors.length > 0);
    syncPlanList.replaceChildren(
      ...result.errors.map((e) => syncListItem('error', 'error', e.rel, e.message, e.isDir))
    );
  }
  syncRunBtn.hidden = true;
  syncCancelBtn.textContent = 'Close';
  await Promise.all([panes.left.refresh(), panes.right.refresh()]);
}

syncRunBtn.addEventListener('click', runSync);
syncCancelBtn.addEventListener('click', () => {
  if (syncRunning) {
    api.syncCancel();
    syncCancelBtn.textContent = 'Cancelling…';
  } else {
    syncToken++; // drop any comparison still in flight
    syncEl.close();
  }
});
// Escape: cancel a running sync instead of hiding the dialog mid-way
syncEl.addEventListener('cancel', (e) => {
  if (syncRunning) {
    e.preventDefault();
    syncCancelBtn.click();
  } else {
    syncToken++;
  }
});
syncEl.addEventListener('close', () => {
  if (activePane) activePane.list.focus();
});
for (const r of syncRadios)
  r.addEventListener('change', () => {
    setSyncDeleteText();
    compareSync();
  });
syncDelete.addEventListener('change', compareSync);

// ---------- keyboard ----------

const FKEYS = { F1: 'appmenu', F2: 'rename', F3: 'open', F4: 'open', F5: 'copy', F6: 'move', F7: 'mkdir', F8: 'trash', Delete: 'trash' };

document.addEventListener('keydown', (e) => {
  if (pvDialog.open) {
    // The preview is modal but stays tied to the cursor, so it handles its own keys
    if (previewKey(e)) e.preventDefault();
    return;
  }
  if (document.querySelector('dialog[open]') || !activePane) return;
  if (e.target instanceof HTMLInputElement) return;
  const pane = activePane;
  const ctrl = e.ctrlKey || e.metaKey;

  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault();
    const entry = pane.view[pane.cursor];
    const pos = cursorMenuPosition(pane);
    if (!entry || entry.isParent) showFolderMenu(pane, pos);
    else showItemMenu(pane, entry, pos);
    return;
  }

  if (e.key === 'F4' && e.shiftKey && !ctrl && !e.altKey) {
    e.preventDefault();
    runAction('mkfile');
    return;
  }

  if (FKEYS[e.key] && !ctrl && !e.altKey) {
    e.preventDefault();
    runAction(FKEYS[e.key]);
    return;
  }

  if (ctrl) {
    const key = e.key.toLowerCase();
    const actions = {
      h: () => toggleHidden(),
      u: () => swapPanes(),
      m: () => runAction('mirror'),
      a: () => pane.selectAll(),
      r: () => pane.refresh(),
      d: () => addFavorite(pane),
      s: () => openSync(),
      l: () => {
        pane.pathInput.focus();
        pane.pathInput.select();
      },
      home: () => pane.navigate(homeDir),
    };
    if (actions[key]) {
      e.preventDefault();
      actions[key]();
    }
    return;
  }

  if (e.altKey) {
    if (e.key === 'ArrowLeft') pane.back();
    else if (e.key === 'ArrowRight') pane.forward();
    else if (e.key === 'ArrowUp') pane.goUp();
    else return;
    e.preventDefault();
    return;
  }

  switch (e.key) {
    case 'Tab':
      setActive(pane.other);
      break;
    case 'ArrowDown':
      if (e.shiftKey) {
        pane.toggleSelect(pane.cursor);
        pane.cursor = Math.min(pane.view.length - 1, pane.cursor + 1);
        pane.render();
      } else pane.setCursor(pane.cursor + 1);
      break;
    case 'ArrowUp':
      if (e.shiftKey) {
        pane.toggleSelect(pane.cursor);
        pane.cursor = Math.max(0, pane.cursor - 1);
        pane.render();
      } else pane.setCursor(pane.cursor - 1);
      break;
    case 'PageDown':
      pane.setCursor(pane.cursor + pane.pageSize());
      break;
    case 'PageUp':
      pane.setCursor(pane.cursor - pane.pageSize());
      break;
    case 'Home':
      pane.setCursor(0);
      break;
    case 'End':
      pane.setCursor(pane.view.length - 1);
      break;
    case 'Enter':
      pane.openEntry(pane.view[pane.cursor]);
      break;
    case 'Backspace':
      pane.goUp();
      break;
    case 'Insert':
      pane.toggleSelect(pane.cursor);
      pane.cursor = Math.min(pane.view.length - 1, pane.cursor + 1);
      pane.render();
      break;
    case ' ':
      openPreview(pane);
      break;
    case 'Escape':
      pane.clearSelection();
      break;
    case 'ArrowLeft':
    case 'ArrowRight':
      setActive(e.key === 'ArrowLeft' ? panes.left : panes.right);
      break;
    default:
      if (e.key.length === 1) pane.typeAhead(e.key);
      else return;
  }
  e.preventDefault();
});

document.querySelector('.keybar').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn && activePane) runAction(btn.dataset.action);
});

window.addEventListener('focus', () => {
  for (const pane of Object.values(panes)) pane.refresh();
});

// ---------- update notification ----------

const updateBar = document.querySelector('.update-bar');
let updateInfo = null;

/**
 * Asks GitHub for the latest release and shows the update bar if it is newer. The automatic check at
 * startup respects "Skip this version"; a manual check always reports back, skipped or not.
 */
async function checkForUpdate({ manual = false } = {}) {
  const info = await api.checkForUpdate();
  if (manual && !info) {
    return alertError("Couldn't check for updates: GitHub could not be reached. Check your internet connection.");
  }
  if (manual && !info.newer) {
    return showDialog({
      message: `You have the latest version of SplitBeam (${info.current}).`,
      buttons: [{ label: 'OK', value: 'ok', kind: 'primary' }],
    });
  }
  if (!info || !info.newer || (!manual && info.latest === skippedUpdate)) return;
  updateInfo = info;
  updateBar.querySelector('.update-text').textContent =
    `SplitBeam ${info.latest} is available \u2014 you have ${info.current}.`;
  updateBar.querySelector('.update-download').title = info.assetName ? `Download ${info.assetName}` : 'Open the download page';
  updateBar.hidden = false;
}

function openUpdateLink(url) {
  api.openUpdateLink(url).catch((err) => alertError(cleanError(err)));
}

updateBar.querySelector('.update-download').addEventListener('click', () => openUpdateLink(updateInfo.downloadUrl));
updateBar.querySelector('.update-notes').addEventListener('click', () => openUpdateLink(updateInfo.pageUrl));
updateBar.querySelector('.update-skip').addEventListener('click', () => {
  skippedUpdate = updateInfo.latest;
  updateBar.hidden = true;
  saveState();
});
updateBar.querySelector('.update-close').addEventListener('click', () => {
  updateBar.hidden = true;
});

// ---------- app menu ----------

async function showAppMenu() {
  const info = await api.appInfo();
  const btn = document.querySelector('.appmenu-button').getBoundingClientRect();
  const choice = await api.popupMenu(
    [
      { id: 'version', label: `SplitBeam ${info.version}`, enabled: false },
      SEPARATOR,
      { id: 'update', label: 'Check for updates\u2026' },
      { id: 'repo', label: 'GitHub repository' },
      SEPARATOR,
      { id: 'about', label: 'About SplitBeam' },
    ],
    { x: btn.left, y: btn.top }
  );
  if (choice === 'update') checkForUpdate({ manual: true });
  else if (choice === 'repo') openUpdateLink(info.repoUrl);
  else if (choice === 'about') showAbout(info);
}

async function showAbout(info) {
  const { value } = await showDialog({
    message:
      `SplitBeam ${info.version}\n` +
      'A keyboard-friendly dual pane file browser.\n\n' +
      `Electron ${info.electron}  \u00B7  ${info.license} License\n` +
      info.repoUrl,
    buttons: [
      { label: 'GitHub repository', value: 'repo' },
      { label: 'Close', value: 'close', kind: 'primary' },
    ],
  });
  if (value === 'repo') openUpdateLink(info.repoUrl);
}

// ---------- init ----------

(async function init() {
  let version;
  let preview;
  [sep, homeDir, version, preview] = await Promise.all([
    api.sep(),
    api.home(),
    api.version(),
    api.previewCapabilities().catch(() => ({})),
  ]);
  previewKinds = preview.kinds || {};
  previewNative = !!preview.native;
  document.title = `SplitBeam ${version}`;
  const state = loadState();
  showHidden = !!state.showHidden;
  favorites = Array.isArray(state.favorites) ? state.favorites : await api.defaultFavorites();
  connections = Array.isArray(state.connections) ? state.connections : [];
  skippedUpdate = state.skippedUpdate || null;
  for (const key of await api.sftpConnected()) onlineKeys.add(key);
  api.onSftpStatus(({ key, connected }) => {
    if (connected) onlineKeys.add(key);
    else onlineKeys.delete(key);
    renderNetwork();
  });
  drives = await api.drives();
  api.onDrivesChanged((list) => {
    const gone = drives.filter((d) => !list.some((n) => n.path === d.path));
    drives = list;
    renderDrives();
    leaveUnpluggedDrives(gone);
  });
  renderSidebar();

  panes.left = new Pane('left', document.getElementById('pane-left'));
  panes.right = new Pane('right', document.getElementById('pane-right'));

  await Promise.all(
    ['left', 'right'].map(async (side) => {
      const pane = panes[side];
      const saved = state[side] || {};
      if (saved.sort) pane.sort = saved.sort;
      // Network locations need signing in again, so start those panes at home
      const start = saved.path && !isRemotePath(saved.path) ? saved.path : null;
      if (!(start && (await pane.load(start)))) await pane.load(homeDir);
    })
  );

  setActive(panes[state.active] || panes.left);

  // Automatic check once per start; later checks are manual from the menu (F1)
  setTimeout(checkForUpdate, 3000);
})();
