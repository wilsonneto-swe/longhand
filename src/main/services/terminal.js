// Terminal service (main process): owns the pseudo-terminals (node-pty) and streams
// their output to the renderer, where xterm.js
// draws them.
const { ipcMain, app } = require('electron');
const os = require('os');
const fs = require('fs');
const pty = require('node-pty');
const ide = require('./ide');

let nextId = 1;
const terminals = new Map(); // id -> { proc, owner: webContents }

function defaultShell() {
  if (process.platform === 'win32') return 'powershell.exe';
  return process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
}

function shellEnv(extra = {}) {
  // ide.terminalEnv(): `claude` started in this terminal connects to Longhand (/ide).
  const env = { ...process.env, TERM_PROGRAM: 'longhand', TERM_PROGRAM_VERSION: app.getVersion(), COLORTERM: 'truecolor', ...ide.terminalEnv() };
  // A debug adapter can ask to unset variables (null values).
  for (const [key, value] of Object.entries(extra)) {
    if (value === null || value === undefined) delete env[key];
    else env[key] = String(value);
  }
  // Apps launched from Finder/Dock get no locale; without one, shells mangle UTF-8.
  if (process.platform !== 'win32' && !env.LANG) env.LANG = 'en_US.UTF-8';
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * A terminal runs the user's login shell, or (for a debugger's "run in terminal") a given
 * program with its arguments and environment.
 */
function createTerminal(owner, { cols, rows, cwd, command, args: programArgs, env }) {
  const shell = command || defaultShell();
  // On macOS, start a login shell so the user's PATH is loaded.
  const args = command ? programArgs || [] : process.platform === 'darwin' ? ['-l'] : [];
  const workingDir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();

  const proc = pty.spawn(shell, args, {
    name: 'xterm-256color',
    cols: Math.max(cols || 80, 2),
    rows: Math.max(rows || 24, 1),
    cwd: workingDir,
    env: shellEnv(env || {}),
  });

  const id = nextId++;
  const shellName = shell.split(/[\\/]/).pop().replace(/\.exe$/i, '');
  terminals.set(id, { proc, owner, shellName });

  // Batch output a little to keep IPC traffic sane
  // when a command prints a lot.
  let buffer = '';
  let scheduled = false;
  proc.onData((data) => {
    buffer += data;
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (!owner.isDestroyed()) owner.send('pty:data', id, buffer);
      buffer = '';
    }, 5);
  });

  proc.onExit(({ exitCode }) => {
    terminals.delete(id);
    // Let the last batched chunk go out before announcing the exit.
    setTimeout(() => {
      if (!owner.isDestroyed()) owner.send('pty:exit', id, exitCode);
    }, 10);
  });

  const onDestroyed = () => killTerminal(id);
  owner.once('destroyed', onDestroyed);
  proc.onExit(() => owner.removeListener('destroyed', onDestroyed));
  return { id, shell: shellName, cwd: workingDir, pid: proc.pid };
}

function killTerminal(id) {
  const t = terminals.get(id);
  if (!t) return;
  terminals.delete(id);
  try {
    t.proc.kill();
  } catch {
    /* already gone */
  }
}

function registerTerminalService() {
  ipcMain.handle('pty:create', (event, options) => createTerminal(event.sender, options || {}));
  ipcMain.on('pty:write', (_e, id, data) => terminals.get(id)?.proc.write(data));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => {
    try {
      terminals.get(id)?.proc.resize(Math.max(cols, 2), Math.max(rows, 1));
    } catch {
      /* the process may have just exited */
    }
  });
  ipcMain.on('pty:kill', (_e, id) => killTerminal(id));
  // Is a program running in the foreground (rather than the shell waiting at
  // its prompt)? node-pty can only tell on macOS/Linux.
  ipcMain.handle('pty:isBusy', (_e, id) => {
    const t = terminals.get(id);
    if (!t || process.platform === 'win32') return false;
    try {
      return t.proc.process !== t.shellName;
    } catch {
      return false;
    }
  });
  app.on('will-quit', () => [...terminals.keys()].forEach(killTerminal));
}

module.exports = { registerTerminalService };
