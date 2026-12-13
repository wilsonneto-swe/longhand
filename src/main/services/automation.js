// Agent bridge (main process). Agents reach Longhand two ways:
//  - a local socket, used by the `longhand` CLI and its stdio MCP server (bin/longhand.mjs);
//    each message is one line of JSON: { id, method, params } in, { id, result | error } out;
//  - Claude Code's IDE connection (`/ide`), a WebSocket MCP server (see ide.js).
// Both relay method calls to the renderer, where src/renderer/agent/handlers.js does the
// work with the same functions a person uses (open, edit, run in the terminal, debug...).
const net = require('net');
const fs = require('fs');
const path = require('path');
const { app, ipcMain, BrowserWindow } = require('electron');
const { socketPath, PROTOCOL_VERSION } = require('../../shared/automation');

const MAX_MESSAGE = 32 * 1024 * 1024;
const DEFAULT_TIMEOUT = 2 * 60 * 1000; // a request may wait on a dialog (unsaved files)

let server = null;
let ownsSocket = false;
const connections = new Set();
const pending = new Map(); // request id -> { resolve, reject, timer, owner }
let nextRequestId = 1;
let rendererReady = false;
let queued = [];
let onEnabledChange = () => {};
const extraClients = new Map(); // other transports (the IDE server): key -> name

// --- settings ----------------------------------------------------------------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2));
  } catch {
    /* not critical */
  }
}

const isEnabled = () => readSettings().agentConnections !== false;

function setEnabled(value) {
  writeSettings({ agentConnections: !!value });
  if (value) start();
  else stop();
  onEnabledChange(!!value);
}

// --- relay to the renderer ----------------------------------------------------

function targetWindow() {
  return BrowserWindow.getAllWindows()[0] || null;
}

function sendToRenderer(channel, ...args) {
  const win = targetWindow();
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

/**
 * Ask the renderer to run `method`. Resolves with its result or rejects with its error.
 * `owner` identifies the connection, so its requests can be cancelled when it closes.
 */
function relay(method, params, { client = 'agent', owner = null, timeout = DEFAULT_TIMEOUT } = {}) {
  return new Promise((resolve, reject) => {
    const requestId = nextRequestId++;
    const timer =
      timeout === Infinity
        ? null
        : setTimeout(() => {
            pending.delete(requestId);
            reject(new Error(`Longhand did not answer "${method}" in time.`));
          }, timeout);
    pending.set(requestId, { resolve, reject, timer, owner });
    const request = [requestId, method, params || {}, client];
    if (rendererReady && targetWindow()) sendToRenderer('automation:request', ...request);
    else queued.push(request);
  });
}

/** A connection closed: drop its requests (and tell the renderer, e.g. to close a diff). */
function cancelFor(owner) {
  for (const [requestId, p] of pending) {
    if (p.owner !== owner) continue;
    clearTimeout(p.timer);
    pending.delete(requestId);
    sendToRenderer('automation:cancel', requestId);
  }
}

function flushQueue() {
  const requests = queued;
  queued = [];
  for (const request of requests) if (pending.has(request[0])) sendToRenderer('automation:request', ...request);
}

/** The window started loading (first load or a reload): requests in flight are lost. */
function rendererReset() {
  rendererReady = false;
  for (const [requestId, p] of pending) {
    if (queued.some((r) => r[0] === requestId)) continue;
    clearTimeout(p.timer);
    pending.delete(requestId);
    p.reject(new Error('The Longhand window reloaded; please retry.'));
  }
}

// --- status ---------------------------------------------------------------------

function status() {
  return {
    enabled: isEnabled(),
    listening: !!server && ownsSocket,
    socket: socketPath(app.getPath('userData')),
    clients: [...[...connections].map((c) => c.clientName), ...extraClients.values()],
  };
}

function broadcastStatus() {
  sendToRenderer('automation:status', status());
}

/** Other transports report their connected agents here (shown in the status bar). */
function setClient(key, name) {
  if (name) extraClients.set(key, name);
  else extraClients.delete(key);
  broadcastStatus();
}

// --- the local socket ------------------------------------------------------------

function start() {
  if (server) return;
  const sock = socketPath(app.getPath('userData'));
  if (process.platform !== 'win32') fs.mkdirSync(path.dirname(sock), { recursive: true });

  const srv = net.createServer(onConnection);
  server = srv;
  const listen = () => {
    // Create the socket readable and writable by its owner only.
    const oldMask = process.platform === 'win32' ? null : process.umask(0o177);
    try {
      srv.listen(sock);
    } finally {
      if (oldMask !== null) process.umask(oldMask);
    }
  };
  srv.on('listening', () => {
    ownsSocket = true;
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(sock, 0o600);
      } catch {
        /* best effort */
      }
    }
    broadcastStatus();
  });
  srv.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && process.platform !== 'win32') {
      // Either a stale socket file (Longhand crashed) or another Longhand owns it.
      const probe = net.connect(sock);
      probe.once('connect', () => {
        probe.destroy();
        console.warn('[automation] another Longhand instance is already serving agents');
        if (server === srv) server = null;
        broadcastStatus();
      });
      probe.once('error', () => {
        try {
          fs.unlinkSync(sock);
        } catch {
          /* already gone */
        }
        listen();
      });
      return;
    }
    console.warn('[automation] socket error:', err.message);
    if (server === srv) server = null;
    broadcastStatus();
  });
  listen();
}

