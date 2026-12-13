// Claude Code IDE integration (`/ide`). As other IDEs do, Longhand runs
// a WebSocket server on 127.0.0.1 that speaks MCP, and writes a lock file in
// ~/.claude/ide/<port>.lock with its workspace folders and an auth token. `claude` started in
// a folder Longhand has open lists it in /ide; started in Longhand's terminal (where
// CLAUDE_CODE_SSE_PORT is set) it connects by itself. Claude Code calls the standard IDE tools
// (openFile, openDiff, getDiagnostics...) and receives the user's selection as it changes.
// Of an IDE's tools, Claude Code passes the model only getDiagnostics and executeCode. Longhand
// has no notebooks, so its executeCode runs Longhand's own tools (src/shared/tools.js, those of
// the MCP server): over /ide alone, Claude can use the databases, HTTP requests, terminals and
// the debugger too. They are also listed by name, for clients that pass them on.
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');
const automation = require('./automation');
const { TOOLS } = require('../../shared/tools');

// The tools Claude Code expects from an IDE (its IDE protocol).
const IDE_TOOLS = [
  {
    name: 'openFile',
    description: 'Open a file in the editor and optionally select a range of text',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the file to open' },
        preview: { type: 'boolean', default: false },
        startText: { type: 'string', description: 'Text pattern to find the selection start' },
        endText: { type: 'string', description: 'Text pattern to find the selection end' },
        selectToEndOfLine: { type: 'boolean', default: false },
        makeFrontmost: { type: 'boolean', default: true },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'openDiff',
    description: 'Open a git diff for the file',
    inputSchema: {
      type: 'object',
      properties: {
        old_file_path: { type: 'string', description: 'Path to the file to show the diff for. If not provided, uses active editor.' },
        new_file_path: { type: 'string', description: 'Path to the file to show the diff for. If not provided, uses active editor.' },
        new_file_contents: { type: 'string', description: 'Contents of the new file. If not provided then the current file contents of new_file_path will be used.' },
        tab_name: { type: 'string', description: 'Name of the diff tab.' },
      },
      required: ['old_file_path', 'new_file_path', 'new_file_contents', 'tab_name'],
    },
  },
  { name: 'getCurrentSelection', description: 'Get the current text selection in the active editor', inputSchema: { type: 'object', properties: {} } },
  { name: 'getLatestSelection', description: 'Get the most recent text selection (even if not in the active editor)', inputSchema: { type: 'object', properties: {} } },
  { name: 'getOpenEditors', description: 'Get information about currently open editors', inputSchema: { type: 'object', properties: {} } },
  { name: 'getWorkspaceFolders', description: 'Get all workspace folders currently open in the IDE', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'getDiagnostics',
    description: 'Get language diagnostics from the editor',
    inputSchema: { type: 'object', properties: { uri: { type: 'string', description: 'Optional file URI to get diagnostics for. If not provided, gets diagnostics for all files.' } } },
  },
  {
    name: 'checkDocumentDirty',
    description: 'Check if a document has unsaved changes (is dirty)',
    inputSchema: { type: 'object', properties: { filePath: { type: 'string' } }, required: ['filePath'] },
  },
  {
    name: 'saveDocument',
    description: 'Save a document with unsaved changes',
    inputSchema: { type: 'object', properties: { filePath: { type: 'string' } }, required: ['filePath'] },
  },
  { name: 'close_tab', description: 'Close a tab by name', inputSchema: { type: 'object', properties: { tab_name: { type: 'string' } }, required: ['tab_name'] } },
  { name: 'closeAllDiffTabs', description: 'Close all diff tabs in the editor', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'executeCode',
    description:
      'Run Longhand\'s own tools, the same as its MCP server\'s: databases (PostgreSQL, SQL Server, SQLite), HTTP requests, terminals, run and debug, comments and highlights on code, diffs, files. They act on screen, so the user sees what you do. Longhand has no notebooks: "code" is JSON naming a tool and its arguments, {"tool": "<name>", "arguments": {...}}, or a list of those to run in order. {"tool": "help"} lists the tools with what they do, {"tool": "help", "arguments": {"name": "<tool>"}} gives one tool\'s arguments. ' +
      `Tools: ${TOOLS.map((t) => t.name).join(', ')}. ` +
      'Examples: {"tool": "db_connections"}; {"tool": "db_show", "arguments": {"connection": "app.db", "table": "users", "row": 0, "column": "profile"}}; {"tool": "db_query", "arguments": {"connection": "postgres", "sql": "SELECT count(*) FROM orders"}}; {"tool": "http_send", "arguments": {"path": "api.http", "all": true}}.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'JSON: {"tool": "<name>", "arguments": {...}}, or a list of them.' } },
      required: ['code'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
];
const IDE_NAMES = new Set(IDE_TOOLS.map((t) => t.name));

// What the model reads about this connection (MCP server instructions): executeCode is easy to
// miss, since its name says nothing of what Longhand does with it.
const INSTRUCTIONS = `Longhand is the code editor the user is looking at. Besides the selection, diagnostics and diffs, it gives you its own tools through mcp__ide__executeCode: Longhand has no notebooks, so there "code" is JSON naming a Longhand tool, {"tool": "<name>", "arguments": {...}} ({"tool": "help"} lists them). They act on screen, the way the user works in Longhand, so use them to show the user things and to do what they ask in Longhand:
- databases (PostgreSQL, SQL Server, SQLite, Redis: the user's saved connections and those of the folder's docker-compose file or SQLite files): db_connections, db_tables, db_describe, db_query (show: true runs it in a query tab), db_results (what the user's query tab shows), db_show (a table's rows, schema or edit grid, a query, a row or a JSON value, a Redis key); Redis: redis_keys, redis_read, redis_command;
- HTTP requests of .http/.rest files (http_requests, http_send, http_responses, http_curl);
- terminals (run_in_terminal, read_terminal), run and debug (run, debug_attach, debug_breakpoints, debug_control, debug_state, debug_evaluate);
- explaining code (annotate, highlight, get_comments), diffs (show_diff, show_changes), files (open_file, read_file, edit_file), get_state.`;
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

let wss = null;
let port = null;
let token = null;
let lockFile = null;
let folders = [];
let lastSelection = null; // sent to Claude Code as soon as it connects
const clients = new Set();

const lockDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'ide');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Lock files left by a Longhand that crashed. */
function removeStaleLocks() {
  let names = [];
  try {
    names = fs.readdirSync(lockDir()).filter((n) => n.endsWith('.lock'));
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(lockDir(), name);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.ideName === 'Longhand' && !alive(data.pid)) fs.unlinkSync(file);
    } catch {
      /* not ours or unreadable */
    }
  }
}

