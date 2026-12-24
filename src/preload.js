const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  list: invoke('fs:list'),
  version: invoke('app:version'),
  appInfo: invoke('app:info'),
  checkForUpdate: invoke('update:check'),
  openUpdateLink: invoke('update:open'),
  home: invoke('fs:home'),
  defaultFavorites: invoke('fs:defaultFavorites'),
  sep: invoke('fs:sep'),
  join: invoke('fs:join'),
  exists: invoke('fs:exists'),
  isDir: invoke('fs:isDir'),
  transfer: invoke('fs:transfer'),
  transferCancel: invoke('fs:transferCancel'),
  rename: invoke('fs:rename'),
  mkdir: invoke('fs:mkdir'),
  createFile: invoke('fs:createFile'),
  trash: invoke('fs:trash'),
  open: invoke('shell:open'),
  reveal: invoke('shell:reveal'),
  openTerminal: invoke('shell:terminal'),
  extractHere: invoke('archive:extractHere'),
  compress: invoke('archive:compress'),
  openWithList: invoke('openwith:list'),
  openWithAll: invoke('openwith:all'),
  openWithLaunch: invoke('openwith:launch'),
  openWithProgram: invoke('openwith:launchProgram'),
  openWithNative: invoke('openwith:native'),
  pickProgram: invoke('openwith:pickProgram'),
  copyText: invoke('clipboard:writeText'),
  popupMenu: invoke('menu:popup'),
  previewCapabilities: invoke('preview:capabilities'),
  previewInfo: invoke('preview:info'),
  previewText: invoke('preview:text'),
  previewDir: invoke('preview:dir'),
  previewMedia: invoke('preview:media'),
  previewNative: invoke('preview:native'),
  previewRelease: invoke('preview:release'),
  pickFile: invoke('dialog:openFile'),
  drives: invoke('drives:list'),
  driveEject: invoke('drives:eject'),
  onDrivesChanged: (callback) => {
    const listener = (_e, list) => callback(list);
    ipcRenderer.on('drives:changed', listener);
    return () => ipcRenderer.removeListener('drives:changed', listener);
  },
  sftpConnect: invoke('sftp:connect'),
  sftpDisconnect: invoke('sftp:disconnect'),
  sftpTrustHost: invoke('sftp:trustHost'),
  sftpConnected: invoke('sftp:connected'),
  onSftpStatus: (callback) => {
    const listener = (_e, status) => callback(status);
    ipcRenderer.on('sftp:status', listener);
    return () => ipcRenderer.removeListener('sftp:status', listener);
  },
  onTransferProgress: (callback) => {
    const listener = (_e, progress) => callback(progress);
    ipcRenderer.on('transfer:progress', listener);
    return () => ipcRenderer.removeListener('transfer:progress', listener);
  },
  syncPlan: invoke('sync:plan'),
  syncRun: invoke('sync:run'),
  syncCancel: invoke('sync:cancel'),
  onSyncProgress: (callback) => {
    const listener = (_e, progress) => callback(progress);
    ipcRenderer.on('sync:progress', listener);
    return () => ipcRenderer.removeListener('sync:progress', listener);
  },
});