function stop() {
  for (const conn of connections) conn.destroy();
  connections.clear();
  if (server) {
    const sock = socketPath(app.getPath('userData'));
    server.close();
    server = null;
    if (ownsSocket && process.platform !== 'win32') {
      try {
        fs.unlinkSync(sock);
      } catch {
        /* already removed */
      }
    }
    ownsSocket = false;
  }
  broadcastStatus();
}

function reply(conn, id, payload) {
  if (!conn.destroyed) conn.write(`${JSON.stringify({ id, ...payload })}\n`);
}

function onConnection(conn) {
  conn.setEncoding('utf8');
  conn.clientName = 'agent';
  connections.add(conn);
  let buffer = '';
  conn.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) handleMessage(conn, line);
    }
    if (buffer.length > MAX_MESSAGE) {
      reply(conn, null, { error: { message: 'Message too large.' } });
      conn.destroy();
    }
  });
  conn.on('error', () => {});
  conn.on('close', () => {
    connections.delete(conn);
    cancelFor(conn);
    broadcastStatus();
  });
  broadcastStatus();
}

function handleMessage(conn, line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return reply(conn, null, { error: { message: 'Invalid JSON.' } });
  }
  const id = message?.id ?? null;
  const method = message?.method;
  const params = message?.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
  if (typeof method !== 'string') return reply(conn, id, { error: { message: 'Missing "method".' } });

  if (method === 'hello') {
    if (typeof params.client === 'string' && params.client.trim()) conn.clientName = params.client.trim().slice(0, 80);
    broadcastStatus();
    return reply(conn, id, { result: { app: 'Longhand', version: app.getVersion(), protocol: PROTOCOL_VERSION, pid: process.pid } });
  }
  if (method === 'ping') return reply(conn, id, { result: { ok: true } });
  const timeout = Number(params.timeout_seconds) > 0 ? Math.min(Number(params.timeout_seconds), 3600) * 1000 + 15000 : DEFAULT_TIMEOUT;
  relay(method, params, { client: conn.clientName, owner: conn, timeout }).then(
    (result) => reply(conn, id, { result: result ?? null }),
    (err) => reply(conn, id, { error: { message: err.message } })
  );
}

function registerAutomationService({ onEnabled } = {}) {
  if (onEnabled) onEnabledChange = onEnabled;

  ipcMain.on('automation:ready', () => {
    rendererReady = true;
    broadcastStatus();
    flushQueue();
  });
  ipcMain.on('automation:response', (_e, requestId, payload) => {
    const p = pending.get(requestId);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(requestId);
    if (payload?.error) p.reject(new Error(payload.error.message || 'Longhand returned an error.'));
    else p.resolve(payload?.result ?? null);
  });
  ipcMain.handle('automation:status', () => status());

  app.on('will-quit', stop);
  if (isEnabled()) start();
}

module.exports = { registerAutomationService, rendererReset, isEnabled, setEnabled, relay, cancelFor, setClient };