function writeLock() {
  if (!port) return;
  try {
    fs.mkdirSync(lockDir(), { recursive: true });
    lockFile = path.join(lockDir(), `${port}.lock`);
    const data = { pid: process.pid, workspaceFolders: folders, ideName: 'Longhand', transport: 'ws', runningInWindows: process.platform === 'win32', authToken: token };
    fs.writeFileSync(lockFile, JSON.stringify(data), { mode: 0o600 });
  } catch (err) {
    console.warn('[ide] could not write the lock file:', err.message);
  }
}

function removeLock() {
  if (!lockFile) return;
  try {
    fs.unlinkSync(lockFile);
  } catch {
    /* already gone */
  }
  lockFile = null;
}

function listen(candidate) {
  return new Promise((resolve, reject) => {
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: candidate,
      maxPayload: 64 * 1024 * 1024,
      verifyClient: ({ req }) => req.headers['x-claude-code-ide-authorization'] === token,
    });
    server.once('listening', () => {
      server.on('error', (err) => console.warn('[ide] server error:', err.message));
      resolve(server);
    });
    server.once('error', reject);
    server.on('connection', onConnection);
  });
}

async function start() {
  if (wss) return;
  removeStaleLocks();
  token = crypto.randomBytes(16).toString('hex');
  for (let attempt = 0; attempt < 30 && !wss; attempt++) {
    const candidate = 10000 + crypto.randomInt(55536);
    try {
      wss = await listen(candidate);
      port = candidate;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') {
        console.warn('[ide] could not start:', err.message);
        return;
      }
    }
  }
  writeLock();
}

function stop() {
  removeLock();
  for (const client of clients) client.ws.terminate();
  clients.clear();
  wss?.close();
  wss = null;
  port = null;
}

function send(ws, message) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
}

function broadcast(method, params) {
  for (const client of clients) send(client.ws, { method, params });
}

function onConnection(ws) {
  const client = { ws, key: Symbol('ide-client'), name: 'Claude Code' };
  clients.add(client);
  automation.setClient(client.key, 'Claude Code (/ide)');
  ws.on('message', (data) => handle(client, data.toString()));
  ws.on('error', () => {});
  ws.on('close', () => {
    clients.delete(client);
    automation.setClient(client.key, null);
    automation.cancelFor(client);
  });
}

/** Tell a new client what the user has selected (Claude Code shows it next to its prompt). */
function greet(client) {
  if (client.greeted) return;
  client.greeted = true;
  if (lastSelection) setTimeout(() => send(client.ws, { method: 'selection_changed', params: lastSelection }), 200);
}

function timeoutFor(name, args) {
  if (name === 'openDiff') return Infinity; // waits for the user's decision
  const wait = Number(args?.wait_seconds);
  return wait > 0 ? (Math.min(wait, 600) + 30) * 1000 : undefined;
}

const errorContent = (message) => ({ content: [{ type: 'text', text: `Error: ${message}` }], isError: true });

