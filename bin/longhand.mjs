#!/usr/bin/env node
// longhand: Longhand's command line and MCP server.
//
// Longhand has no AI inside. Agents work it from the outside, with the same actions a person
// has: read and edit files through the editor, browse the folder tree, run commands in the
// terminal and read it, comment on and highlight lines, open diffs, debug.
//
//   longhand mcp                 MCP server on stdio:  claude mcp add longhand -- node bin/longhand.mjs mcp
//   longhand [path[:line]]       open a folder or a file
//   longhand help                every command
//
// Claude Code can also connect without this file, through its IDE integration (/ide).
// Both talk to the running app (src/main/services/automation.js), starting Longhand from this
// checkout when it isn't running. No dependencies.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { socketPath, PROTOCOL_VERSION } = require('../src/shared/automation.js');
const { TOOLS, PATH_KEYS } = require('../src/shared/tools.js');
const VERSION = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- connection to the app ---------------------------------------------------------

class Client {
  constructor(name) {
    this.name = name;
    this.socket = null;
    this.connecting = null;
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = '';
  }

  open() {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath());
      let connected = false;
      socket.setEncoding('utf8');
      socket.on('connect', () => {
        connected = true;
        this.socket = socket;
        resolve();
      });
      socket.on('error', (err) => {
        if (!connected) reject(err);
      });
      socket.on('data', (chunk) => this.onData(chunk));
      socket.on('close', () => {
        if (this.socket === socket) this.socket = null;
        for (const p of this.pending.values()) p.reject(new Error('The connection to Longhand closed (was it quit or reloaded?).'));
        this.pending.clear();
      });
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const p = this.pending.get(message.id);
      if (!p) continue;
      this.pending.delete(message.id);
      if (message.error) p.reject(new Error(message.error.message || 'Longhand returned an error.'));
      else p.resolve(message.result);
    }
  }

  request(method, params = {}) {
    if (!this.socket) return Promise.reject(new Error('Not connected to Longhand.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async connect() {
    if (this.socket) return;
    this.connecting ??= this.establish().finally(() => (this.connecting = null));
    return this.connecting;
  }

  async establish() {
    try {
      await this.open();
    } catch (err) {
      if (process.env.LONGHAND_NO_LAUNCH) {
        throw new Error(`Longhand is not running, or not accepting agents (${err.code || err.message}). Start it, or turn on Agent > Allow Agent Connections.`);
      }
      launchApp();
      const deadline = Date.now() + 30000;
      for (;;) {
        await sleep(300);
        try {
          await this.open();
          break;
        } catch {
          if (Date.now() > deadline) throw new Error('Started Longhand but could not connect to it. If it is open, check Agent > Allow Agent Connections.');
        }
      }
    }
    await this.request('hello', { client: this.name, protocol: PROTOCOL_VERSION });
  }

  async call(method, params) {
    await this.connect();
    return this.request(method, params);
  }

  close() {
    this.socket?.end();
  }
}

function electronBinary() {
  try {
    const binary = require(path.join(repoRoot, 'node_modules', 'electron'));
    return typeof binary === 'string' && fs.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(full) : fs.statSync(full).mtimeMs);
  }
  return newest;
}

function buildIfStale() {
  const bundle = path.join(repoRoot, 'out', 'renderer', 'workbench.js');
  const built = fs.existsSync(bundle) ? fs.statSync(bundle).mtimeMs : 0;
  if (built && newestMtime(path.join(repoRoot, 'src', 'renderer')) <= built) return;
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'build.mjs')], { cwd: repoRoot, stdio: 'ignore' });
  if (result.status !== 0) throw new Error(`Building Longhand failed; run "npm run build" in ${repoRoot}.`);
}

/** Start Longhand from this checkout (or the installed app), detached from this process. */
function launchApp() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = electronBinary();
  if (electron) {
    buildIfStale();
    spawn(electron, [repoRoot], { cwd: repoRoot, detached: true, stdio: 'ignore', env }).unref();
    return;
  }
  // Inside an installed app (this file in Longhand.app/Contents/Resources/app.asar.unpacked/bin): open that app.
  const bundle = /^(.*\.app)[\\/]Contents[\\/]Resources[\\/]app\.asar\.unpacked$/.exec(repoRoot)?.[1];
  if (process.platform === 'darwin' && (bundle || fs.existsSync('/Applications/Longhand.app'))) {
    spawn('open', bundle ? [bundle] : ['-a', 'Longhand'], { detached: true, stdio: 'ignore', env }).unref();
    return;
  }
  // Windows and Linux: this is the installed app's own binary, run as Node (ELECTRON_RUN_AS_NODE).
  if (process.versions.electron && /app\.asar\.unpacked$/.test(repoRoot)) {
    spawn(process.execPath, [], { detached: true, stdio: 'ignore', env }).unref();
    return;
  }
  throw new Error(`Longhand is not running and cannot be started from ${repoRoot} (run "npm install" there, or open Longhand yourself).`);
}

