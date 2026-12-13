// Main process entry: creates the window, wires services and the menu.
const { app, BrowserWindow, ipcMain, Menu, screen, clipboard, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { buildMenu } = require('./menu');
const { registerFileService } = require('./services/files');
const { registerTerminalService } = require('./services/terminal');
const { registerGitService } = require('./services/git');
const { registerLspService } = require('./services/lsp');
const { registerDapService } = require('./services/dap');
const { registerHttpService } = require('./services/http');
const { registerDbService } = require('./services/db');
const { registerSearchService } = require('./services/search');
const { registerAgentSetupService } = require('./services/agent-setup');
const automation = require('./services/automation');
const ide = require('./services/ide');
const { registerIdeService } = ide;

app.setName('Longhand');
const ICON_PATH = path.join(__dirname, '..', '..', 'build', 'icon.png');
// Lets tests (or a second profile) use an isolated settings/session directory.
if (process.env.LONGHAND_USER_DATA) app.setPath('userData', process.env.LONGHAND_USER_DATA);

// One Longhand per profile: a second launch (`longhand <path>`, the Dock, a script)
// hands its paths to the running window instead of opening another one.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();

// --- window state (size/position) ------------------------------------------

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    // Only restore the position if it is still on a connected display.
    const visible = screen.getAllDisplays().some(({ workArea: a }) => s.x >= a.x && s.y >= a.y && s.x < a.x + a.width && s.y < a.y + a.height);
    return visible ? s : { width: s.width, height: s.height, maximized: s.maximized };
  } catch {
    return { width: 1200, height: 800 };
  }
}

function saveWindowState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {
    /* not critical */
  }
}

// --- folders/files to open ---------------------------------------------------
// From the command line (`npm start -- ~/project`, or the app binary followed by
// a path) and, on macOS, from Finder / the Dock / `open -a Longhand <path>`,
// which arrive as 'open-file' events.

function describePath(p) {
  try {
    return { path: p, isDirectory: fs.statSync(p).isDirectory() };
  } catch {
    return null; // does not exist
  }
}

function pathsFromArgs(argv, cwd = process.cwd()) {
  const appPath = path.resolve(app.getAppPath());
  const paths = [];
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    const p = path.resolve(cwd, arg.replace(/^~(?=$|\/|\\)/, os.homedir()));
    if (p === appPath) continue; // `electron .` in development
    const described = describePath(p);
    if (described) paths.push(described);
  }
  return paths;
}

let pendingOpenPaths = []; // received before the renderer asked for them
let rendererReady = false;

// Automated tests show windows without taking the keyboard from whatever the person at the
// machine is typing into (and without their keystrokes landing in the test).
const noFocus = !!process.env.LONGHAND_NO_FOCUS;

function showWindow(win) {
  if (win.isMinimized()) win.restore();
  if (noFocus) {
    win.showInactive();
    return;
  }
  win.show();
  if (process.platform === 'darwin') app.focus({ steal: true });
  win.focus();
}

app.on('second-instance', (_event, argv, workingDirectory) => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  const paths = pathsFromArgs(argv, workingDirectory);
  if (paths.length && rendererReady) win.webContents.send('app:openPaths', paths);
  else pendingOpenPaths.push(...paths);
  showWindow(win);
});

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  const described = describePath(filePath);
  if (!described) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (win && rendererReady) {
    win.webContents.send('app:openPaths', [described]);
    win.show();
  } else {
    pendingOpenPaths.push(described);
  }
});

// --- window ----------------------------------------------------------------

