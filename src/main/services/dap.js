// Debug adapters (main process). netcoredbg and debugpy speak the Debug Adapter Protocol
// over stdio; js-debug runs as a DAP server on a local port, and every debug target (the
// program, its child processes) gets its own TCP connection to it. The renderer runs the
// client side (src/renderer/debug/) and exchanges JSON messages over IPC: this file starts
// processes and moves bytes. It also lists processes (to attach) and builds .NET projects.
const { ipcMain, app } = require('electron');
const { spawn, execFile } = require('child_process');
const net = require('net');
const path = require('path');
const tools = require('./tools');
const shellEnv = require('./shell-env');
const { frame, FrameReader } = require('./framing');

let nextId = 1;
const channels = new Map(); // id -> { write, close }

function openChannel(owner, wire) {
  const id = nextId++;
  const reader = new FrameReader();
  let closed = false;
  const channel = {
    write: (json) => !closed && wire.write(frame(json)),
    close: () => {
      if (closed) return;
      closed = true;
      wire.close();
    },
  };
  channels.set(id, channel);
  wire.onData((chunk) => {
    for (const message of reader.push(chunk)) if (!owner.isDestroyed()) owner.send('dap:message', id, message);
  });
  const onDestroyed = () => channel.close();
  owner.once('destroyed', onDestroyed);
  let notified = false;
  wire.onClose((reason) => {
    if (notified) return;
    notified = true;
    closed = true;
    channels.delete(id);
    owner.removeListener('destroyed', onDestroyed);
    if (!owner.isDestroyed()) owner.send('dap:closed', id, reason || null);
  });
  return id;
}

function processWire(proc) {
  let stderr = '';
  proc.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  proc.stdin.on('error', () => {});
  return {
    write: (data) => proc.stdin.write(data),
    close: () => proc.kill(),
    onData: (fn) => proc.stdout.on('data', fn),
    onClose: (fn) => {
      proc.on('error', (err) => fn(err.message));
      proc.on('exit', (code) => fn(code ? `The debug adapter exited with code ${code}.\n${stderr.trim()}` : null));
    },
  };
}

function socketWire(socket, onClosed) {
  return {
    write: (data) => socket.write(data),
    close: () => socket.end(),
    onData: (fn) => socket.on('data', fn),
    onClose: (fn) => {
      socket.on('error', (err) => fn(err.message));
      socket.on('close', () => {
        onClosed?.();
        fn(null);
      });
    },
  };
}

function connect(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

/** Start js-debug's DAP server on a free port; resolves with { proc, port }. */
async function startJsDebugServer() {
  const script = await tools.ensure('js-debug');
  const proc = spawn(process.execPath, [script, '0', '127.0.0.1'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('js-debug did not start.'));
    }, 15000);
    proc.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /listening at [\d.]+:(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve({ proc, port: Number(match[1]) });
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const jsServers = new Map(); // port -> server process (shared by the connections of a session)

/** Start an adapter. Resolves with { id } (and { port } for js-debug). */
async function startAdapter(owner, { adapter, root, python }) {
  await shellEnv.ready;
  if (adapter === 'netcoredbg') {
    const bin = await tools.ensure('netcoredbg');
    const proc = spawn(bin, ['--interpreter=vscode'], { cwd: root || undefined, stdio: ['pipe', 'pipe', 'pipe'] });
    return { id: openChannel(owner, processWire(proc)) };
  }
  if (adapter === 'debugpy') {
    const interpreter = python || tools.pythonFor(root);
    const dir = await tools.ensure('debugpy', { python: interpreter });
    const env = { ...process.env, PYTHONPATH: [dir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
    const proc = spawn(interpreter, ['-m', 'debugpy.adapter'], { cwd: root || undefined, env, stdio: ['pipe', 'pipe', 'pipe'] });
    return { id: openChannel(owner, processWire(proc)), python: interpreter, pythonPath: dir };
  }
  if (adapter === 'js-debug') {
    const { proc, port } = await startJsDebugServer();
    jsServers.set(port, proc);
    const onDestroyed = () => proc.kill();
    owner.once('destroyed', onDestroyed);
    proc.on('exit', () => {
      jsServers.delete(port);
      owner.removeListener('destroyed', onDestroyed);
    });
    const socket = await connect(port);
    // The first connection is the session; when it ends, so does the server.
    return { id: openChannel(owner, socketWire(socket, () => proc.kill())), port };
  }
  throw new Error(`Unknown debug adapter "${adapter}".`);
}

/** Running processes, to attach a debugger to. */
function listProcesses() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'], { maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve([]);
        try {
          resolve([].concat(JSON.parse(out)).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name, command: p.CommandLine || p.Name })));
        } catch {
          resolve([]);
        }
      });
      return;
    }
    execFile('ps', ['-axww', '-o', 'pid=,ppid=,comm=,args='], { maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      const list = [];
      for (const line of out.split('\n')) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        if (pid === process.pid) continue;
        list.push({ pid, ppid: Number(match[2]), name: path.basename(match[3]), command: match[4] });
      }
      resolve(list);
    });
  });
}

