// The user's shell environment. An app started from the Dock or Finder gets a minimal PATH
// (no nvm, no ~/.dotnet/tools, no pyenv...). So read the environment of a login
// shell once at startup and adopt its PATH and the variables we don't have, so language
// servers, debuggers and Run find the same node, python and dotnet as the terminal does.
const { spawn } = require('child_process');

const MARKER = '__LONGHAND_ENV__';
const SKIP = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', 'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'ELECTRON_RUN_AS_NODE']);

function resolve() {
  if (process.platform === 'win32' || process.env.LONGHAND_SKIP_SHELL_ENV) return Promise.resolve();
  return new Promise((done) => {
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    let output = '';
    let child;
    try {
      child = spawn(shell, ['-ilc', `command printf '${MARKER}'; command env -0`], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
      });
    } catch {
      return done();
    }
    const timer = setTimeout(() => child.kill(), 8000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => (output += chunk));
    child.on('error', () => {
      clearTimeout(timer);
      done();
    });
    child.on('close', () => {
      clearTimeout(timer);
      const at = output.indexOf(MARKER);
      if (at >= 0) {
        for (const entry of output.slice(at + MARKER.length).split('\0')) {
          const eq = entry.indexOf('=');
          if (eq <= 0) continue;
          const key = entry.slice(0, eq);
          if (SKIP.has(key)) continue;
          if (key === 'PATH' || process.env[key] === undefined) process.env[key] = entry.slice(eq + 1);
        }
      }
      done();
    });
  });
}

// Started once; everything that spawns toolchain processes awaits it.
const ready = resolve();

module.exports = { ready };