function createWindow() {
  const state = loadWindowState();
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width || 1200,
    height: state.height || 800,
    minWidth: 400,
    minHeight: 270,
    backgroundColor: '#0b0c10',
    icon: process.platform === 'darwin' ? undefined : ICON_PATH, // Windows/Linux taskbar
    show: false,
    title: 'Longhand',
    // On macOS the window's buttons sit inside Longhand's 46px title bar; elsewhere the native
    // frame (and its menu) stays, with the title bar below it.
    titleBarStyle: isMac ? 'hidden' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 16 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => (noFocus ? win.showInactive() : win.show()));

  // Lifecycle: the renderer can veto closing (unsaved files).
  // It reports whether anything is dirty; if so we ask it to handle the close.
  let edited = false;
  let closeConfirmed = false;
  win.on('close', (e) => {
    saveWindowState(win);
    if (edited && !closeConfirmed) {
      e.preventDefault();
      win.webContents.send('lifecycle:requestClose');
    }
  });

  // A reload drops the agent requests the old page was handling.
  win.webContents.on('did-start-loading', () => automation.rendererReset());
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.__setEdited = (value) => {
    edited = value;
    if (process.platform === 'darwin') win.setDocumentEdited(value);
  };
  win.__confirmClose = () => {
    closeConfirmed = true;
    win.close();
  };

  win.loadFile(path.join(__dirname, '..', '..', 'out', 'renderer', 'index.html'));
  return win;
}

// --- IPC that belongs to the window / app ---------------------------------

function registerAppIpc() {
  const winOf = (event) => BrowserWindow.fromWebContents(event.sender);

  ipcMain.handle('app:info', () => {
    const openPaths = [...pathsFromArgs(process.argv), ...pendingOpenPaths];
    pendingOpenPaths = [];
    rendererReady = true;
    return {
      platform: process.platform,
      homedir: os.homedir(),
      pathSep: path.sep,
      openPaths,
      version: app.getVersion(),
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
      execPath: process.execPath,
    };
  });

  // A link from the Markdown preview or a drawing: web and mail links open in the system's apps; nothing else does.
  ipcMain.handle('app:openExternal', async (_e, url) => {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new Error(`Not a link: ${url}`);
    }
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) throw new Error(`Longhand opens only web and mail links, not ${parsed.protocol}`);
    await shell.openExternal(parsed.href);
  });

  ipcMain.on('app:copyText', (_e, text) => clipboard.writeText(String(text)));
  // An agent asked to show something: bring the window to the front.
  ipcMain.on('window:focus', (event) => {
    const win = winOf(event);
    if (win) showWindow(win);
  });
  // An agent is waiting for the user: ask for attention without stealing focus.
  ipcMain.on('window:attention', (event) => {
    const win = winOf(event);
    if (!win || win.isFocused()) return;
    if (process.platform === 'darwin') app.dock.bounce('informational');
    else win.flashFrame(true);
  });

  ipcMain.on('window:setEdited', (event, value) => winOf(event)?.__setEdited(!!value));
  ipcMain.on('window:confirmClose', (event) => winOf(event)?.__confirmClose());

  // Native context menu built from a renderer-provided description.
  // Resolves to the id of the chosen item, or null if dismissed.
  ipcMain.handle('menu:context', (event, items) => {
    return new Promise((resolve) => {
      const template = items.map((item) =>
        item.type === 'separator'
          ? { type: 'separator' }
          : { label: item.label, accelerator: item.accelerator, enabled: item.enabled !== false, click: () => resolve(item.id) }
      );
      // On some platforms the close callback runs before the click handler,
      // so give a click a moment to win before resolving "dismissed".
      Menu.buildFromTemplate(template).popup({ window: winOf(event), callback: () => setTimeout(() => resolve(null), 100) });
    });
  });
}

// --- startup ---------------------------------------------------------------

const menuOptions = {
  agentConnections: () => automation.isEnabled(),
  // Agents: the local socket (CLI / stdio MCP) and Claude Code's /ide server together.
  setAgentConnections: (value) => {
    automation.setEnabled(value);
    if (value) ide.start();
    else ide.stop();
  },
};

app.whenReady().then(() => {
  if (!isPrimaryInstance) return;
  // In development the Dock shows Electron's icon; the packaged app gets the
  // icon from its bundle.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock.setIcon(ICON_PATH);
  registerAppIpc();
  registerFileService();
  registerTerminalService();
  registerGitService();
  registerLspService();
  registerDapService();
  registerHttpService();
  registerDbService();
  registerSearchService();
  registerAgentSetupService();
  automation.registerAutomationService({ onEnabled: () => buildMenu(menuOptions) });
  registerIdeService();
  buildMenu(menuOptions);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      rendererReady = false;
      createWindow();
    }
  });
});

app.on('window-all-closed', () => app.quit());