/** A path with symlinks resolved (for a file that doesn't exist yet: its folder's). */
function realpath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p));
    } catch {
      return p;
    }
  }
}

/** Relative paths are relative to the caller's directory; the app gets real absolute paths. */
function absolutize(params, cwd) {
  const abs = (p) => {
    if (typeof p !== 'string' || !p.trim()) return p;
    const expanded = p.trim().replace(/^~(?=$|[\\/])/, os.homedir());
    return realpath(path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded));
  };
  const out = { ...params };
  for (const key of PATH_KEYS) if (typeof out[key] === 'string') out[key] = abs(out[key]);
  for (const key of ['annotations', 'highlights']) {
    if (Array.isArray(out[key])) out[key] = out[key].map((a) => (a && typeof a === 'object' ? { ...a, path: abs(a.path) } : a));
  }
  return out;
}

// --- MCP server ------------------------------------------------------------------------

const INSTRUCTIONS = `Longhand is the code editor the user is looking at: a lightweight editor with the folder tree on the left and terminals at the bottom. It has no AI of its own; these tools let you do what the user does in it, so they can follow along:
- see what they have open and selected (get_state), browse and read files as the editor has them (list_files, read_file), open files at lines (open_file);
- edit through the editor (edit_file: undoable, unsaved unless save is true), create, rename or trash files;
- run commands in a terminal of the bottom panel and read it (run_in_terminal, read_terminal, send_to_terminal); git and other heavy work happen there;
- comment on and highlight lines to explain code (annotate, highlight), and read the user's own comments and replies (get_comments);
- open diffs: a file against a git version (show_diff) or everything that changed (show_changes);
- check problems from the language servers (get_diagnostics) and navigate code (code_navigation);
- try APIs with the requests of .http/.rest files (httpyac): list them (http_requests), send one or all, on screen for the user or not (http_send), read what the HTTP panel shows (http_responses), get a request as cURL (http_curl);
- run or debug (run with debug=true), attach to processes started in the terminal (list_processes, debug_attach), set breakpoints, step and inspect (debug_breakpoints, debug_control, debug_state, debug_evaluate);
- look at databases (PostgreSQL, SQL Server, SQLite, Redis: the user's saved connections and those of the folder's docker-compose file or SQLite files): list them (db_connections, db_databases, db_tables, db_describe), run SQL (db_query, on screen with show=true), read the query results the user sees (db_results), and show the user a table's rows, schema or edit grid, a query, a row or a JSON value (db_show); for Redis, its keys (redis_keys), a key by type (redis_read) and commands (redis_command).
Relative paths are resolved against your working directory.`;
const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

async function runMcp() {
  const client = new Client('agent (MCP)');
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  async function handle(message) {
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;
    const respond = (result) => isRequest && send({ id, result });
    const fail = (code, text) => isRequest && send({ id, error: { code, message: text } });

    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        if (params?.clientInfo?.name) client.name = `${params.clientInfo.name} (MCP)`;
        return respond({
          protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'longhand', title: 'Longhand', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return respond({});
      case 'tools/list':
        return respond({ tools: TOOLS });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
        const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        // Long waits report progress, so clients that reset their timeout on progress keep waiting.
        const progressToken = params._meta?.progressToken;
        let ticker = null;
        if (progressToken !== undefined && (args.wait_seconds > 10 || tool.name === 'run')) {
          let progress = 0;
          ticker = setInterval(() => send({ method: 'notifications/progress', params: { progressToken, progress: ++progress, message: 'Working in Longhand…' } }), 10000);
        }
        try {
          const result = await client.call(tool.name, absolutize(args, process.cwd()));
          return respond({ content: [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }] });
        } catch (err) {
          return respond({ content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
        } finally {
          clearInterval(ticker);
        }
      }
      default:
        if (method?.startsWith('notifications/')) return undefined;
        return fail(-32601, `Method not found: ${method}`);
    }
  }

  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } });
    }
    handle(message).catch((err) => process.stderr.write(`[longhand mcp] ${err.stack || err}\n`));
  });
  lines.on('close', () => {
    client.close();
    process.exit(0);
  });
}

// --- command line -------------------------------------------------------------------------

