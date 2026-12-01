// Workbench: creates the parts (explorer, editor, terminal panel, status bar),
// registers commands and VS Code's default keybindings, and restores the
// previous session.
import '@vscode/codicons/dist/codicon.css';
import '@xterm/xterm/css/xterm.css';
import './styles/workbench.css';

import { registerCommand, registerKeybinding, executeCommand, keybindingLabel, isMac } from './platform/commands.js';
import { setSeparator, join } from './platform/path.js';
import { Layout } from './parts/layout.js';
import { EditorPart } from './parts/editor.js';
import { Explorer } from './parts/explorer.js';
import { TerminalPanel } from './parts/terminal.js';
import { CONFIG_FILE, readRunConfig, resolveRunCommand, configTemplate } from './run/config.js';

const api = window.longhand;
const SESSION_KEY = 'longhand.session';

async function main() {
  const info = await api.app.info();
  setSeparator(info.pathSep);
  document.body.classList.add(`platform-${info.platform}`);

  // --- parts ---------------------------------------------------------------

  const layout = new Layout();

  const editor = new EditorPart({ getDefaultFolder: () => explorer.rootPath || info.homedir });

  const explorer = new Explorer({
    openFile: (path, options) => editor.openFile(path, options),
    onDidDelete: (path) => editor.handleDelete(path),
    onDidRename: (from, to) => editor.handleRename(from, to),
    openTerminalAt: (cwd) => terminal.create({ cwd }),
    openFolder: () => executeCommand('workbench.openFolder'),
  });

  const terminal = new TerminalPanel({
    layout,
    getCwd: () => explorer.rootPath || info.homedir,
    platform: info.platform,
    // The panel closed while it had focus: give focus back to the editor.
    onFocusLeave: () => (editor.active ? editor.focus() : explorer.focus()),
  });

  // --- workspace (opened folder) ---------------------------------------------

  let restoring = false;

  async function setFolder(path) {
    await explorer.setRoot(path);
    api.fs.watch(path);
    document.body.classList.toggle('no-folder', !path);
    await updateBranch();
    updateTitle();
    saveSession();
  }

  async function openFolder(path) {
    if (!path) path = await api.dialog.openFolder();
    if (!path) return;
    if (!(await editor.closeAll())) return;
    await setFolder(path);
  }

  api.fs.onDidChange(async (paths) => {
    await explorer.handleFileChanges(paths);
    await editor.handleFileChanges(paths);
  });

  // --- commands ---------------------------------------------------------------

  registerCommand('workbench.openFolder', () => openFolder());
  registerCommand('workbench.closeFolder', async () => {
    if (await editor.closeAll()) await setFolder(null);
  });

  registerCommand('workbench.action.toggleSidebarVisibility', () => {
    const hadFocus = document.getElementById('sidebar').contains(document.activeElement);
    layout.setSidebarVisible(!layout.sidebarVisible);
    if (hadFocus) editor.focus();
  });

  // Show the explorer, or if it already has focus, go back to the editor.
  registerCommand('workbench.view.explorer', () => {
    if (layout.sidebarVisible && document.getElementById('sidebar').contains(document.activeElement)) {
      editor.focus();
      return;
    }
    layout.setSidebarVisible(true);
    explorer.focus();
  });

  registerCommand('workbench.action.togglePanel', () => (layout.panelVisible ? terminal.hide() : terminal.show()));
  registerCommand('workbench.action.terminal.toggleTerminal', () => (layout.panelVisible ? terminal.hide() : terminal.show()));
  registerCommand('workbench.action.terminal.new', () => terminal.create());
  registerCommand('workbench.action.terminal.kill', () => terminal.kill());
  registerCommand('workbench.action.terminal.clear', () => terminal.clear());
  registerCommand('workbench.action.terminal.focus', () => terminal.show());

  registerCommand('file.new', () => editor.newUntitled());
  registerCommand('file.save', () => editor.save());
  registerCommand('file.saveAs', () => editor.saveAs());
  registerCommand('file.saveAll', () => editor.saveAll());
  // With no editors open, Cmd/Ctrl+W closes the window (as in VS Code).
  registerCommand('editor.close', () => (editor.tabs.length ? editor.close() : window.close()));
  registerCommand('workbench.action.nextEditor', () => editor.next(1));
  registerCommand('workbench.action.previousEditor', () => editor.next(-1));
  registerCommand('editor.find', () => editor.find());
  registerCommand('editor.replace', () => editor.find());
  registerCommand('editor.toggleComment', () => editor.toggleComment());
  registerCommand('editor.gotoLine', () => editor.gotoLine());

  // --- run (F5) ---------------------------------------------------------------

  const runMessage = (message, detail, buttons = ['OK']) =>
    api.dialog.message({ type: 'info', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });

  registerCommand('workbench.action.run', async () => {
    const tab = editor.active && editor.active.kind === 'text' ? editor.active : null;
    const hadEditorFocus = editor.hasFocus || document.activeElement?.id === 'run-button';
    // Like VS Code, save before running.
    if (tab?.untitled && !(await editor.saveAs(tab))) return;
    if (!(await editor.saveAllNamed())) return;

    const root = explorer.rootPath;
    let resolved;
    try {
      const found = await readRunConfig(root);
      resolved = resolveRunCommand({ config: found?.config, language: tab?.lang, file: tab?.path, root, homedir: info.homedir, platform: info.platform });
    } catch (err) {
      const choice = await runMessage('Cannot run', err.message, root ? ['Open Run Configuration', 'Cancel'] : ['OK']);
      if (root && choice === 0) executeCommand('workbench.action.run.configure');
      return;
    }

    if (!resolved) {
      const what = tab ? `Longhand doesn't know how to run ${tab.lang.name} files.` : 'Open a file to run it.';
      if (!root) return runMessage(what, `Open a folder and add a "run" command to ${CONFIG_FILE} at its root.`);
      const choice = await runMessage(what, `Add a "run" command to ${CONFIG_FILE} at the root of the folder.`, ['Configure...', 'Cancel']);
      if (choice === 0) executeCommand('workbench.action.run.configure');
      return;
    }

    await terminal.run(resolved.command, resolved.cwd);
    if (hadEditorFocus) editor.focus();
  });

  registerCommand('workbench.action.run.stop', () => terminal.stopRun());

  // Open the folder's longhand.json, creating it with a suggested command if needed.
  registerCommand('workbench.action.run.configure', async () => {
    const root = explorer.rootPath;
    if (!root) return runMessage('Open a folder first.', `${CONFIG_FILE} lives at the root of the opened folder.`);
    const path = join(root, CONFIG_FILE);
    if (!(await api.fs.exists(path))) {
      const language = editor.active?.kind === 'text' ? editor.active.lang : null;
      await api.fs.writeFile(path, await configTemplate({ root, language, platform: info.platform }));
    }
    await editor.openFile(path);
  });

  const runButton = document.getElementById('run-button');
  runButton.addEventListener('click', () => executeCommand('workbench.action.run'));
  const updateRunButton = () => {
    const tab = editor.active;
    runButton.classList.toggle('hidden', !tab || tab.kind !== 'text');
  };

  // --- keybindings (VS Code defaults) -------------------------------------------

  // On Windows/Linux, Ctrl+S/W/N/O mean something to the shell; let them through
  // when the terminal has focus. (On macOS these use Cmd and never conflict.)
  const notInShell = () => isMac || !terminal.hasFocus;

  registerKeybinding({ key: 'mod+b', command: 'workbench.action.toggleSidebarVisibility' });
  registerKeybinding({ key: 'mod+shift+e', command: 'workbench.view.explorer' });
  registerKeybinding({ key: 'ctrl+`', command: 'workbench.action.terminal.toggleTerminal' });
  registerKeybinding({ key: 'mod+j', command: 'workbench.action.togglePanel' });
  registerKeybinding({ key: 'ctrl+shift+`', command: 'workbench.action.terminal.new' });
  registerKeybinding({ mac: 'cmd+k', command: 'workbench.action.terminal.clear', when: () => terminal.hasFocus });
  registerKeybinding({ key: 'mod+o', command: 'workbench.openFolder', when: notInShell });
  registerKeybinding({ key: 'mod+n', command: 'file.new', when: notInShell });
  registerKeybinding({ key: 'mod+s', command: 'file.save', when: notInShell });
  registerKeybinding({ key: 'mod+shift+s', command: 'file.saveAs' });
  registerKeybinding({ key: 'mod+alt+s', command: 'file.saveAll' });
  registerKeybinding({ key: 'mod+w', command: 'editor.close', when: notInShell });
  registerKeybinding({ key: 'ctrl+tab', command: 'workbench.action.nextEditor' });
  registerKeybinding({ key: 'ctrl+shift+tab', command: 'workbench.action.previousEditor' });
  registerKeybinding({ key: 'ctrl+g', command: 'editor.gotoLine', when: () => !terminal.hasFocus });
  // These also exist as native menu accelerators; owning them here while the
  // editor has focus means a key press can never run them twice.
  registerKeybinding({ key: 'mod+f', command: 'editor.find', when: () => editor.hasFocus });
  registerKeybinding({ key: 'ctrl+h', mac: 'cmd+alt+f', command: 'editor.replace', when: () => editor.hasFocus });
  registerKeybinding({ key: 'mod+/', command: 'editor.toggleComment', when: () => editor.hasFocus });
  registerKeybinding({ key: 'f5', command: 'workbench.action.run' });
  registerKeybinding({ key: 'ctrl+f5', command: 'workbench.action.run' });
  registerKeybinding({ key: 'shift+f5', command: 'workbench.action.run.stop' });

  // Button tooltips show the real shortcuts for this platform.
  document.getElementById('activity-explorer').title = `Explorer (${keybindingLabel('workbench.view.explorer')})`;
  runButton.title = `Run (${keybindingLabel('workbench.action.run')})`;
  document.querySelector('#panel [data-action="newTerminal"]').title = `New Terminal (${keybindingLabel('workbench.action.terminal.new')})`;
  document.querySelector('#panel [data-action="hidePanel"]').title = `Hide Panel (${keybindingLabel('workbench.action.togglePanel')})`;
  document.getElementById('activity-explorer').addEventListener('click', () => {
    if (layout.sidebarVisible) executeCommand('workbench.action.toggleSidebarVisibility');
    else executeCommand('workbench.view.explorer');
  });

  // Empty editor area: the VS Code "watermark" with a few shortcuts.
  const shortcuts = [
    ['Open Folder', 'workbench.openFolder'],
    ['New File', 'file.new'],
    ['Show Explorer', 'workbench.view.explorer'],
    ['Toggle Terminal', 'workbench.action.terminal.toggleTerminal'],
    ['Toggle Side Bar', 'workbench.action.toggleSidebarVisibility'],
    ['Toggle Panel', 'workbench.action.togglePanel'],
  ];
  document.getElementById('watermark-shortcuts').replaceChildren(
    ...shortcuts.flatMap(([label, command]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      const kbd = document.createElement('kbd');
      kbd.textContent = keybindingLabel(command);
      dd.append(kbd);
      return [dt, dd];
    })
  );

  // --- title & status bar ------------------------------------------------------

  const titleEl = document.getElementById('titlebar-title');
  function updateTitle() {
    const tab = editor.active;
    const parts = [];
    if (tab) parts.push(`${tab.dirty ? '● ' : ''}${tab.name}`);
    if (explorer.root) parts.push(explorer.root.name);
    const title = parts.length ? parts.join(' — ') : 'Longhand';
    document.title = title;
    titleEl.textContent = title;
  }

  let branch = null;
  async function updateBranch() {
    branch = null;
    const root = explorer.rootPath;
    if (root) {
      const head = join(join(root, '.git'), 'HEAD');
      if (await api.fs.exists(head)) {
        const text = (await api.fs.readFile(head)).content?.trim() || '';
        const match = /^ref: refs\/heads\/(.+)$/.exec(text);
        branch = match ? match[1] : text.slice(0, 7) || null;
      }
    }
    renderStatus();
  }
  window.addEventListener('focus', () => updateBranch());

  const statusLeft = document.getElementById('statusbar-left');
  const statusRight = document.getElementById('statusbar-right');
  const item = (text, { icon, title, command } = {}) => {
    const el = document.createElement(command ? 'button' : 'span');
    el.className = 'statusbar-item';
    if (icon) {
      const i = document.createElement('span');
      i.className = `codicon codicon-${icon}`;
      el.append(i);
    }
    if (text) el.append(document.createTextNode(text));
    if (title) el.title = title;
    if (command) el.addEventListener('click', () => executeCommand(command));
    return el;
  };

  function renderStatus() {
    const left = [];
    if (branch) left.push(item(branch, { icon: 'source-control', title: `Git branch: ${branch}` }));
    statusLeft.replaceChildren(...left);

    const s = editor.status;
    const right = [];
    if (s) {
      const pos = `Ln ${s.line}, Col ${s.col}${s.selected ? ` (${s.selected} selected)` : ''}`;
      right.push(item(pos, { title: 'Go to Line/Column', command: 'editor.gotoLine' }));
      right.push(item(s.indent.useTabs ? `Tab Size: ${s.indent.size}` : `Spaces: ${s.indent.size}`, { title: 'Indentation' }));
      right.push(item(s.encoding, { title: 'Encoding' }));
      right.push(item(s.eol, { title: 'End of Line Sequence' }));
      right.push(item(s.language, { title: 'Language Mode' }));
    }
    right.push(item('', { icon: 'terminal', title: `Toggle Terminal (${keybindingLabel('workbench.action.terminal.toggleTerminal')})`, command: 'workbench.action.terminal.toggleTerminal' }));
    statusRight.replaceChildren(...right);
  }

  // --- session -------------------------------------------------------------

  function saveSession() {
    if (restoring) return;
    const session = {
      folder: explorer.rootPath,
      files: editor.tabs.filter((t) => t.path).map((t) => t.path),
      active: editor.active?.path || null,
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      /* not critical */
    }
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || '{}');
    } catch {
      return {};
    }
  }

  // --- wiring -------------------------------------------------------------

  editor.on('active', (tab) => {
    updateTitle();
    updateRunButton();
    if (tab?.path) explorer.reveal(tab.path);
    saveSession();
  });
  editor.on('tabs', () => saveSession());
  editor.on('status', () => renderStatus());
  editor.on('dirty', () => {
    updateTitle();
    api.window.setEdited(editor.dirtyTabs.length > 0);
  });

  // Folders/files opened while running (macOS: Finder, the Dock, `open -a Longhand <path>`).
  api.app.onOpenPaths(async (paths) => {
    const dir = paths.find((p) => p.isDirectory);
    if (dir) await openFolder(dir.path);
    for (const p of paths.filter((p) => !p.isDirectory)) await editor.openFile(p.path);
  });

  // Closing the window with unsaved changes: ask, like VS Code.
  api.window.onRequestClose(async () => {
    const dirty = editor.dirtyTabs;
    if (dirty.length) {
      const choice = await editor.confirmSaveMany(dirty);
      if (choice === 2) return;
      if (choice === 0 && !(await editor.saveAll())) return;
    }
    api.window.confirmClose();
  });

  // --- restore ------------------------------------------------------------

  restoring = true;
  const session = loadSession();
  const startDir = info.openPaths.find((p) => p.isDirectory)?.path;
  const startFiles = info.openPaths.filter((p) => !p.isDirectory).map((p) => p.path);
  const folder = startDir || (startFiles.length ? null : session.folder);
  if (folder && (await api.fs.exists(folder))) {
    await setFolder(folder);
    if (session.folder === folder) {
      for (const file of session.files || []) {
        if (await api.fs.exists(file)) await editor.openFile(file, { focus: false });
      }
      if (session.active && (await api.fs.exists(session.active))) await editor.openFile(session.active, { focus: true });
    }
  } else {
    await setFolder(null);
  }
  for (const file of startFiles) await editor.openFile(file, { focus: true });
  restoring = false;
  saveSession();
  updateTitle();
  renderStatus();

  if (layout.panelVisible) terminal.show();
  if (editor.active) editor.focus();
  else if (explorer.root) explorer.focus();

  document.body.classList.add('ready');
}

main().catch((err) => {
  console.error(err);
  document.body.textContent = `Failed to start: ${err.message}`;
});
