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
    copyText: (text) => ipcRenderer.send('app:copyText', text),
    openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  },
  fs: {
    readDir: (dir) => ipcRenderer.invoke('fs:readDir', dir),
    readFile: (file) => ipcRenderer.invoke('fs:readFile', file),
    writeFile: (file, content) => ipcRenderer.invoke('fs:writeFile', file, content),
    exists: (p) => ipcRenderer.invoke('fs:exists', p),
    readImage: (p) => ipcRenderer.invoke('fs:readImage', p),
    stat: (p) => ipcRenderer.invoke('fs:stat', p),
    realpath: (p) => ipcRenderer.invoke('fs:realpath', p),
    createFile: (file) => ipcRenderer.invoke('fs:createFile', file),
    createFolder: (dir) => ipcRenderer.invoke('fs:createFolder', dir),
    rename: (from, to) => ipcRenderer.invoke('fs:rename', from, to),
    trash: (p) => ipcRenderer.invoke('fs:trash', p),
    reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
    copyPath: (p) => ipcRenderer.invoke('fs:copyPath', p),
    watch: (root) => ipcRenderer.invoke('fs:watch', root),
    onDidChange: (cb) => listen('fs:changed', cb),
  },
  // The ⌘K palette: the files of a folder and text search in them.
  search: {
    files: (root) => ipcRenderer.invoke('search:files', root),
    text: (options) => ipcRenderer.invoke('search:text', options),
    invalidate: (root) => ipcRenderer.invoke('search:invalidate', root),
  },
  git: {
    root: (dir) => ipcRenderer.invoke('git:root', dir),
    changes: (options) => ipcRenderer.invoke('git:changes', options),
    show: (options) => ipcRenderer.invoke('git:show', options),
    diff: (options) => ipcRenderer.invoke('git:diff', options),
    log: (options) => ipcRenderer.invoke('git:log', options),
    status: (dir) => ipcRenderer.invoke('git:status', dir),
    stage: (options) => ipcRenderer.invoke('git:stage', options),
    unstage: (options) => ipcRenderer.invoke('git:unstage', options),
    discard: (options) => ipcRenderer.invoke('git:discard', options),
    commit: (options) => ipcRenderer.invoke('git:commit', options),
    branches: (dir) => ipcRenderer.invoke('git:branches', dir),
    switch: (options) => ipcRenderer.invoke('git:switch', options),
    worktrees: (dir) => ipcRenderer.invoke('git:worktrees', dir),
    addWorktree: (options) => ipcRenderer.invoke('git:addWorktree', options),
    removeWorktree: (options) => ipcRenderer.invoke('git:removeWorktree', options),
    watch: (dir) => ipcRenderer.invoke('git:watch', dir),
    onChanged: (cb) => listen('git:changed', cb),
  },
  // Requests from coding agents (CLI / MCP server), relayed by the main process.
  // Connecting Claude Code or Claude Desktop (the Connect an Agent view).
  agentSetup: {
    info: () => ipcRenderer.invoke('agentSetup:info'),
    addToClaudeDesktop: () => ipcRenderer.invoke('agentSetup:addToClaudeDesktop'),
  },
  automation: {
    onRequest: (cb) => listen('automation:request', cb),
    onCancel: (cb) => listen('automation:cancel', cb),
    respond: (requestId, payload) => ipcRenderer.send('automation:response', requestId, payload),
    ready: () => ipcRenderer.send('automation:ready'),
    status: () => ipcRenderer.invoke('automation:status'),
    onStatus: (cb) => listen('automation:status', cb),
  },
  // Language servers: the renderer runs the client; messages are JSON strings.
  lsp: {
    start: (options) => ipcRenderer.invoke('lsp:start', options),
    send: (id, json) => ipcRenderer.send('lsp:send', id, json),
    stop: (id) => ipcRenderer.send('lsp:stop', id),
    status: () => ipcRenderer.invoke('lsp:status'),
    onMessage: (cb) => listen('lsp:message', cb),
    onExit: (cb) => listen('lsp:exit', cb),
  },
  // Debug adapters (DAP): the renderer runs the client; messages are JSON strings.
  dap: {
    start: (options) => ipcRenderer.invoke('dap:start', options),
    connect: (options) => ipcRenderer.invoke('dap:connect', options),
    send: (id, json) => ipcRenderer.send('dap:send', id, json),
    close: (id) => ipcRenderer.send('dap:close', id),
    onMessage: (cb) => listen('dap:message', cb),
    onClosed: (cb) => listen('dap:closed', cb),
    processes: () => ipcRenderer.invoke('proc:list'),
    enableNodeInspector: (pid) => ipcRenderer.invoke('proc:enableNodeInspector', pid),
    dotnetBuild: (options) => ipcRenderer.invoke('dotnet:build', options),
    dotnetTargetPath: (options) => ipcRenderer.invoke('dotnet:targetPath', options),
    onBuildOutput: (cb) => listen('dap:buildOutput', cb),
  },
  tools: {
    onProgress: (cb) => listen('tools:progress', cb),
  },
  // HTTP requests from .http/.rest files, run by httpyac in the main process.
  http: {
    requests: (options) => ipcRenderer.invoke('http:requests', options),
    send: (options) => ipcRenderer.invoke('http:send', options),
    curl: (options) => ipcRenderer.invoke('http:curl', options),
    cancel: () => ipcRenderer.invoke('http:cancel'),
    reset: (file) => ipcRenderer.invoke('http:reset', file),
  },
  // Databases (PostgreSQL, SQL Server, SQLite): profiles and queries run in the main process.
  db: {
    setRoot: (root) => ipcRenderer.invoke('db:setRoot', root),
    profiles: () => ipcRenderer.invoke('db:profiles'),
    profile: (ref) => ipcRenderer.invoke('db:profile', ref),
    save: (profile) => ipcRenderer.invoke('db:save', profile),
    remove: (id) => ipcRenderer.invoke('db:remove', id),
    test: (profile) => ipcRenderer.invoke('db:test', profile),
    disconnect: (id) => ipcRenderer.invoke('db:disconnect', id),
    databases: (options) => ipcRenderer.invoke('db:databases', options),
    tables: (options) => ipcRenderer.invoke('db:tables', options),
    describe: (options) => ipcRenderer.invoke('db:describe', options),
    selectTop: (options) => ipcRenderer.invoke('db:selectTop', options),
    redis: {
      keyspace: (options) => ipcRenderer.invoke('redis:keyspace', options),
      scan: (options) => ipcRenderer.invoke('redis:scan', options),
      read: (options) => ipcRenderer.invoke('redis:read', options),
      write: (options) => ipcRenderer.invoke('redis:write', options),
      command: (options) => ipcRenderer.invoke('redis:command', options),
    },
    query: (options) => ipcRenderer.invoke('db:query', options),
    edit: (options) => ipcRenderer.invoke('db:edit', options),
    pickFile: () => ipcRenderer.invoke('db:pickFile'),
  },
  // Claude Code's /ide connection: the open folder and the user's selection.
  ide: {
    setFolders: (folders) => ipcRenderer.send('ide:folders', folders),
    notify: (method, params) => ipcRenderer.send('ide:notify', method, params),
    status: () => ipcRenderer.invoke('ide:status'),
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
    focus: () => ipcRenderer.send('window:focus'),
    attention: () => ipcRenderer.send('window:attention'),
  },
  menu: {
    context: (items) => ipcRenderer.invoke('menu:context', items),
    onCommand: (cb) => listen('command', cb),
  },
});