/** {"tool": "help"}: the tools (or one tool's arguments), for executeCode. */
function help(name) {
  if (name) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return { error: `Unknown tool "${name}".`, tools: TOOLS.map((t) => t.name) };
    return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
  }
  return {
    usage: '{"tool": "<name>", "arguments": {...}}, or a list of them',
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description.split(/(?<=\.)\s/)[0] })),
  };
}

/** executeCode: run Longhand tools named in JSON (see the tool's description). */
async function executeCode(client, code) {
  let calls;
  try {
    calls = code !== null && typeof code === 'object' ? code : JSON.parse(String(code ?? '').trim());
  } catch {
    return errorContent('Longhand runs its own tools here, not Python: "code" is JSON such as {"tool": "get_state"} or {"tool": "db_show", "arguments": {"connection": "...", "table": "..."}}. {"tool": "help"} lists the tools.');
  }
  const single = !Array.isArray(calls);
  const list = single ? [calls] : calls;
  const toolOf = (call) => (call && typeof call === 'object' ? call.tool ?? call.name : undefined);
  if (!list.length || list.some((call) => typeof toolOf(call) !== 'string')) return errorContent('Each call is {"tool": "<name>", "arguments": {...}}. {"tool": "help"} lists the tools.');
  const results = [];
  for (const call of list) {
    const tool = toolOf(call);
    const args = call.arguments ?? call.args ?? call.params ?? {};
    if (tool === 'help') {
      results.push(help(args.name ?? args.tool));
      continue;
    }
    try {
      if (!TOOL_NAMES.has(tool)) throw new Error(`Unknown tool "${tool}". {"tool": "help"} lists them.`);
      results.push((await automation.relay(tool, args, { client: 'Claude Code', owner: client, timeout: timeoutFor(tool, args) })) ?? null);
    } catch (err) {
      if (single) return errorContent(err.message);
      results.push({ tool, error: err.message }); // the calls after it do not run
      break;
    }
  }
  return { content: [{ type: 'text', text: JSON.stringify(single ? results[0] : results, null, 2) }] };
}

async function callTool(client, name, args) {
  if (name === 'executeCode') return executeCode(client, args.code);
  if (IDE_NAMES.has(name)) {
    // These return MCP content as Claude Code expects it (e.g. FILE_SAVED + the text).
    return automation.relay(`ide.${name}`, args, { client: 'Claude Code', owner: client, timeout: timeoutFor(name, args) });
  }
  if (TOOL_NAMES.has(name)) {
    const result = await automation.relay(name, args, { client: 'Claude Code', owner: client, timeout: timeoutFor(name, args) });
    return { content: [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }] };
  }
  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
}

function handle(client, text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  const { id, method, params } = message || {};
  if (typeof method !== 'string') return; // a response: we send no requests
  const isRequest = id !== undefined && id !== null;
  const reply = (result) => isRequest && send(client.ws, { id, result });
  const fail = (code, msg) => isRequest && send(client.ws, { id, error: { code, message: msg } });

  switch (method) {
    case 'initialize':
      if (params?.clientInfo?.name) client.name = params.clientInfo.name;
      return reply({
        protocolVersion: params?.protocolVersion || '2025-03-26',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'longhand', title: 'Longhand', version: app.getVersion() },
        instructions: INSTRUCTIONS,
      });
    case 'ide_connected':
      client.pid = params?.pid;
      greet(client);
      return undefined;
    case 'notifications/initialized':
      greet(client);
      return undefined;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: [...IDE_TOOLS, ...TOOLS] });
    case 'prompts/list':
      return reply({ prompts: [] });
    case 'resources/list':
      return reply({ resources: [] });
    case 'tools/call':
      callTool(client, params?.name, params?.arguments || {}).then(reply, (err) =>
        err.code === -32602 ? fail(-32602, err.message) : reply({ content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true })
      );
      return undefined;
    default:
      if (method.startsWith('notifications/')) return undefined;
      return fail(-32601, `Method not found: ${method}`);
  }
}

/** Environment for Longhand's terminals: `claude` started there connects by itself. */
function terminalEnv() {
  return port ? { CLAUDE_CODE_SSE_PORT: String(port), ENABLE_IDE_INTEGRATION: 'true' } : {};
}

function registerIdeService() {
  // The renderer reports the open folder and the user's selection.
  ipcMain.on('ide:folders', (_e, list) => {
    folders = Array.isArray(list) ? list.filter((f) => typeof f === 'string') : [];
    writeLock();
  });
  ipcMain.on('ide:notify', (_e, method, params) => {
    if (method === 'selection_changed') lastSelection = params;
    if (method === 'selection_changed' || method === 'at_mentioned') broadcast(method, params);
  });
  ipcMain.handle('ide:status', () => ({ port, connected: clients.size, lockFile }));
  app.on('will-quit', stop);
  if (automation.isEnabled()) start();
}

module.exports = { registerIdeService, start, stop, terminalEnv };