/**
 * Turn on the inspector of a running Node.js process (before attaching to it by process id): SIGUSR1 (process._debugProcess on Windows) makes it listen on 9229. Resolves
 * with the port once it accepts connections.
 */
async function enableNodeInspector(pid, port = 9229) {
  if (process.platform === 'win32') process._debugProcess(pid);
  else process.kill(pid, 'SIGUSR1');
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const socket = await connect(port);
      socket.destroy();
      return port;
    } catch {
      if (Date.now() > deadline) throw new Error(`Process ${pid} did not open its inspector on port ${port}.`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

/** `dotnet build`, with its output streamed to the renderer (the Debug Console). */
function dotnetBuild(owner, { project, cwd }) {
  return new Promise((resolve) => {
    const args = ['build', project, '-c', 'Debug', '-nologo', '-v', 'minimal'];
    const proc = spawn('dotnet', args, { cwd, env: process.env });
    const send = (text) => !owner.isDestroyed() && owner.send('dap:buildOutput', String(text));
    send(`> dotnet ${args.join(' ')}\n`);
    proc.stdout.on('data', send);
    proc.stderr.on('data', send);
    proc.on('error', (err) => resolve({ code: -1, error: err.code === 'ENOENT' ? 'dotnet was not found on the PATH' : err.message }));
    proc.on('exit', (code) => resolve({ code }));
  });
}

/**
 * The output assembly (MSBuild's TargetPath) of a .NET project, or of a single .cs file
 * (.NET 10+ file-based apps). `dotnet build -getProperty` works for both; after the build
 * above it is an incremental no-op.
 */
function dotnetTargetPath({ project, cwd }) {
  return new Promise((resolve, reject) => {
    execFile('dotnet', ['build', project, '-c', 'Debug', '-nologo', '-getProperty:TargetPath'], { cwd, env: process.env, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return reject(new Error(`Could not read the output path of ${project}: ${err.message}`));
      const target = out.trim().split('\n').pop().trim();
      if (!target) return reject(new Error(`Could not read the output path of ${project}.`));
      resolve(target);
    });
  });
}

function registerDapService() {
  ipcMain.handle('dap:start', (event, options) => startAdapter(event.sender, options || {}));
  ipcMain.handle('dap:connect', async (event, { port, host }) => {
    const socket = await connect(Number(port), host || '127.0.0.1');
    return { id: openChannel(event.sender, socketWire(socket)) };
  });
  ipcMain.on('dap:send', (_e, id, json) => channels.get(id)?.write(json));
  ipcMain.on('dap:close', (_e, id) => channels.get(id)?.close());
  ipcMain.handle('proc:list', () => listProcesses());
  ipcMain.handle('proc:enableNodeInspector', (_e, pid) => enableNodeInspector(Number(pid)));
  ipcMain.handle('dotnet:build', async (event, options) => {
    await shellEnv.ready;
    return dotnetBuild(event.sender, options);
  });
  ipcMain.handle('dotnet:targetPath', async (_e, options) => {
    await shellEnv.ready;
    return dotnetTargetPath(options);
  });
  app.on('will-quit', () => {
    for (const channel of channels.values()) channel.close();
    for (const proc of jsServers.values()) proc.kill();
  });
}

module.exports = { registerDapService };
