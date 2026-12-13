// Connecting an agent (the "Connect an Agent" view, src/renderer/agent/setup.js): what Claude Code or Claude Desktop
// runs to reach Longhand, and adding it to Claude Desktop's settings when the user asks.
// - The MCP server is bin/longhand.mjs, run by this app's own binary as Node (ELECTRON_RUN_AS_NODE), so no Node.js
//   install is needed; from a checkout, the binary is the checkout's Electron. Paths are absolute: Claude Desktop starts
//   servers without the user's shell PATH.
// - Claude Desktop: its claude_desktop_config.json gets a "longhand" entry under mcpServers; the rest of the file is
//   kept as it is. A file that isn't valid JSON is never overwritten. LONGHAND_CLAUDE_DESKTOP_CONFIG points tests
//   elsewhere.
// - Claude Code: the `claude mcp add` command (run in a terminal, where the user sees it), and whether `claude` is on
//   the PATH of the user's shell.
const { app, ipcMain, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const shellEnv = require('./shell-env');

/** The MCP server's command, arguments and environment for this install. */
function mcpServer() {
  const base = app.isPackaged ? app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked') : app.getAppPath();
  return { command: process.execPath, args: [path.join(base, 'bin', 'longhand.mjs'), 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const quote = (s) => (process.platform === 'win32' ? `"${s}"` : `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`);

/** The `claude mcp add` command line (user scope: every project). */
function claudeCodeCommand(server = mcpServer()) {
  const env = Object.entries(server.env)
    .map(([k, v]) => `-e ${k}=${v}`)
    .join(' ');
  return `claude mcp add --scope user longhand ${env} -- ${[server.command, ...server.args].map((a, i) => (i < 2 ? quote(a) : a)).join(' ')}`;
}

function claudeDesktopConfigPath() {
  if (process.env.LONGHAND_CLAUDE_DESKTOP_CONFIG) return process.env.LONGHAND_CLAUDE_DESKTOP_CONFIG;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

/** Claude Desktop's settings: { path, installed, added, current, invalid }. */
async function claudeDesktop(server = mcpServer()) {
  const file = claudeDesktopConfigPath();
  const state = { path: file, installed: fs.existsSync(path.dirname(file)), added: false, current: false, invalid: null };
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return state;
  }
  state.installed = true;
  try {
    const entry = (text.trim() ? JSON.parse(text) : {})?.mcpServers?.longhand;
    state.added = !!entry;
    state.current = !!entry && entry.command === server.command && JSON.stringify(entry.args) === JSON.stringify(server.args) && entry.env?.ELECTRON_RUN_AS_NODE === '1';
  } catch (err) {
    state.invalid = err.message;
  }
  return state;
}

/** The path of `claude` in the user's shell, or null. */
async function findClaude() {
  await shellEnv.ready;
  const finder = process.platform === 'win32' ? 'where' : 'which';
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(finder, ['claude'], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => child.kill(), 4000);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? out.split(/\r?\n/)[0].trim() || null : null);
    });
  });
}

async function info() {
  const server = mcpServer();
  const [desktop, claudePath] = await Promise.all([claudeDesktop(server), findClaude()]);
  return {
    server,
    claudeCodeCommand: claudeCodeCommand(server),
    desktopJson: JSON.stringify({ mcpServers: { longhand: server } }, null, 2),
    desktop,
    claude: claudePath,
  };
}

/** Adds (or updates) the "longhand" entry of Claude Desktop's settings, after asking. */
async function addToClaudeDesktop(win) {
  const server = mcpServer();
  const file = claudeDesktopConfigPath();
  let config = {};
  let text = null;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (text !== null && text.trim()) {
    try {
      config = JSON.parse(text);
    } catch (err) {
      throw new Error(`Claude Desktop's settings file is not valid JSON, so Longhand left it alone (${err.message}): ${file}`);
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`Claude Desktop's settings file holds no settings object: ${file}`);
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: 'Add Longhand to Claude Desktop?',
    detail: `Longhand adds an entry named "longhand" to Claude Desktop's local MCP servers, in\n${file}\n\nThe rest of the file stays as it is. Quit and reopen Claude Desktop to use it.`,
    buttons: ['Add', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return { added: false, ...(await info()) };
  config.mcpServers = { ...(config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {}), longhand: server };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.longhand-${process.pid}.tmp`;
  await fsp.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  await fsp.rename(temp, file);
  return { added: true, ...(await info()) };
}

function registerAgentSetupService() {
  ipcMain.handle('agentSetup:info', () => info());
  ipcMain.handle('agentSetup:addToClaudeDesktop', (event) => addToClaudeDesktop(BrowserWindow.fromWebContents(event.sender)));
}

module.exports = { registerAgentSetupService, mcpServer, claudeCodeCommand, claudeDesktopConfigPath };
