// Preload (sandboxed): the only bridge between the renderer and Node/Electron.
// Exposes a small, explicit API on `window.longhand` — the renderer has no Node access.
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('longhand', {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    onOpenPaths: (cb) => listen('app:openPaths', cb),
  },
  fs: {
    readDir: (dir) => ipcRenderer.invoke('fs:readDir', dir),
    readFile: (file) => ipcRenderer.invoke('fs:readFile', file),
    writeFile: (file, content) => ipcRenderer.invoke('fs:writeFile', file, content),
    exists: (p) => ipcRenderer.invoke('fs:exists', p),
    createFile: (file) => ipcRenderer.invoke('fs:createFile', file),
    createFolder: (dir) => ipcRenderer.invoke('fs:createFolder', dir),
    rename: (from, to) => ipcRenderer.invoke('fs:rename', from, to),
    trash: (p) => ipcRenderer.invoke('fs:trash', p),
    reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
    copyPath: (p) => ipcRenderer.invoke('fs:copyPath', p),
    watch: (root) => ipcRenderer.invoke('fs:watch', root),
    onDidChange: (cb) => listen('fs:changed', cb),
  },
  dialog: {
    openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
    saveAs: (defaultPath) => ipcRenderer.invoke('dialog:saveAs', defaultPath),
    message: (options) => ipcRenderer.invoke('dialog:message', options),
  },
  pty: {
    create: (options) => ipcRenderer.invoke('pty:create', options),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id) => ipcRenderer.send('pty:kill', id),
    isBusy: (id) => ipcRenderer.invoke('pty:isBusy', id),
    onData: (cb) => listen('pty:data', cb),
    onExit: (cb) => listen('pty:exit', cb),
  },
  window: {
    setEdited: (value) => ipcRenderer.send('window:setEdited', value),
    confirmClose: () => ipcRenderer.send('window:confirmClose'),
    onRequestClose: (cb) => listen('lifecycle:requestClose', cb),
  },
  menu: {
    context: (items) => ipcRenderer.invoke('menu:context', items),
    onCommand: (cb) => listen('command', cb),
  },
});
