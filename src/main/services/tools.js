// Tools that are not npm packages of this app, installed on first use into Longhand's
// tools folder (one folder per tool and version, never anything global):
//   netcoredbg   .NET debugger (Samsung, MIT), from its GitHub release
//   js-debug     JavaScript/TypeScript debugger (Microsoft, MIT), from its GitHub release
//   debugpy      Python debugger (Microsoft, MIT), with pip --target, per Python version
//   csharp-ls    C# language server (MIT), as a dotnet tool with --tool-path
// Progress goes to the window's status bar; one install per tool at a time.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const shellEnv = require('./shell-env');

const NETCOREDBG = '3.2.0-1092';
const JS_DEBUG = '1.151.0';

const NETCOREDBG_ASSETS = {
  'darwin-arm64': 'netcoredbg-osx-arm64.zip',
  'linux-x64': 'netcoredbg-linux-amd64.tar.gz',
  'linux-arm64': 'netcoredbg-linux-arm64.tar.gz',
  'win32-x64': 'netcoredbg-win64.zip',
};

const toolsDir = () => process.env.LONGHAND_TOOLS_DIR || path.join(app.getPath('userData'), 'tools');
const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

function progress(message) {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('tools:progress', message);
}

/** Run a command; resolves with its output, rejects with the last lines of it. */
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (err) => reject(err.code === 'ENOENT' ? new Error(`${command} was not found on the PATH`) : err));
    child.on('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`${command} ${args[0] || ''} failed:\n${output.trim().split('\n').slice(-8).join('\n')}`))));
  });
}

async function download(url, file, label) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(file);
  let received = 0;
  let shown = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    const percent = total ? Math.floor((received / total) * 100) : 0;
    if (percent >= shown + 10) {
      shown = percent;
      progress(`Downloading ${label}… ${percent}%`);
    }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
}

async function extract(archive, into) {
  await fsp.mkdir(into, { recursive: true });
  if (archive.endsWith('.zip')) {
    if (process.platform === 'win32') await run('tar', ['-xf', archive, '-C', into]);
    else await run('unzip', ['-q', '-o', archive, '-x', '__MACOSX/*', '-d', into]);
  } else await run('tar', ['-xzf', archive, '-C', into]);
}

const installed = (dir) => fs.existsSync(path.join(dir, '.installed'));
const markInstalled = (dir) => fsp.writeFile(path.join(dir, '.installed'), new Date().toISOString());

async function fromRelease({ name, version, url, archive, label }) {
  const dir = path.join(toolsDir(), name, version);
  if (installed(dir)) return dir;
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, archive);
  progress(`Downloading ${label}…`);
  await download(url, file, label);
  progress(`Installing ${label}…`);
  await extract(file, dir);
  await fsp.rm(file, { force: true });
  await markInstalled(dir);
  return dir;
}

/** The Python to use: the project's virtual environment, else python3 (python on Windows). */
function pythonFor(root) {
  const venvs = ['.venv', 'venv', 'env'];
  for (const venv of venvs) {
    if (!root) break;
    const candidate = process.platform === 'win32' ? path.join(root, venv, 'Scripts', 'python.exe') : path.join(root, venv, 'bin', 'python');
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

const INSTALLERS = {
  async netcoredbg() {
    const asset = NETCOREDBG_ASSETS[`${process.platform}-${process.arch}`];
    if (!asset) throw new Error(`netcoredbg has no build for ${process.platform}-${process.arch}.`);
    const dir = await fromRelease({
      name: 'netcoredbg',
      version: NETCOREDBG,
      url: `https://github.com/Samsung/netcoredbg/releases/download/${NETCOREDBG}/${asset}`,
      archive: asset,
      label: `netcoredbg ${NETCOREDBG}`,
    });
    const bin = path.join(dir, 'netcoredbg', exe('netcoredbg'));
    if (process.platform !== 'win32') await fsp.chmod(bin, 0o755);
    return bin;
  },

  async 'js-debug'() {
    const asset = `js-debug-dap-v${JS_DEBUG}.tar.gz`;
    const dir = await fromRelease({
      name: 'js-debug',
      version: JS_DEBUG,
      url: `https://github.com/microsoft/vscode-js-debug/releases/download/v${JS_DEBUG}/${asset}`,
      archive: asset,
      label: `js-debug ${JS_DEBUG}`,
    });
    return path.join(dir, 'js-debug', 'src', 'dapDebugServer.js');
  },

  /** Returns the folder to put on PYTHONPATH for `python -m debugpy.adapter`. */
  async debugpy({ python }) {
    const version = (await run(python, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'])).trim();
    const dir = path.join(toolsDir(), 'debugpy', `py${version}`);
    if (installed(dir)) return dir;
    await fsp.rm(dir, { recursive: true, force: true });
    progress(`Installing debugpy for Python ${version}…`);
    await run(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--target', dir, 'debugpy']);
    await markInstalled(dir);
    return dir;
  },

  async 'csharp-ls'() {
    const dir = path.join(toolsDir(), 'csharp-ls');
    const bin = path.join(dir, exe('csharp-ls'));
    if (installed(dir) && fs.existsSync(bin)) return bin;
    await fsp.rm(dir, { recursive: true, force: true });
    progress('Installing the C# language server (csharp-ls)…');
    await run('dotnet', ['tool', 'install', 'csharp-ls', '--tool-path', dir]);
    await markInstalled(dir);
    return bin;
  },
};

const pending = new Map();

/** Install `name` if needed; resolves with its path (or debugpy's PYTHONPATH folder). */
async function ensure(name, options = {}) {
  await shellEnv.ready;
  const key = `${name}:${options.python || ''}`;
  if (!pending.has(key)) {
    const job = INSTALLERS[name](options).finally(() => {
      pending.delete(key);
      progress(null);
    });
    pending.set(key, job);
  }
  return pending.get(key);
}

module.exports = { ensure, pythonFor, toolsDir, run };
