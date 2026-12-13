// Language servers (main process). One server process per kind and workspace folder,
// started on demand, speaking LSP over stdio. The renderer runs the client side
// (@codemirror/lsp-client) and exchanges the JSON messages over IPC. Server-to-client
// requests that need no UI (configuration, capability registration, progress tokens,
// workspace folders) are answered here; everything else goes to the renderer.
//
// The JavaScript servers ship with the app and run on Electron's own Node; csharp-ls is
// installed on first use (see tools.js) and needs the .NET SDK.
const { app, ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { frame, FrameReader } = require('./framing');
const tools = require('./tools');
const shellEnv = require('./shell-env');

/** Path of an npm package's bin script (outside the asar archive in the packaged app). */
function packageBin(pkg, name) {
  const dir = path.join(app.getAppPath(), 'node_modules', pkg);
  const { bin } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const rel = typeof bin === 'string' ? bin : bin[name];
  return path.join(dir, rel).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

const onElectronNode = (script, ...args) => ({ command: process.execPath, args: [script, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } });

const SERVERS = {
  typescript: {
    label: 'TypeScript',
    spawn: () => onElectronNode(packageBin('typescript-language-server', 'typescript-language-server'), '--stdio'),
    // The project's own TypeScript wins; otherwise the server finds the bundled one (6.x,
    // the last release with tsserver.js) next to itself.
    initializationOptions: () => ({
      preferences: { includeCompletionsForModuleExports: true, includeCompletionsForImportStatements: true },
    }),
  },
  python: {
    label: 'Python (Pyright)',
    spawn: () => onElectronNode(packageBin('pyright', 'pyright-langserver'), '--stdio'),
    settings: (root) => ({ python: { pythonPath: tools.pythonFor(root), analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true } } }),
  },
  yaml: {
    label: 'YAML',
    spawn: () => onElectronNode(packageBin('yaml-language-server', 'yaml-language-server'), '--stdio'),
    // SchemaStore gives docker-compose, GitHub workflows, Kubernetes... their schemas.
    settings: () => ({ yaml: { validate: true, hover: true, completion: true, format: { enable: true }, schemaStore: { enable: true }, keyOrdering: false } }),
  },
  dockerfile: {
    label: 'Dockerfile',
    spawn: () => onElectronNode(packageBin('dockerfile-language-server-nodejs', 'docker-langserver'), '--stdio'),
  },
  csharp: {
    label: 'C# (csharp-ls)',
    // Roll forward: csharp-ls targets an older .NET than the newest SDK a machine may have.
    spawn: async () => ({ command: await tools.ensure('csharp-ls'), args: [], env: { DOTNET_ROLL_FORWARD: 'Major' } }),
  },
};

let nextId = 1;
const servers = new Map(); // id -> server
const LOG_LINES = 300;

function section(settings, name) {
  if (!name) return settings;
  return name.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), settings) ?? null;
}

class Server {
  constructor(kind, root, owner) {
    this.id = nextId++;
    this.kind = kind;
    this.root = root;
    this.owner = owner;
    this.spec = SERVERS[kind];
    this.log = [];
    this.state = 'starting';
    this.reader = new FrameReader();
  }

  addLog(text) {
    for (const line of String(text).split('\n')) if (line.trim()) this.log.push(line);
    if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
  }

  async start() {
    await shellEnv.ready;
    const { command, args, env } = await this.spec.spawn(this.root);
    this.proc = spawn(command, args, { cwd: this.root || undefined, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.on('error', (err) => this.exit(null, err.message));
    this.proc.on('exit', (code) => this.exit(code));
    this.proc.stdin.on('error', () => {});
    this.proc.stderr.on('data', (d) => this.addLog(d));
    this.proc.stdout.on('data', (chunk) => {
      for (const message of this.reader.push(chunk)) this.fromServer(message);
    });
    this.state = 'running';
  }

  send(json) {
    if (this.state !== 'running') return;
    this.proc.stdin.write(frame(json));
  }

  toRenderer(channel, ...args) {
    if (!this.owner.isDestroyed()) this.owner.send(channel, this.id, ...args);
  }

  /** Answer the requests that need no UI; pass everything else to the renderer. */
  fromServer(json) {
    let message;
    try {
      message = JSON.parse(json);
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      const result = this.answer(message);
      if (result !== undefined) {
        this.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        return;
      }
    }
    if (message.method === 'window/logMessage') this.addLog(message.params?.message || '');
    this.toRenderer('lsp:message', json);
  }

  answer({ method, params }) {
    const settings = this.spec.settings?.(this.root) || {};
    switch (method) {
      case 'workspace/configuration':
        return (params?.items || []).map((item) => section(settings, item.section));
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/workDoneProgress/create':
        return null;
      case 'workspace/workspaceFolders':
        return this.root ? [{ uri: pathToFileURL(this.root).href, name: path.basename(this.root) }] : null;
      default:
        return undefined;
    }
  }

  /** Messages from the client; after `initialized`, push the settings. */
  fromClient(json) {
    this.send(json);
    if (this.spec.settings && /"method"\s*:\s*"initialized"/.test(json)) {
      this.send(JSON.stringify({ jsonrpc: '2.0', method: 'workspace/didChangeConfiguration', params: { settings: this.spec.settings(this.root) } }));
    }
  }

  exit(code, error) {
    this.onExit?.();
    if (this.state === 'exited') return;
    this.state = 'exited';
    if (error) this.addLog(error);
    servers.delete(this.id);
    this.toRenderer('lsp:exit', { code, log: this.log.slice(-20).join('\n') });
  }

  stop() {
    this.onExit?.();
    if (this.state !== 'running') return;
    this.state = 'exited';
    servers.delete(this.id);
    try {
      this.proc.kill();
    } catch {
      /* already gone */
    }
  }
}

function registerLspService() {
  ipcMain.handle('lsp:start', async (event, { kind, root }) => {
    if (!SERVERS[kind]) throw new Error(`No language server for "${kind}".`);
    const server = new Server(kind, root, event.sender);
    servers.set(server.id, server);
    try {
      await server.start();
    } catch (err) {
      servers.delete(server.id);
      throw new Error(`${server.spec.label} language server could not start: ${err.message}`);
    }
    const onDestroyed = () => server.stop();
    event.sender.once('destroyed', onDestroyed);
    server.onExit = () => event.sender.removeListener('destroyed', onDestroyed);
    return { id: server.id, label: server.spec.label, initializationOptions: server.spec.initializationOptions?.() ?? null };
  });
  ipcMain.on('lsp:send', (_e, id, json) => servers.get(id)?.fromClient(json));
  ipcMain.on('lsp:stop', (_e, id) => servers.get(id)?.stop());
  ipcMain.handle('lsp:status', () =>
    [...servers.values()].map((s) => ({ id: s.id, kind: s.kind, label: s.spec.label, root: s.root, state: s.state, log: s.log.slice(-40) }))
  );
  app.on('will-quit', () => [...servers.values()].forEach((s) => s.stop()));
}

module.exports = { registerLspService };