const USAGE = `longhand ${VERSION}: drive the Longhand editor from the command line.

Usage:
  longhand [path[:line[-end]]]        open a folder or a file (default: this folder)
  longhand open <path[:line[-end]]>
  longhand state                      what the user has open and selected
  longhand diff <path> [--ref REF]    compare a file with a git version (default HEAD)
  longhand changes [--base REF]       show everything that changed, as git diff
  longhand run [--debug] [--config NAME]
  longhand call <tool> [json]         any tool (json from the argument or stdin)
  longhand tools                      list the tools
  longhand mcp                        run the MCP server on stdio
  longhand setup                      how to connect Claude Code

Relative paths are relative to this directory.`;

function setupText() {
  const script = path.join(repoRoot, 'bin', 'longhand.mjs');
  // The Node running this file, by its full path (Claude Desktop starts servers without the shell's PATH); the app's own
  // binary runs it as Node with ELECTRON_RUN_AS_NODE.
  const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
  const envFlags = Object.entries(env).map(([k, v]) => ` -e ${k}=${v}`).join('');
  const desktop = JSON.stringify({ mcpServers: { longhand: { command: process.execPath, args: [script, 'mcp'], ...(envFlags ? { env } : {}) } } }, null, 2);
  return `Three ways to connect an agent to Longhand (Agent → Connect Claude Code or Claude Desktop… in the app does each for you):

1. Claude Code in Longhand's terminal (/ide): run \`claude\` in a terminal in Longhand and it connects
   by itself, or run \`claude\` in a folder Longhand has open and type /ide.

2. Claude Code in every project (MCP), once:

     claude mcp add --scope user longhand${envFlags} -- "${process.execPath}" "${script}" mcp

3. Claude Desktop: add this to its claude_desktop_config.json (Settings → Developer → Edit Config),
   then quit and reopen Claude Desktop:

${desktop.replace(/^/gm, '     ')}`;
}

const BOOLEAN_FLAGS = new Set(['help', 'no-focus', 'debug']);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split(/=(.*)/s);
      if (inline !== undefined) flags[name] = inline;
      else if (BOOLEAN_FLAGS.has(name) || i + 1 >= argv.length) flags[name] = true;
      else flags[name] = argv[++i];
    } else positional.push(arg);
  }
  return { positional, flags };
}

/** "src/app.ts:12-20" -> { path, line, endLine } */
function location(arg) {
  const match = /^(.*?):(\d+)(?:-(\d+))?$/.exec(arg);
  if (!match || !match[1]) return { path: arg };
  return { path: match[1], line: Number(match[2]), ...(match[3] && { endLine: Number(match[3]) }) };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function runCli(argv) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  const focus = !flags['no-focus'];
  const known = new Set(['open', 'state', 'diff', 'changes', 'run', 'call']);

  let method;
  let params;
  if (command === undefined || !known.has(command)) {
    method = 'open_file';
    params = { ...location(command ?? '.'), focus };
  } else if (command === 'open') {
    if (!positional[0]) throw new Error('Usage: longhand open <path[:line[-end]]>');
    method = 'open_file';
    params = { ...location(positional[0]), focus };
  } else if (command === 'state') {
    method = 'get_state';
    params = {};
  } else if (command === 'diff') {
    if (!positional[0]) throw new Error('Usage: longhand diff <path> [--ref REF]');
    method = 'show_diff';
    params = { path: positional[0], ...(typeof flags.ref === 'string' && { ref: flags.ref }) };
  } else if (command === 'changes') {
    method = 'show_changes';
    params = { repo: '.', ...(typeof flags.base === 'string' && { base: flags.base }) };
  } else if (command === 'run') {
    method = 'run';
    params = { debug: !!flags.debug, ...(typeof flags.config === 'string' && { configuration: flags.config }) };
  } else if (command === 'call') {
    if (!positional[0]) throw new Error('Usage: longhand call <tool> [json]');
    method = positional[0];
    const json = positional[1] ?? (process.stdin.isTTY ? '{}' : await readStdin());
    params = JSON.parse(json || '{}');
  }

  const client = new Client('longhand CLI');
  try {
    const result = await client.call(method, absolutize(params, process.cwd()));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    client.close();
  }
}

const argv = process.argv.slice(2);
if (argv[0] === 'mcp') {
  runMcp();
} else if (argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
  console.log(USAGE);
} else if (argv[0] === 'setup') {
  console.log(setupText());
} else if (argv[0] === 'tools') {
  for (const tool of TOOLS) console.log(`${tool.name.padEnd(20)} ${tool.title}`);
} else {
  runCli(argv).catch((err) => {
    process.stderr.write(`longhand: ${err.message}\n`);
    process.exit(1);
  });
}
