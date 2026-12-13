// Shared by the main process and the `longhand` CLI / MCP server (bin/longhand.mjs):
// where the agent socket lives, and the protocol version both sides speak.
'use strict';
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PROTOCOL_VERSION = 1;

/** Longhand's profile folder: the folder Electron uses as `userData`. */
function userDataDir() {
  if (process.env.LONGHAND_USER_DATA) return path.resolve(process.env.LONGHAND_USER_DATA);
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Longhand');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Longhand');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Longhand');
}

/**
 * The agent socket of a profile: a Unix socket inside the profile folder (only its
 * owner can connect), or a named pipe on Windows. Unix socket paths are limited to
 * about 104 bytes, so a long profile path falls back to /tmp with a hashed name.
 */
function socketPath(dir = userDataDir()) {
  const resolved = path.resolve(dir);
  const hash = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 12);
  if (process.platform === 'win32') return `\\\\.\\pipe\\longhand-${hash}`;
  const inside = path.join(resolved, 'agent.sock');
  if (Buffer.byteLength(inside) <= 100) return inside;
  return path.join('/tmp', `longhand-${process.getuid()}-${hash}.sock`);
}

module.exports = { PROTOCOL_VERSION, userDataDir, socketPath };
