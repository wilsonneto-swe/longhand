// Workbench: creates the parts (explorer, editor, panel, status bar, Run and Debug), wires
// the language servers, the debugger and the agent bridge, registers commands with VS
// Code's default keybindings, and restores the previous session.
import '@vscode/codicons/dist/codicon.css';
import '@xterm/xterm/css/xterm.css';
// The design's fonts, bundled (no network): Inter for the interface, JetBrains Mono for code.
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-ext-400.css';
import '@fontsource/inter/latin-ext-500.css';
import '@fontsource/inter/latin-ext-600.css';
// latin-ext first: the last file is the one CSS measures `ch` with, and only latin has a "0".
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-400-italic.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import './styles/tokens.css';
import './styles/workbench.css';

import { startCompletion } from '@codemirror/autocomplete';
import { nextDiagnostic } from '@codemirror/lint';
import { registerCommand, registerKeybinding, executeCommand, keybindingLabel, isMac } from './platform/commands.js';
import { setSeparator, join, relative, isEqualOrParent, basename, dirname } from './platform/path.js';
import { pathToUri } from './platform/uri.js';
import { Layout } from './parts/layout.js';
import { EditorPart, isViewTab } from './parts/editor.js';
import { Explorer } from './parts/explorer.js';
import { TerminalPanel } from './parts/terminal.js';
import { ProblemsView } from './parts/problems.js';
import { HttpService } from './http/service.js';
import { HttpResultsPanel, HttpResponsePane } from './http/panel.js';
import { setHttpActions, setHttpResults } from './http/editor.js';
import { scanRequests } from './http/language.js';
import { DbService, tableLabel } from './db/service.js';
import { DbView } from './db/view.js';
import { QueryRunner } from './db/query.js';
import { TablePages } from './db/pages.js';
import { ConnectionForm, cleanError } from './db/form.js';
import { RedisPages } from './db/redis.js';
import { SearchPalette } from './search/palette.js';
import { PALETTE_COMMANDS } from './search/commands.js';
import { quickPick, inputBox } from './parts/quickinput.js';
import { LanguageServices, editsByPath, applyTextEdits, fromPosition } from './lsp/client.js';
import { DebugService } from './debug/service.js';
import { DebugView } from './debug/view.js';
import { DebugConsole } from './debug/console.js';
import { debugExtensions, setBreakpointMarkers, setDebugLine } from './debug/editor.js';
import { DiffCommands } from './diff/commands.js';
import { GitService } from './git/service.js';
import { ScmView } from './git/view.js';
import { setGitBase } from './git/gutter.js';
import { AnnotationStore } from './annotations/store.js';
import { setAnnotationActions } from './annotations/decorations.js';
import { createAgentHandlers } from './agent/handlers.js';
import { Drawings, isDrawing } from './excalidraw/drawings.js';
import { MarkdownPreview, isPreviewable } from './markdown/preview.js';
import { AgentSetupView } from './agent/setup.js';
import {
  CONFIG_FILE,
  readRunConfig,
  resolveRunCommand,
  configTemplate,
  configurationsOf,
  compoundsOf,
  currentFileConfiguration,
  substituteConfiguration,
  commandForConfiguration,
  variablesFor,
  debugTypeFor,
  DEBUG_TYPES,
} from './run/config.js';

const api = window.longhand;
const SESSION_KEY = 'longhand.session';

async function main() {
  const info = await api.app.info();
  setSeparator(info.pathSep);
  document.body.classList.add(`platform-${info.platform}`);

  // --- parts ---------------------------------------------------------------

  const layout = new Layout();
  const annotations = new AnnotationStore();
  let lsp = null;
  let debug = null;
  let agent = null;
  let tablePages = null;
  let redisPages = null;
  let drawings = null;

  const editor = new EditorPart({
    getDefaultFolder: () => explorer.rootPath || info.homedir,
    annotationsFor: (tab) => annotations.forPath(tab.path || tab.targetPath),
    onTabClosed: (tab) => {
      lsp.detach(tab);
      agent?.tabClosed(tab);
      tablePages?.closed(tab);
      redisPages?.closed(tab);
      drawings?.closed(tab);
    },
    hooks: {
      // .excalidraw files open in the drawing editor, wherever they are opened from.
      openFile: (path, options) => (drawings && isDrawing(path) ? drawings.open(path, options) : null),
      textTabOpened: (tab) => {
        lsp.attach(tab);
        loadGitBase(tab);
        showDebugMarkers(tab);
        if (tab.lang?.id === 'http' && tab.path) editor.updateTab(tab, { effects: setHttpResults.of(http.resultsByLine(tab.path)) });
      },
      textTabRetargeted: (tab) => {
        lsp.reattach(tab);
        tab.gitBaseKey = null;
        loadGitBase(tab);
        showDebugMarkers(tab);
      },
      beforeSwap: () => lsp?.syncAll(),
      backgroundChange: (tab) => lsp.changedInBackground(tab),
    },
    extensions: debugExtensions({
      onToggle: (line) => {
        const tab = editor.active;
        if (tab?.kind === 'text' && tab.path) debug.toggleBreakpoint(tab.path, line);
      },
      onMoved: (lines) => {
        const path = editor.active?.path;
        if (path) setTimeout(() => debug.moveBreakpoints(path, lines));
      },
    }),
  });

  const explorer = new Explorer({
    openFile: (path, options) => editor.openFile(path, options),
    onDidDelete: (path) => editor.handleDelete(path),
    onDidRename: (from, to) => editor.handleRename(from, to),
    openTerminalAt: (cwd) => terminal.create({ cwd }),
    openFolder: () => executeCommand('workbench.openFolder'),
  });

  const git = new GitService();

  const terminal = new TerminalPanel({
    layout,
    getCwd: () => explorer.rootPath || info.homedir,
    platform: info.platform,
    // The panel closed while it had focus: give focus back to the editor.
    onFocusLeave: () => (editor.active ? editor.focus() : explorer.focus()),
  });

  lsp = new LanguageServices({
    getRoot: () => explorer.rootPath,
    docOf: (tab) => editor.docOf(tab),
    updateTab: (tab, spec) => editor.updateTab(tab, spec),
    openPath: async (path) => {
      const tab = await editor.openFile(path);
      return tab && isViewTab(tab) ? editor.view : null;
    },
    setExtensions: (tab, extension) => editor.setTabExtensions(tab, extension),
    tabForPath: (path) => editor.tabForPath(path),
    view: editor.view,
  });

  debug = new DebugService({ terminal, getRoot: () => explorer.rootPath, pickProcess: (type) => pickProcess(type) });
  const diffs = new DiffCommands({ editor, getRoot: () => explorer.rootPath });
  const openLocation = (path, line, column) => editor.openLocation(path, line, { column, focus: true });
  new ProblemsView({ lsp, openLocation, getRoot: () => explorer.rootPath });
  const debugConsole = new DebugConsole({ service: debug });
  const debugView = new DebugView({
    service: debug,
    getConfigurations: () => debugConfigurations(),
    actions: {
      start: (name) => startDebugging(name),
      configure: () => executeCommand('workbench.action.debug.configure'),
      attach: () => executeCommand('debug.attachToProcess'),
      openLocation: (path, line) => openLocation(path, line),
      command: (id) => executeCommand(id),
    },
  });

  // Comments and highlights: drawn in editors, actions from their cards.
  annotations.onDidChange((paths) => editor.refreshAnnotations(paths));
  setAnnotationActions({
    reply: (id, text) => annotations.reply(id, text),
    toggleResolved: (id) => annotations.toggleResolved(id),
    remove: (id) => annotations.remove(id),
    submitDraft: (id, text) => annotations.submitDraft(id, text),
    cancelDraft: (id) => {
      annotations.cancelDraft(id);
      editor.focus();
    },
    step: () => {},
  });

  // --- HTTP requests (.http / .rest files, httpyac) ---------------------------------------

  const http = new HttpService({
    getRoot: () => explorer.rootPath,
    textOf: (path) => {
      const tab = editor.tabForPath(path);
      return tab ? editor.textOf(tab) : null;
    },
  });
  const httpTab = () => (editor.active?.kind === 'text' && editor.active.lang?.id === 'http' && editor.active.path ? editor.active : null);
  let lastHttpFile = null; // the .http file of the last run (for Send All from the panel)

  /** Draw the last results next to the requests of the file. */
  function showHttpResults() {
    const file = http.run?.file;
    for (const tab of editor.tabs) {
      if (tab.kind === 'text' && tab.lang?.id === 'http' && tab.path) editor.updateTab(tab, { effects: setHttpResults.of(http.resultsByLine(tab.path)) });
    }
    return file;
  }

  /** Send from the UI: the results show in the HTTP panel. */
  async function sendHttp(path, options = {}) {
    if (!path) return null;
    lastHttpFile = path;
    layout.showPanel('http');
    try {
      const run = await http.send(path, options);
      showHttpResults();
      return run;
    } catch (err) {
      flashStatus(err.message);
      throw err;
    }
  }

  const cursorLine = () => editor.view.state.doc.lineAt(editor.view.state.selection.main.head).number;

  async function copyCurl(path, options) {
    const { curl, resolved } = await http.curl(path, options);
    api.app.copyText(curl);
    flashStatus(resolved ? 'Copied the request as cURL' : 'Copied as cURL (some {{variables}} need an earlier response: send it first)');
    return curl;
  }

  setHttpActions({
    send: (line) => httpTab() && sendHttp(httpTab().path, { line }).catch(() => {}),
    sendAll: () => httpTab() && sendHttp(httpTab().path, { all: true }).catch(() => {}),
    copyCurl: (line) => httpTab() && copyCurl(httpTab().path, { line }).catch((err) => flashStatus(err.message)),
    show: (line) => {
      const index = http.results.findIndex((r) => r.line === line);
      if (index >= 0) http.select(index);
      layout.showPanel('http');
    },
  });

  new HttpResultsPanel({
    service: http,
    actions: {
      sendAll: () => {
        const path = httpTab()?.path || lastHttpFile;
        if (path) sendHttp(path, { all: true }).catch(() => {});
        else flashStatus('Open a .http or .rest file first');
      },
      reveal: (r) => {
        responseClosed = false;
        if (http.run?.file) editor.openLocation(http.run.file, r.line, { focus: false });
        updateResponsePane();
      },
      selectEnvironment: () => executeCommand('http.selectEnvironment'),
      cancel: () => http.cancel(),
    },
  });

  // The response of the selected request, next to its .http file.
  let responseClosed = false;
  const responsePane = new HttpResponsePane({
    service: http,
    actions: {
      resend: (r) => sendHttp(http.run?.file, { line: r.line }).catch(() => {}),
      copy: (text, what) => {
        api.app.copyText(text || '');
        flashStatus(`Copied the ${what}`);
      },
      openInEditor: (r) => {
        const type = r.response?.contentType || '';
        const ext = /json/i.test(type) ? 'json' : /xml/i.test(type) ? 'xml' : /html/i.test(type) ? 'html' : 'txt';
        editor.openDocument({ key: `http-response:${r.line}`, name: `Response ${r.status ?? 'error'}.${ext}`, description: r.title || r.url, content: r.response?.body || r.error || '', icon: 'globe' });
      },
      close: () => {
        responseClosed = true;
        updateResponsePane();
        editor.focus();
      },
    },
  });
  /** Shown while the .http file of the last run is the active editor (until closed). */
  function updateResponsePane() {
    const tab = httpTab();
    responsePane.setVisible(!responseClosed && !!tab && tab.path === http.run?.file && http.results.length > 0);
  }
  http.on('results', () => {
    responseClosed = false;
    updateResponsePane();
  });
  http.on('select', () => updateResponsePane());

  // --- databases (PostgreSQL, SQL Server, SQLite) -----------------------------------------

  const db = new DbService();
  const copyText = (text, what = 'it') => {
    api.app.copyText(text || '');
    flashStatus(`Copied ${what}`);
  };
  const queries = new QueryRunner({
    editor,
    service: db,
    flash: (text) => flashStatus(text),
    copy: (text) => copyText(text, 'to the clipboard'),
    openText: ({ name, content }) => editor.openDocument({ key: `db-text:${name}:${Date.now()}`, name, content, icon: 'json' }),
  });
  tablePages = new TablePages({
    editor,
    service: db,
    flash: (text) => flashStatus(text),
    copy: (text) => copyText(text, 'to the clipboard'),
    selectTop: (profile, database, table) => selectTop(profile, database, table),
    newQuery: (options) => queries.newQuery(options),
  });
  const connectionForm = new ConnectionForm({ editor, service: db, flash: (text) => flashStatus(text) });
  redisPages = new RedisPages({
    editor,
    service: db,
    flash: (text) => flashStatus(text),
    copy: (text) => copyText(text, 'to the clipboard'),
    confirm: async (text, detail, buttonLabel) => (await dialogMessage(text, detail, [buttonLabel, 'Cancel'], 'warning')) === 0,
    prompt: ({ title, prompt, value }) => inputBox({ title, prompt, value }),
  });
  /** A Redis database to use: the one named, else the connection's. */
  const redisDb = (p, database) => database || `db${Number(String(p.database || '0').replace(/^db/i, '')) || 0}`;

  /** "Select Top 1000": a query tab with the SELECT, run, and the rows below it. */
  async function selectTop(profile, database, table, { rows = 1000, focus = true } = {}) {
    const text = await db.selectTop(profile.id, table, rows);
    return queries.newQuery({ connection: profile.id, database, sql: text, run: true, focus });
  }

  const dbView = new DbView({
    service: db,
    actions: {
      addConnection: () => connectionForm.open(),
      editConnection: (p) => connectionForm.open(p),
      saveDetected: (p) => connectionForm.open(p),
      removeConnection: async (p) => {
        const choice = await dialogMessage(`Remove the connection "${p.name}"?`, 'Only the saved connection is removed; the database is not touched.', ['Remove', 'Cancel'], 'warning');
        if (choice !== 0) return;
        await api.db.remove(p.id);
        await db.reload();
      },
      newQuery: (options) => queries.newQuery(options).catch((err) => flashStatus(cleanError(err))),
      selectTop: (p, database, table) => selectTop(p, database, table).catch((err) => flashStatus(cleanError(err))),
      editData: (p, database, table) => tablePages.openEdit(p, database, table).catch((err) => flashStatus(cleanError(err))),
      showSchema: (p, database, table) => tablePages.openSchema(p, database, table).catch((err) => flashStatus(cleanError(err))),
      copy: (text) => copyText(text, 'the name'),
      openRedisKey: (p, database, key) => redisPages.openKey(p, redisDb(p, database), key).catch((err) => flashStatus(cleanError(err))),
      newRedisKey: (p, database, prefix) => redisPages.newKey(p, redisDb(p, database), { prefix }),
      deleteRedisKey: async (p, database, key) => {
        const choice = await dialogMessage(`Delete the key ${key}?`, `From ${p.name} · ${redisDb(p, database)}. This can't be undone.`, ['Delete Key', 'Cancel'], 'warning');
        if (choice !== 0) return;
        await db.redisWrite(p.id, redisDb(p, database), key, 'del').catch((err) => flashStatus(cleanError(err)));
        const tab = editor.tabs.find((t) => t.key === redisPages.keyOf(p, redisDb(p, database), key));
        if (tab) editor.remove(tab);
      },
    },
  });
  const queryTab = () => (queries.isQueryTab(editor.active) ? editor.active : null);
  queries.onDidChange(() => {
    updateEditorActions();
    renderStatus();
  });

  // --- debugger <-> editors ------------------------------------------------------

  function showDebugMarkers(tab) {
    if (tab.kind !== 'text' || !tab.path) return;
    const line = debug.currentLine?.path === tab.path ? debug.currentLine : null;
    editor.updateTab(tab, { effects: [setBreakpointMarkers.of(debug.breakpointsFor(tab.path)), setDebugLine.of(line)] });
  }

  debug.on('breakpoints', (arg) => {
    if (arg?.fromEditor) return;
    for (const tab of editor.tabs) if (tab.kind === 'text' && tab.path && (!arg || arg === tab.path)) editor.updateTab(tab, { effects: setBreakpointMarkers.of(debug.breakpointsFor(tab.path)) });
  });

  debug.on('currentLine', async (current) => {
    for (const tab of editor.tabs) {
      if (tab.kind !== 'text' || !tab.path) continue;
      editor.updateTab(tab, { effects: setDebugLine.of(current?.path === tab.path ? current : null) });
    }
    if (current) await editor.openLocation(current.path, current.line, { focus: true });
  });

  debug.on('state', (state) => {
    document.body.classList.toggle('debugging', state !== 'inactive');
    renderStatus();
  });

  // --- workspace (opened folder) ---------------------------------------------

  let restoring = false;

  async function setFolder(path) {
    if (path) path = await api.fs.realpath(path);
    await explorer.setRoot(path);
    api.fs.watch(path);
    api.ide.setFolders(path ? [path] : []);
    db.load(path).catch(() => {});
    document.body.classList.toggle('no-folder', !path);
    git.setFolder(path).then(() => scmView.loadWorktrees(), () => {});
    updateTitle();
    debugView.refreshConfigurations();
    saveSession();
  }

  async function openFolder(path) {
    if (!path) path = await api.dialog.openFolder();
    if (!path) return;
    if (!(await editor.closeAll())) return;
    await setFolder(path);
  }

  api.fs.onDidChange(async (paths) => {
    git.scheduleRefresh();
    await explorer.handleFileChanges(paths);
    await editor.handleFileChanges(paths);
    await drawings?.handleFileChanges(paths);
    preview.filesChanged(paths);
    if (explorer.rootPath && paths.includes(join(explorer.rootPath, CONFIG_FILE))) debugView.refreshConfigurations();
  });

  // --- commands ---------------------------------------------------------------

  const dialogMessage = (text, detail, buttons = ['OK'], type = 'info') =>
    api.dialog.message({ type, message: text, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
  const message = dialogMessage;

  // --- drawings (.excalidraw) -------------------------------------------------------------

  drawings = new Drawings({
    editor,
    openFile: (path) => editor.openFile(path),
    message: (text, detail) => message(text, detail),
    defaultFolder: () => {
      const node = explorer.selected;
      return node ? (node.isDirectory ? node.path : dirname(node.path)) : explorer.rootPath;
    },
  });
  registerCommand('drawing.new', () => drawings.create());
  registerCommand('drawing.exportImage', () => drawings.exportImage());

  // --- Markdown and Mermaid preview ---------------------------------------------------------

  const markdownModeEl = document.getElementById('markdown-mode');
  const MODE_COMMANDS = { source: 'markdown.showSource', split: 'markdown.showSplit', preview: 'markdown.showPreview' };
  const MODE_LABELS = { source: 'Source', split: 'Source and Preview', preview: 'Preview' };
  const preview = new MarkdownPreview({
    editor,
    getRoot: () => explorer.rootPath,
    openFile: (path) => editor.openFile(path),
    message: (text, detail) => message(text, detail),
    onModeChange: () => renderMarkdownMode(),
  });
  function renderMarkdownMode() {
    const tab = editor.active;
    const show = isPreviewable(tab);
    markdownModeEl.classList.toggle('hidden', !show);
    if (!show) return;
    const mode = preview.modeOf(tab);
    for (const b of markdownModeEl.querySelectorAll('button[data-mode]')) {
      const on = b.dataset.mode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
      const key = keybindingLabel(MODE_COMMANDS[b.dataset.mode]);
      b.title = key ? `${MODE_LABELS[b.dataset.mode]} (${key})` : MODE_LABELS[b.dataset.mode];
    }
  }
  markdownModeEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) preview.setMode(b.dataset.mode);
  });
  registerCommand('markdown.showSource', () => preview.setMode('source'));
  registerCommand('markdown.showSplit', () => preview.setMode('split'));
  registerCommand('markdown.showPreview', () => preview.setMode('preview'));
  registerCommand('markdown.togglePreview', () => {
    const tab = editor.active;
    if (isPreviewable(tab)) preview.setMode(preview.modeOf(tab) === 'source' ? 'preview' : 'source');
  });
  registerKeybinding({ key: 'mod+shift+v', command: 'markdown.togglePreview' });
  registerKeybinding({ key: 'mod+alt+v', command: 'markdown.showSplit' });

  registerCommand('workbench.openFolder', () => openFolder());
  registerCommand('workbench.closeFolder', async () => {
    if (await editor.closeAll()) await setFolder(null);
  });

  registerCommand('workbench.action.toggleSidebarVisibility', () => {
    const hadFocus = document.getElementById('sidebar').contains(document.activeElement);
    layout.setSidebarVisible(!layout.sidebarVisible);
    if (hadFocus) editor.focus();
  });

  // Show a side bar view, or if it already has focus, go back to the editor.
  const toggleView = (view, focusView) => {
    if (layout.sidebarVisible && layout.sidebarView === view && document.getElementById('sidebar').contains(document.activeElement)) {
      editor.focus();
      return;
    }
    layout.showView(view);
    focusView();
  };
  registerCommand('workbench.view.explorer', () => toggleView('explorer', () => explorer.focus()));
  registerCommand('workbench.view.db', () => toggleView('db', () => document.querySelector('#db-view .db-tree')?.focus()));
  registerCommand('workbench.view.debug', () =>
    toggleView('debug', () => {
      debugView.refreshConfigurations();
      document.querySelector('#debug-view .debug-select')?.focus();
    })
  );

  registerCommand('workbench.action.togglePanel', () => (layout.panelVisible ? terminal.hide() : layout.panelView === 'terminal' ? terminal.show() : layout.setPanelVisible(true)));
  registerCommand('workbench.action.terminal.toggleTerminal', () => (layout.panelVisible && layout.panelView === 'terminal' ? terminal.hide() : terminal.show()));
  registerCommand('workbench.action.terminal.new', () => terminal.create());
  registerCommand('workbench.action.terminal.kill', () => terminal.kill());
  registerCommand('workbench.action.terminal.clear', () => terminal.clear());
  registerCommand('workbench.action.terminal.focus', () => terminal.show());
  registerCommand('workbench.debug.action.toggleRepl', () => {
    if (layout.panelVisible && layout.panelView === 'debug') return terminal.hide();
    layout.showPanel('debug');
    debugConsole.focus();
    return undefined;
  });
  registerCommand('workbench.actions.view.problems', () => {
    if (layout.panelVisible && layout.panelView === 'problems') return terminal.hide();
    layout.showPanel('problems');
    return undefined;
  });

  registerCommand('file.new', () => editor.newUntitled());
  registerCommand('file.save', () => editor.save());
  registerCommand('file.saveAs', () => editor.saveAs());
  registerCommand('file.saveAll', () => editor.saveAll());
  // With no editors open, Cmd/Ctrl+W closes the window.
  registerCommand('editor.close', () => (editor.tabs.length ? editor.close() : window.close()));
  registerCommand('workbench.action.nextEditor', () => editor.next(1));
  registerCommand('workbench.action.previousEditor', () => editor.next(-1));
  registerCommand('editor.find', () => editor.find());
  registerCommand('editor.replace', () => editor.find());
  registerCommand('editor.toggleComment', () => editor.toggleComment());
  registerCommand('editor.gotoLine', () => editor.gotoLine());
  registerCommand('editor.action.toggleWordWrap', () => flashStatus(`Word wrap ${editor.toggleWordWrap() ? 'on' : 'off'}`));

  // --- code intelligence (language servers) ---------------------------------------

  const activeText = () => (editor.active?.kind === 'text' ? editor.active : null);
  const noServer = () => message('No language server for this file.', 'Completion, diagnostics and navigation work in C#, JavaScript/TypeScript, Python, YAML and Dockerfile files.');

  registerCommand('editor.action.triggerSuggest', () => activeText() && startCompletion(editor.view));
  registerCommand('editor.action.revealDefinition', () => {
    if (!activeText()) return;
    if (!lsp.goToDefinition()) noServer();
  });
  registerCommand('editor.action.formatDocument', () => {
    if (!activeText()) return;
    if (!lsp.format()) noServer();
  });
  registerCommand('editor.action.marker.next', () => activeText() && nextDiagnostic(editor.view));

  registerCommand('editor.action.goToReferences', async () => {
    if (!activeText()) return;
    if (!lsp.activePlugin()) return noServer();
    const root = explorer.rootPath;
    const picked = await quickPick(
      lsp.references().then((list) =>
        (list || []).map((r) => ({ label: r.text || '(empty line)', description: `${root && r.path && isEqualOrParent(r.path, root) ? relative(root, r.path) : r.path}:${r.line}`, ...r }))
      ),
      { title: 'References', placeholder: 'Go to a reference' }
    );
    if (picked?.path) await editor.openLocation(picked.path, picked.line, { column: picked.column });
    return undefined;
  });

  registerCommand('editor.action.rename', async () => {
    const tab = activeText();
    if (!tab) return;
    if (!lsp.activePlugin()) return noServer();
    const state = editor.view.state;
    const word = state.wordAt(state.selection.main.head);
    if (!word) return;
    const current = state.sliceDoc(word.from, word.to);
    const newName = await inputBox({ title: `Rename '${current}'`, value: current, prompt: 'Enter the new name, then press Enter (Escape to cancel)', validate: (v) => (v.trim() ? null : 'The name cannot be empty.') });
    if (!newName || newName === current) return;
    try {
      const edit = await lsp.rename(newName.trim());
      const changed = await applyWorkspaceEdit(edit);
      if (!changed) await message(`'${current}' cannot be renamed here.`);
    } catch (err) {
      await message('Rename failed', err.message || String(err), ['OK'], 'error');
    }
    return undefined;
  });

  /** Apply a WorkspaceEdit: open files change in their tabs (undoable), others on disk. */
  async function applyWorkspaceEdit(edit) {
    const byPath = editsByPath(edit);
    for (const [path, edits] of byPath) {
      const tab = editor.tabForPath(path);
      if (tab) {
        editor.updateTab(tab, (state) => ({
          changes: edits
            .map((e) => ({ from: fromPosition(state.doc, e.range.start), to: fromPosition(state.doc, e.range.end), insert: e.newText }))
            .sort((a, b) => a.from - b.from),
          userEvent: 'input.rename',
        }));
      } else {
        const result = await api.fs.readFile(path);
        if (result.content !== undefined) await api.fs.writeFile(path, applyTextEdits(result.content, edits));
      }
    }
    return byPath.size;
  }

  registerCommand('longhand.lsp.restart', () => lsp.restart());
  registerCommand('longhand.lsp.showLog', async () => {
    const servers = await api.lsp.status();
    const parts = [
      ...servers.map((s) => `== ${s.label} (${s.state}) — ${s.root}\n${s.log.join('\n')}`),
      '== Longhand',
      ...lsp.log,
      ...lsp.failedServers().map((e) => `${e.label}: ${e.error}`),
    ];
    editor.openDocument({ key: 'lsp-log', name: 'Language Servers.log', description: 'output', content: parts.join('\n'), icon: 'output' });
  });

  // --- diffs ---------------------------------------------------------------------------

  const fileForDiff = () => {
    const tab = editor.active;
    return tab?.kind === 'text' ? tab.path : tab?.targetPath || null;
  };
  const diffError = (err) => message('Cannot compare', err.message, ['OK'], 'warning');
  registerCommand('diff.compareWithHead', async () => {
    const path = fileForDiff();
    if (!path) return message('Open a file to compare it.');
    return diffs.compareWithRef(path, 'HEAD').catch(diffError);
  });
  registerCommand('diff.compareWithRevision', async () => {
    const path = fileForDiff();
    if (!path) return message('Open a file to compare it.');
    return diffs.compareWithRevision(path).catch(diffError);
  });
  registerCommand('diff.showChanges', () => diffs.showChanges().catch(diffError));

  // --- comments and Claude Code ------------------------------------------------------------

  registerCommand('annotations.addComment', () => {
    const tab = activeText();
    if (!tab?.path) return;
    const state = editor.view.state;
    const sel = state.selection.main;
    const first = state.doc.lineAt(sel.from).number;
    const last = state.doc.lineAt(sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to).number;
    annotations.draft(tab.path, first, last);
  });
  registerCommand('annotations.clear', () => annotations.clear());

  /** The user's selection in Claude Code's terms (0-based lines and characters, end exclusive). */
  function selectionForIde() {
    const tab = activeText();
    if (!tab?.path) return null;
    const state = editor.view.state;
    const sel = state.selection.main;
    const pos = (offset) => {
      const line = state.doc.lineAt(offset);
      return { line: line.number - 1, character: offset - line.from };
    };
    return {
      text: state.sliceDoc(sel.from, sel.to),
      filePath: tab.path,
      fileUrl: pathToUri(tab.path),
      selection: { start: pos(sel.from), end: pos(sel.to), isEmpty: sel.empty },
    };
  }

  let latestSelection = null;
  let lastSentSelection = '';
  let selectionTimer = 0;
  editor.on('status', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      const value = selectionForIde();
      if (!value) return;
      latestSelection = value;
      const key = JSON.stringify(value);
      if (key === lastSentSelection) return;
      lastSentSelection = key;
      api.ide.notify('selection_changed', value);
    }, 100);
  });

  // Point Claude Code at these lines (an @-mention of them in its prompt).
  registerCommand('claude.sendSelection', () => {
    const value = selectionForIde();
    if (!value) return;
    const { start, end } = value.selection;
    const lastLine = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
    api.ide.notify('at_mentioned', { filePath: value.filePath, lineStart: start.line, lineEnd: lastLine });
  });

  // Connect an Agent: Claude Code in the terminal, Claude Code in every project (MCP), Claude Desktop.
  const agentSetup = new AgentSetupView({ editor, terminal, message: (text, detail) => message(text, detail), home: info.homedir });
  registerCommand('agent.setup', () => agentSetup.open());
  registerCommand('agent.copySetup', async () => {
    const { claudeCodeCommand } = await api.agentSetup.info();
    api.app.copyText(claudeCodeCommand);
    await message('MCP setup command copied', `${claudeCodeCommand}\n\nOr run \`claude\` in Longhand's terminal: Claude Code connects to Longhand by itself (/ide). Agent → Connect Claude Code or Claude Desktop… shows every way.`);
  });

  // --- search (⌘K): files, symbols, text, commands --------------------------------------------

  const palette = new SearchPalette({
    getRoot: () => explorer.rootPath,
    activeFile: () => (editor.active?.kind === 'text' ? editor.active.path : null),
    openFile: (path) => editor.openFile(path, { focus: true }),
    openLocation: (path, line, options) => editor.openLocation(path, line, options),
    documentSymbols: (path) => lsp.documentSymbols(path),
    workspaceSymbols: (query) => lsp.workspaceSymbols(query),
    commands: () => PALETTE_COMMANDS,
  });
  registerCommand('workbench.action.search', (query = '') => palette.open({ mode: 'all', query }));
  registerCommand('workbench.action.quickOpen', () => palette.open({ mode: 'files' }));
  registerCommand('workbench.action.showCommands', () => palette.open({ mode: 'commands' }));
  registerCommand('workbench.action.gotoSymbol', () => palette.open({ mode: 'symbols' }));
  registerCommand('workbench.action.showAllSymbols', () => palette.open({ query: '#' }));
  registerCommand('workbench.action.findInFiles', () => {
    const tab = editor.active;
    const sel = tab?.kind === 'text' ? editor.view.state.sliceDoc(editor.view.state.selection.main.from, editor.view.state.selection.main.to) : '';
    palette.open({ mode: 'text', query: sel && !sel.includes('\n') ? sel : '' });
  });
  registerKeybinding({ key: 'mod+k', command: 'workbench.action.search' });
  registerKeybinding({ key: 'mod+p', command: 'workbench.action.quickOpen' });
  registerKeybinding({ key: 'mod+shift+p', command: 'workbench.action.showCommands' });
  registerKeybinding({ key: 'mod+t', command: 'workbench.action.showAllSymbols' });
  registerKeybinding({ key: 'mod+shift+f', command: 'workbench.action.findInFiles' });
  registerKeybinding({ key: 'mod+shift+o', command: 'workbench.action.gotoSymbol', when: () => editor.active?.lang?.id !== 'http' });
  document.getElementById('search-pill').addEventListener('click', () => executeCommand('workbench.action.search'));
  document.getElementById('activity-search').addEventListener('click', () => executeCommand('workbench.action.findInFiles'));

  // The Outline (explorer) and the breadcrumb's symbol: the symbols of the file in front.
  const outlineEl = document.getElementById('outline');
  const outlineList = document.getElementById('outline-list');
  let outline = { path: null, symbols: [] };
  let outlineTimer = null;
  const SYMBOL_GLYPHS = { heading: '#', function: 'ƒ', method: 'ƒ', constructor: 'ƒ', class: 'C', struct: 'S', interface: 'I', enum: 'E', type: 'T', variable: 'v', constant: 'c', property: 'p', field: 'p', module: '{}', namespace: '{}' };
  document.getElementById('outline-header').addEventListener('click', () => outlineEl.classList.toggle('collapsed'));
  async function loadOutline() {
    clearTimeout(outlineTimer);
    const tab = editor.active;
    const path = tab?.kind === 'text' && tab.path ? tab.path : null;
    if (!path) {
      outline = { path: null, symbols: [] };
      outlineEl.classList.add('hidden');
      breadcrumbSymbol = null;
      return;
    }
    if (outline.path !== path) outline = { path, symbols: [] };
    const symbols = await lsp.documentSymbols(path).catch(() => []);
    if (editor.active !== tab) return;
    outline = { path, symbols: symbols.filter((s) => s.depth < 3) };
    renderOutline();
    updateCurrentSymbol(true);
  }
  function renderOutline() {
    // Files without symbols (.http, plain text...) leave the room to the tree. A Markdown file lists its headings.
    outlineEl.classList.toggle('hidden', !outline.path || !outline.symbols.length);
    const rows = outline.symbols.slice(0, 400).map((s, i) => {
      const row = document.createElement('div');
      row.className = 'outline-row';
      row.dataset.index = String(i);
      row.style.paddingLeft = `${12 + s.depth * 14}px`;
      row.title = `${s.name}${s.detail ? ` ${s.detail}` : ''} · line ${s.line}`;
      const glyph = document.createElement('span');
      glyph.className = `symbol-glyph kind-${s.kind}`;
      glyph.textContent = SYMBOL_GLYPHS[s.kind] || '·';
      const name = document.createElement('span');
      name.className = 'outline-name';
      name.textContent = s.name;
      const line = document.createElement('span');
      line.className = 'outline-line';
      line.textContent = String(s.line);
      row.append(glyph, name, line);
      row.addEventListener('click', async () => {
        await editor.openLocation(outline.path, s.line, { focus: true });
        preview.revealLine(s.line); // a Markdown heading, also in the preview
      });
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'outline-empty';
      empty.textContent = 'No symbols in this file.';
      rows.push(empty);
    }
    outlineList.replaceChildren(...rows);
  }
  /** The innermost symbol around the cursor: highlighted in the Outline, shown in the breadcrumb. */
  function updateCurrentSymbol(force = false) {
    const tab = editor.active;
    if (!tab || tab.kind !== 'text' || tab.path !== outline.path) return;
    const line = editor.view.state.doc.lineAt(editor.view.state.selection.main.head).number;
    let best = -1;
    outline.symbols.forEach((s, i) => {
      if (s.line <= line && line <= Math.max(s.endLine, s.line) && (best < 0 || s.depth >= outline.symbols[best].depth)) best = i;
    });
    const s = best >= 0 ? outline.symbols[best] : null;
    const next = s ? { name: s.name, kind: s.kind, glyph: SYMBOL_GLYPHS[s.kind] || '·' } : null;
    if (!force && JSON.stringify(next) === JSON.stringify(breadcrumbSymbol)) return;
    breadcrumbSymbol = next;
    for (const row of outlineList.querySelectorAll('.outline-row')) row.classList.toggle('current', Number(row.dataset.index) === best);
    renderBreadcrumb();
  }
  // Edits change the symbols: read them again once typing pauses.
  editor.on('dirty', () => {
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(loadOutline, 900);
  });

  // --- source control commands --------------------------------------------------------------

  const validBranch = (v) => (/^(?!-)(?!.*\.\.)(?!.*\/$)[A-Za-z0-9_./-]+$/.test(v.trim()) && !v.trim().endsWith('.lock') ? null : 'Not a valid branch name.');
  const gitError = (err) => {
    const text = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    dialogMessage('Git', text, ['OK'], 'warning');
  };

  /** A change of the Source Control view, as a diff: staged ones against HEAD, others against the index. */
  async function openChange(file, group) {
    const path = git.abs(file.path);
    if (group === 'conflicts') return editor.openFile(path);
    const name = basename(path);
    if (group === 'staged') {
      const [original, modified] = await Promise.all([git.contentAt(file.oldPath ? git.abs(file.oldPath) : path), git.contentAt(path, { index: true })]);
      if (original === null || modified === null) return editor.openFile(path);
      return editor.openDiff({ key: `scm:staged:${path}`, targetPath: path, name, description: 'HEAD ↔ Staged', original, modified, variant: 'staged' });
    }
    const original = file.status === 'U' ? '' : await git.contentAt(path, { index: true });
    if (original === null) return editor.openFile(path);
    const modified = file.status === 'D' ? '' : editor.tabForPath(path) ? editor.textOf(editor.tabForPath(path)) : ((await api.fs.readFile(path)).content ?? '');
    return editor.openDiff({ key: `scm:changes:${path}`, targetPath: path, name, description: file.status === 'U' ? 'New file' : 'Staged ↔ Working Tree', original, modified, live: file.status !== 'D' && !editor.tabForPath(path)?.dirty, variant: 'changes' });
  }

  async function switchBranch() {
    if (!git.root) return flashStatus(explorer.rootPath ? 'Not a git repository' : 'Open a folder first');
    const [branches, trees] = await Promise.all([git.branches(), git.worktrees()]);
    const s = git.state;
    const items = [
      { label: 'Create New Branch...', icon: 'add', run: 'create' },
      { label: 'Add Worktree...', icon: 'new-folder', run: 'worktree' },
      ...trees.filter((w) => !w.current).map((w) => ({ label: w.branch || basename(w.path), description: `worktree · ${tildify(w.path)}`, icon: 'folder-opened', run: 'open', path: w.path })),
      ...branches
        .filter((b) => !b.remote)
        .map((b) => ({ label: b.name, description: `${b.current ? 'current · ' : b.worktree ? `in worktree ${tildify(b.worktree)} · ` : ''}${b.sha} · ${b.when}`, icon: b.current ? 'check' : 'git-branch', run: 'switch', branch: b })),
      ...branches.filter((b) => b.remote).map((b) => ({ label: b.name, description: `remote · ${b.sha} · ${b.when}`, icon: 'cloud', run: 'switch', branch: b })),
    ];
    const picked = await quickPick(items, { title: `${s.name}: switch branch or worktree`, placeholder: 'Pick a branch or a worktree, or type to filter' });
    if (!picked) return;
    if (picked.run === 'create') return createBranch();
    if (picked.run === 'worktree') return addWorktree();
    if (picked.run === 'open') return openFolder(picked.path);
    const b = picked.branch;
    if (b.current) return;
    if (b.worktree) {
      const choice = await dialogMessage(`${b.name} is checked out in another worktree.`, tildify(b.worktree), ['Open That Worktree', 'Cancel']);
      if (choice === 0) await openFolder(b.worktree);
      return;
    }
    await git.switchBranch(b.name);
    flashStatus(`Switched to ${b.remote ? b.name.replace(/^[^/]+\//, '') : b.name}`);
  }

  async function createBranch() {
    if (!git.root) return;
    const name = await inputBox({ title: 'Create Branch', prompt: `A new branch from ${branchLabel(git.state)}, checked out here`, placeholder: 'feature/my-change', validate: validBranch });
    if (!name) return;
    await git.switchBranch(name.trim(), { create: true });
    flashStatus(`Switched to a new branch ${name.trim()}`);
  }

  async function addWorktree() {
    const s = git.state;
    if (!s) return flashStatus('Not a git repository');
    const name = await inputBox({ title: 'Add Worktree', prompt: `A new branch for the worktree, from ${branchLabel(s)}`, placeholder: 'feature/my-change', validate: validBranch });
    if (!name) return;
    const suggested = join(dirname(s.worktree.mainPath), `${s.name}-${name.trim().replace(/[\\/]/g, '-')}`);
    const where = await inputBox({ title: 'Add Worktree', prompt: 'The worktree\'s folder', value: suggested, validate: (v) => (v.trim() ? null : 'Choose a folder.') });
    if (!where) return;
    const res = await git.addWorktree({ path: where.trim(), newBranch: name.trim() });
    await scmView.loadWorktrees();
    const choice = await dialogMessage(`Worktree created on branch ${name.trim()}.`, tildify(res.path), ['Open in This Window', 'Not Now']);
    if (choice === 0) await openFolder(res.path);
  }

  async function pickWorktree() {
    if (!git.root) return flashStatus('Not a git repository');
    const trees = await git.worktrees();
    const picked = await quickPick(
      [
        ...trees.map((w) => ({ label: w.branch || basename(w.path), description: `${w.current ? 'this window · ' : w.main ? 'main checkout · ' : ''}${tildify(w.path)}`, icon: w.current ? 'check' : 'folder-opened', path: w.path, current: w.current })),
        { label: 'Add Worktree...', icon: 'add', add: true },
      ],
      { title: `${git.state.name}: worktrees`, placeholder: 'Open a worktree in this window' }
    );
    if (!picked || picked.current) return;
    if (picked.add) return addWorktree();
    await openFolder(picked.path);
  }

  async function removeWorktree(w) {
    const choice = await dialogMessage(`Remove the worktree ${w.branch ? `of ${w.branch}` : tildify(w.path)}?`, `Its folder ${tildify(w.path)} is deleted; the branch stays.`, ['Remove', 'Cancel'], 'warning');
    if (choice !== 0) return;
    try {
      await git.removeWorktree(w.path);
    } catch (err) {
      if (!/modified or untracked|is dirty|--force/i.test(err.message)) throw err;
      const force = await dialogMessage('The worktree has changes that are not committed.', 'Remove it anyway? Those changes are lost.', ['Remove Anyway', 'Cancel'], 'warning');
      if (force !== 0) return;
      await git.removeWorktree(w.path, true);
    }
    await scmView.loadWorktrees();
  }

  const scmView = new ScmView({
    git,
    actions: {
      openFile: (path) => editor.openFile(path),
      openChange: (file, group) => openChange(file, group).catch(gitError),
      confirm: async (text, detail, button) => (await dialogMessage(text, detail, [button, 'Cancel'], 'warning')) === 0,
      error: gitError,
      switchBranch: () => switchBranch().catch(gitError),
      addWorktree: () => addWorktree().catch(gitError),
      openWorktree: (path) => openFolder(path),
      removeWorktree: (w) => removeWorktree(w).catch(gitError),
      tildify: (p) => tildify(p),
    },
  });

  registerCommand('workbench.view.scm', () =>
    toggleView('scm', () => {
      scmView.loadWorktrees();
      git.refresh();
      document.querySelector('#scm-view .scm-message')?.focus();
    })
  );
  registerCommand('git.refresh', () => git.refresh());
  registerCommand('git.switchBranch', () => switchBranch().catch(gitError));
  registerCommand('git.createBranch', () => createBranch().catch(gitError));
  registerCommand('git.addWorktree', () => addWorktree().catch(gitError));
  registerCommand('git.openWorktree', () => pickWorktree().catch(gitError));
  registerCommand('git.commit', () => {
    layout.showView('scm');
    document.querySelector('#scm-view .scm-message')?.focus();
  });
  registerKeybinding({ key: 'mod+shift+g', command: 'workbench.view.scm' });
  document.getElementById('repo-pill').addEventListener('click', () => executeCommand('git.switchBranch'));

  // --- database commands ------------------------------------------------------------------

  registerCommand('db.addConnection', () => connectionForm.open());
  registerCommand('db.newQuery', () => queries.newQuery().catch((err) => flashStatus(cleanError(err))));
  registerCommand('db.runQuery', () => {
    const tab = queryTab();
    if (tab) queries.run(tab).catch((err) => flashStatus(cleanError(err)));
  });
  registerCommand('db.selectConnection', () => {
    const tab = queryTab();
    if (tab) queries.choose(tab).catch((err) => flashStatus(cleanError(err)));
  });

  // --- HTTP commands --------------------------------------------------------------------

  const needHttp = () => {
    const tab = httpTab();
    if (!tab) flashStatus('Open a .http or .rest file');
    return tab;
  };
  registerCommand('http.send', () => {
    const tab = needHttp();
    if (tab) sendHttp(tab.path, { line: cursorLine() }).catch(() => {});
  });
  registerCommand('http.sendAll', () => {
    const tab = needHttp();
    if (tab) sendHttp(tab.path, { all: true }).catch(() => {});
  });
  registerCommand('http.copyCurl', () => {
    const tab = needHttp();
    if (tab) copyCurl(tab.path, { line: cursorLine() }).catch((err) => flashStatus(err.message));
  });
  registerCommand('http.cancel', () => http.cancel());
  registerCommand('http.showPanel', () => layout.showPanel('http'));
  /** Move the cursor to the next (+1) or previous (-1) request of the file. */
  const goToRequest = (direction) => {
    if (!httpTab()) return;
    const requests = scanRequests(editor.view.state.doc);
    const line = cursorLine();
    const target = direction > 0 ? requests.find((r) => r.line > line) : [...requests].reverse().find((r) => r.line < line);
    if (target) editor.openLocation(httpTab().path, target.line);
  };
  registerCommand('http.nextRequest', () => goToRequest(1));
  registerCommand('http.previousRequest', () => goToRequest(-1));
  registerCommand('http.goToRequest', async () => {
    const tab = needHttp();
    if (!tab) return;
    const picked = await quickPick(
      scanRequests(editor.view.state.doc).map((r) => ({ label: `${r.method} ${r.url}`, description: [r.name ? `@${r.name}` : '', r.title, `line ${r.line}`].filter(Boolean).join(' · '), line: r.line })),
      { title: 'Go to Request', placeholder: 'Type to filter the requests of this file' }
    );
    if (picked) editor.openLocation(tab.path, picked.line);
  });
  registerCommand('http.selectEnvironment', async () => {
    const path = httpTab()?.path || lastHttpFile;
    if (!path) return flashStatus('Open a .http or .rest file first');
    const current = http.environment;
    const picked = await quickPick(
      http.requests(path).then(({ environments }) => [
        { label: 'No Environment', env: null, description: current ? '' : 'selected' },
        ...environments.map((env) => ({ label: env, env, description: env === current ? 'selected' : '' })),
      ]),
      { title: 'HTTP Environment', placeholder: 'Variables from .env files, http-client.env.json or the httpyac config' }
    );
    if (picked) {
      http.setEnvironment(picked.env);
      renderStatus();
    }
    return undefined;
  });

  // --- run and debug ------------------------------------------------------------------

  /** The configurations shown in Run and Debug: longhand.json's and its compounds, then "current file". */
  async function debugConfigurations() {
    const found = await readRunConfig(explorer.rootPath);
    const list = configurationsOf(found?.config);
    const compounds = compoundsOf(found?.config, list);
    const current = currentFileConfiguration(activeText()?.lang);
    if (current && !list.some((c) => c.name === current.name)) list.push(current);
    return [...list, ...compounds];
  }

  async function saveBeforeRun() {
    const tab = activeText();
    // Save before running.
    if (tab?.untitled && !(await editor.saveAs(tab))) return false;
    return editor.saveAllNamed();
  }

  /**
   * Run the current file (or a configuration) in the Run terminal, without the debugger.
   * `interactive`: explain problems in dialogs (a person) or throw them (an agent).
   */
  async function runWithoutDebugging(name, { interactive = true } = {}) {
    const message = interactive ? dialogMessage : (text, detail) => Promise.reject(new Error(detail ? `${text} ${detail}` : text));
    const hadEditorFocus = editor.hasFocus || document.activeElement?.id === 'run-button';
    if (!(await saveBeforeRun())) return null;
    const tab = activeText();
    const root = explorer.rootPath;
    let found;
    let configs = [];
    try {
      found = await readRunConfig(root);
      configs = configurationsOf(found?.config);
    } catch (err) {
      const choice = await message('Cannot run', err.message, root ? ['Open Run Configuration', 'Cancel'] : ['OK']);
      if (root && choice === 0) executeCommand('workbench.action.debug.configure');
      return null;
    }
    const config = name ? configs.find((c) => c.name === name) : null;
    let command;
    let cwd;
    if (config && config.request === 'launch') {
      const resolved = substituteConfiguration(config, variablesFor({ file: tab?.path, root, homedir: info.homedir }));
      const venv = root && (await api.fs.exists(join(join(join(root, '.venv'), 'bin'), 'python'))) ? join(join(join(root, '.venv'), 'bin'), 'python') : undefined;
      command = commandForConfiguration(resolved, { platform: info.platform, ...(venv ? { python: venv } : {}) });
      cwd = resolved.cwd;
    } else {
      let resolved;
      try {
        resolved = resolveRunCommand({ config: found?.config, language: tab?.lang, file: tab?.path, root, homedir: info.homedir, platform: info.platform });
      } catch (err) {
        const choice = await message('Cannot run', err.message, root ? ['Open Run Configuration', 'Cancel'] : ['OK']);
        if (root && choice === 0) executeCommand('workbench.action.debug.configure');
        return null;
      }
      if (!resolved) {
        const what = tab ? `Longhand doesn't know how to run ${tab.lang.name} files.` : 'Open a file to run it.';
        if (!root) return message(what, `Open a folder and add a "run" command to ${CONFIG_FILE} at its root.`);
        const choice = await message(what, `Add a "run" command to ${CONFIG_FILE} at the root of the folder.`, ['Configure...', 'Cancel']);
        if (choice === 0) executeCommand('workbench.action.debug.configure');
        return null;
      }
      command = resolved.command;
      cwd = resolved.cwd;
    }
    await terminal.run(command, cwd);
    if (hadEditorFocus) editor.focus();
    return { command, cwd };
  }

  /** Start debugging the configuration named `name` (default: the one selected in Run and Debug). */
  async function startDebugging(name = debugView.selected, { interactive = true } = {}) {
    const message = interactive ? dialogMessage : (text, detail) => Promise.reject(new Error(detail ? `${text} ${detail}` : text));
    if (!(await saveBeforeRun())) return null;
    const tab = activeText();
    const root = explorer.rootPath;
    let configs;
    try {
      configs = await debugConfigurations();
    } catch (err) {
      const choice = await message('Cannot debug', err.message, root ? ['Open longhand.json', 'Cancel'] : ['OK']);
      if (root && choice === 0) executeCommand('workbench.action.debug.configure');
      return null;
    }
    let config = configs.find((c) => c.name === name);
    // A "current file" entry follows the active file's language.
    if (!config || (config.automatic && debugTypeFor(tab?.lang) !== config.type)) config = configs.find((c) => !c.automatic && c.name === name) || currentFileConfiguration(tab?.lang) || configs.find((c) => !c.automatic);
    if (!config) {
      await message(tab ? `Longhand can't debug ${tab.lang.name} files.` : 'Open a file to debug it.', 'Debugging works for C# (.NET), Python and JavaScript/TypeScript (Node.js). Configurations go in longhand.json.');
      return null;
    }
    const variables = variablesFor({ file: tab?.path, root, homedir: info.homedir });
    if (config.compound) {
      // Start each program of the compound, in order (e.g. the API before its client).
      const results = [];
      for (const name of config.configurations) {
        const part = configs.find((c) => c.name === name && !c.compound);
        const result = await startConfiguration({ ...substituteConfiguration(part, variables), compound: { name: config.name, stopAll: config.stopAll } }, { interactive });
        results.push(result);
        if (!result?.started) break;
      }
      return { started: results.every((r) => r?.started), configuration: config.name, sessions: results };
    }
    if (config.noDebug) return runWithoutDebugging(config.name, { interactive });
    if (config.automatic && !tab?.path) {
      await message('Open a file to debug it.');
      return null;
    }
    return startConfiguration(substituteConfiguration(config, variables), { interactive });
  }

  /** Start one session, next to those already running (a running one with the same name restarts). */
  async function startConfiguration(config, { interactive = true } = {}) {
    const running = debug.sessions.find((s) => s.name === config.name);
    if (running) {
      if (interactive) {
        const choice = await dialogMessage(`'${config.name}' is already running.`, 'Restart it?', ['Restart', 'Cancel']);
        if (choice !== 0) return { started: false, configuration: config.name, error: 'already running' };
      }
      await debug.stop(running, { siblings: false });
    }
    terminal.disposeExited();
    layout.showView('debug');
    if (config.type === 'dotnet' || config.request === 'attach') layout.showPanel('debug');
    try {
      const session = await debug.start(config);
      return { started: !!session, configuration: config.name, state: session?.state || 'inactive' };
    } catch (err) {
      layout.showPanel('debug');
      if (interactive) await dialogMessage(`Could not start debugging: ${config.name}`, err.message, ['OK'], 'error');
      return { started: false, configuration: config.name, error: err.message };
    }
  }

  /** Processes to attach to, the likely ones first; returns { pid, port, type }. */
  async function pickProcess(type) {
    const patterns = { dotnet: /dotnet|\.dll\b/i, node: /(^|[\\/\s])node(\.exe)?(\s|$)/i, python: /python/i };
    const typeOf = (p) => Object.keys(patterns).find((t) => patterns[t].test(`${p.name} ${p.command}`)) || null;
    const portOf = (p, t) => {
      if (t === 'node') {
        const m = /--inspect(?:-brk)?(?:=(?:[\w.-]+:)?(\d+))?/.exec(p.command);
        return m ? Number(m[1] || 9229) : null;
      }
      if (t === 'python') {
        const m = /debugpy.*--listen\s+(?:[\w.-]+:)?(\d+)/.exec(p.command);
        return m ? Number(m[1]) : null;
      }
      return null;
    };
    const items = api.dap.processes().then((list) =>
      list
        .map((p) => ({ ...p, kind: typeOf(p) }))
        .filter((p) => !/Longhand|Electron Helper/.test(p.command))
        .sort((a, b) => (type ? (b.kind === type) - (a.kind === type) : !!b.kind - !!a.kind) || b.pid - a.pid)
        .map((p) => ({ label: p.name, description: `${p.pid}${p.kind ? ` · ${DEBUG_TYPES[p.kind]}` : ''}`, detail: p.command, pid: p.pid, kind: p.kind, port: portOf(p, p.kind) }))
    );
    const picked = await quickPick(items, { title: type ? `Attach to a ${DEBUG_TYPES[type]} process` : 'Attach to Process', placeholder: 'Type to filter by name, pid or command line' });
    return picked ? { pid: picked.pid, port: picked.port, type: picked.kind } : null;
  }

  // F5: Continue when the focused session is paused, Start when nothing runs.
  // The ▶ of Run and Debug starts the selected configuration next to running ones.
  registerCommand('workbench.action.debug.start', () => {
    if (queryTab() && editor.hasFocus) return executeCommand('db.runQuery');
    if (debug.state === 'stopped') return debug.continue();
    if (debug.active) return undefined;
    return startDebugging();
  });
  registerCommand('workbench.action.debug.selectandstart', () => startDebugging(debugView.selected));
  registerCommand('workbench.action.debug.run', () => runWithoutDebugging(debugView.selected));
  registerCommand('workbench.action.run', () => runWithoutDebugging(debugView.selected));
  registerCommand('workbench.action.debug.stop', () => (debug.active ? debug.stop() : terminal.stopRun()));
  registerCommand('workbench.action.run.stop', () => terminal.stopRun());
  registerCommand('workbench.action.debug.restart', () => (debug.active ? debug.restart().catch(() => {}) : startDebugging()));
  registerCommand('workbench.action.debug.continue', () => debug.continue());
  registerCommand('workbench.action.debug.pause', () => debug.pause());
  registerCommand('workbench.action.debug.stepOver', () => debug.step('next'));
  registerCommand('workbench.action.debug.stepInto', () => debug.step('stepIn'));
  registerCommand('workbench.action.debug.stepOut', () => debug.step('stepOut'));
  registerCommand('editor.debug.action.toggleBreakpoint', () => {
    const tab = activeText();
    if (!tab?.path) return;
    const state = editor.view.state;
    const lines = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
    for (const line of lines) debug.toggleBreakpoint(tab.path, line);
  });
  registerCommand('workbench.debug.viewlet.action.removeAllBreakpoints', () => debug.clearBreakpoints());
  registerCommand('debug.attachToProcess', async () => {
    const picked = await pickProcess(null);
    if (!picked) return null;
    let type = picked.type;
    if (!type) {
      const choice = await quickPick(
        Object.entries(DEBUG_TYPES).map(([id, label]) => ({ label, type: id })),
        { title: 'Which debugger?', placeholder: 'The kind of program this process runs' }
      );
      if (!choice) return null;
      type = choice.type;
    }
    return startConfiguration({ name: `Attach to ${picked.pid}`, type, request: 'attach', processId: picked.pid, port: picked.port || undefined });
  });

  // Open the folder's longhand.json, creating it with suggested settings if needed.
  registerCommand('workbench.action.debug.configure', async () => {
    const root = explorer.rootPath;
    if (!root) return message('Open a folder first.', `${CONFIG_FILE} lives at the root of the opened folder.`);
    const path = join(root, CONFIG_FILE);
    if (!(await api.fs.exists(path))) {
      await api.fs.writeFile(path, await configTemplate({ root, language: activeText()?.lang || null, platform: info.platform }));
    }
    await editor.openFile(path);
    return undefined;
  });
  registerCommand('workbench.action.run.configure', () => executeCommand('workbench.action.debug.configure'));

  const runButton = document.getElementById('run-button');
  const debugButton = document.getElementById('debug-button');
  // In a .http file the ▷ sends the request at the cursor.
  runButton.addEventListener('click', () => executeCommand(httpTab() ? 'http.send' : queryTab() ? 'db.runQuery' : 'workbench.action.debug.run'));
  const dbConnectionButton = document.getElementById('db-connection-button');
  dbConnectionButton.addEventListener('click', () => executeCommand('db.selectConnection'));
  debugButton.addEventListener('click', () => executeCommand('workbench.action.debug.start'));

  // Claude Code's proposed changes: Accept / Reject in the title bar and a banner.
  const acceptButton = document.getElementById('diff-accept');
  const rejectButton = document.getElementById('diff-reject');
  const banner = document.getElementById('editor-banner');
  acceptButton.addEventListener('click', () => agent.resolveDiff(editor.active, true));
  rejectButton.addEventListener('click', () => agent.resolveDiff(editor.active, false));

  function updateEditorActions() {
    const tab = editor.active;
    renderMarkdownMode();
    const text = tab?.kind === 'text';
    runButton.classList.toggle('hidden', !text);
    runButton.title = httpTab() ? `Send Request (${keybindingLabel('http.send')})` : queryTab() ? `Run Query (${keybindingLabel('db.runQuery')})` : `Run Without Debugging (${keybindingLabel('workbench.action.debug.run')})`;
    const sqlTab = queryTab();
    dbConnectionButton.classList.toggle('hidden', !sqlTab);
    if (sqlTab) dbConnectionButton.textContent = queries.describe(sqlTab) || 'Choose a connection…';
    debugButton.classList.toggle('hidden', !text || !debugTypeFor(tab.lang));
    const proposed = !!agent?.isPendingDiff(tab);
    acceptButton.classList.toggle('hidden', !proposed);
    rejectButton.classList.toggle('hidden', !proposed);
    banner.classList.toggle('hidden', !proposed);
    if (proposed) {
      const textEl = document.createElement('span');
      textEl.textContent = `Claude Code proposes changes to ${tab.name}. Accept or reject each change, edit if you like, then Accept to apply.`;
      const accept = document.createElement('button');
      accept.className = 'button';
      accept.textContent = 'Accept';
      accept.addEventListener('click', () => agent.resolveDiff(editor.active, true));
      const reject = document.createElement('button');
      reject.className = 'button secondary';
      reject.textContent = 'Reject';
      reject.addEventListener('click', () => agent.resolveDiff(editor.active, false));
      banner.replaceChildren(textEl, accept, reject);
    }
  }

  // --- panel tabs -----------------------------------------------------------------

  document.querySelectorAll('#panel .panel-tab').forEach((tabEl) =>
    tabEl.addEventListener('click', () => {
      const view = tabEl.dataset.view;
      if (view === 'terminal') terminal.show();
      else layout.showPanel(view);
      if (view === 'debug') debugConsole.focus();
    })
  );

  // --- keybindings (the usual editor defaults) ----------------------------------

  // On Windows/Linux, Ctrl+S/W/N/O mean something to the shell; let them through
  // when the terminal has focus. (On macOS these use Cmd and never conflict.)
  const notInShell = () => isMac || !terminal.hasFocus;
  const inEditor = () => editor.hasFocus;
  const debugging = () => debug.active;
  const paused = () => debug.state === 'stopped';

  registerKeybinding({ key: 'mod+b', command: 'workbench.action.toggleSidebarVisibility' });
  registerKeybinding({ key: 'mod+shift+e', command: 'workbench.view.explorer' });
  registerKeybinding({ key: 'mod+shift+d', command: 'workbench.view.debug' });
  registerKeybinding({ key: 'ctrl+`', command: 'workbench.action.terminal.toggleTerminal' });
  registerKeybinding({ key: 'mod+j', command: 'workbench.action.togglePanel' });
  registerKeybinding({ key: 'mod+shift+y', command: 'workbench.debug.action.toggleRepl' });
  registerKeybinding({ key: 'mod+shift+m', command: 'workbench.actions.view.problems' });
  registerKeybinding({ key: 'ctrl+shift+`', command: 'workbench.action.terminal.new' });
  registerKeybinding({ key: 'mod+o', command: 'workbench.openFolder', when: notInShell });
  registerKeybinding({ key: 'mod+n', command: 'file.new', when: notInShell });
  registerKeybinding({ key: 'mod+s', command: 'file.save', when: notInShell });
  registerKeybinding({ key: 'mod+shift+s', command: 'file.saveAs' });
  registerKeybinding({ key: 'mod+alt+s', command: 'file.saveAll' });
  registerKeybinding({ key: 'mod+w', command: 'editor.close', when: notInShell });
  registerKeybinding({ key: 'ctrl+tab', command: 'workbench.action.nextEditor' });
  registerKeybinding({ key: 'ctrl+shift+tab', command: 'workbench.action.previousEditor' });
  registerKeybinding({ key: 'ctrl+g', command: 'editor.gotoLine', when: () => !terminal.hasFocus });
  // On a Mac, ⌥Z types a character. Where that is a Z with an accent or an ASCII symbol ("ż" on a
  // Polish keyboard, "<" on a Lithuanian one) people need it, so it is text and not the shortcut.
  const typesText = (key) => /^[!-/:-@[-`{-~źżž]$/i.test(key);
  registerKeybinding({ key: 'alt+z', command: 'editor.action.toggleWordWrap', when: (event) => !terminal.hasFocus && !typesText(event.key) });
  // These also exist as native menu accelerators; owning them here while the
  // editor has focus means a key press can never run them twice.
  registerKeybinding({ key: 'mod+f', command: 'editor.find', when: inEditor });
  registerKeybinding({ key: 'ctrl+h', mac: 'cmd+alt+f', command: 'editor.replace', when: inEditor });
  registerKeybinding({ key: 'mod+/', command: 'editor.toggleComment', when: inEditor });
  // Code intelligence.
  registerKeybinding({ key: 'ctrl+space', command: 'editor.action.triggerSuggest', when: inEditor });
  registerKeybinding({ key: 'f12', command: 'editor.action.revealDefinition', when: inEditor });
  registerKeybinding({ key: 'shift+f12', command: 'editor.action.goToReferences', when: inEditor });
  registerKeybinding({ key: 'f2', command: 'editor.action.rename', when: inEditor });
  registerKeybinding({ key: 'shift+alt+f', command: 'editor.action.formatDocument', when: inEditor });
  registerKeybinding({ key: 'f8', command: 'editor.action.marker.next', when: inEditor });
  // Run and debug.
  registerKeybinding({ key: 'f5', command: 'workbench.action.debug.start' });
  registerKeybinding({ key: 'ctrl+f5', command: 'workbench.action.debug.run' });
  registerKeybinding({ key: 'shift+f5', command: 'workbench.action.debug.stop' });
  registerKeybinding({ key: 'mod+shift+f5', command: 'workbench.action.debug.restart', when: debugging });
  registerKeybinding({ key: 'f6', command: 'workbench.action.debug.pause', when: () => debug.state === 'running' });
  registerKeybinding({ key: 'f9', command: 'editor.debug.action.toggleBreakpoint', when: inEditor });
  registerKeybinding({ key: 'f10', command: 'workbench.action.debug.stepOver', when: paused });
  registerKeybinding({ key: 'f11', command: 'workbench.action.debug.stepInto', when: paused });
  registerKeybinding({ key: 'shift+f11', command: 'workbench.action.debug.stepOut', when: paused });
  // SQL queries.
  registerKeybinding({ key: 'mod+enter', command: 'db.runQuery', when: () => !!queryTab() && editor.hasFocus });
  // HTTP requests (.http / .rest files).
  const inHttp = () => editor.hasFocus && !!httpTab();
  registerKeybinding({ key: 'mod+alt+r', command: 'http.send', when: () => !!httpTab() });
  registerKeybinding({ key: 'mod+alt+shift+r', command: 'http.sendAll', when: () => !!httpTab() });
  registerKeybinding({ key: 'mod+alt+c', command: 'http.copyCurl', when: () => !!httpTab() });
  registerKeybinding({ key: 'mod+shift+o', command: 'http.goToRequest', when: inHttp });
  registerKeybinding({ key: 'alt+]', command: 'http.nextRequest', when: inHttp });
  registerKeybinding({ key: 'alt+[', command: 'http.previousRequest', when: inHttp });
  // Comments, and pointing Claude Code at code.
  registerKeybinding({ key: 'mod+alt+k', command: 'claude.sendSelection', when: inEditor });
  registerKeybinding({ key: 'mod+alt+/', command: 'annotations.addComment', when: inEditor });

  // Button tooltips show the real shortcuts for this platform.
  document.getElementById('activity-explorer').title = `Explorer (${keybindingLabel('workbench.view.explorer')})`;
  document.getElementById('activity-debug').title = `Run and Debug (${keybindingLabel('workbench.view.debug')})`;
  runButton.title = `Run Without Debugging (${keybindingLabel('workbench.action.debug.run')})`;
  debugButton.title = `Start Debugging (${keybindingLabel('workbench.action.debug.start')})`;
  document.querySelector('#panel [data-action="newTerminal"]').title = `New Terminal (${keybindingLabel('workbench.action.terminal.new')})`;
  document.querySelector('#panel [data-action="hidePanel"]').title = `Hide Panel (${keybindingLabel('workbench.action.togglePanel')})`;
  document.getElementById('activity-db').title = 'Database';
  document.getElementById('activity-scm').title = `Source Control (${keybindingLabel('workbench.view.scm')})`;
  for (const [id, command, view] of [
    ['activity-explorer', 'workbench.view.explorer', 'explorer'],
    ['activity-scm', 'workbench.view.scm', 'scm'],
    ['activity-debug', 'workbench.view.debug', 'debug'],
    ['activity-db', 'workbench.view.db', 'db'],
  ]) {
    document.getElementById(id).addEventListener('click', () => {
      if (layout.sidebarVisible && layout.sidebarView === view) executeCommand('workbench.action.toggleSidebarVisibility');
      else executeCommand(command);
    });
  }

  // The title bar's layout toggles and the panel's Run pill.
  document.getElementById('toggle-sidebar-button').addEventListener('click', () => executeCommand('workbench.action.toggleSidebarVisibility'));
  document.getElementById('toggle-panel-button').addEventListener('click', () => executeCommand('workbench.action.togglePanel'));
  document.getElementById('toggle-sidebar-button').title = `Toggle Side Bar (${keybindingLabel('workbench.action.toggleSidebarVisibility')})`;
  document.getElementById('toggle-panel-button').title = `Toggle Panel (${keybindingLabel('workbench.action.togglePanel')})`;
  document.getElementById('panel-run-button').addEventListener('click', () => runButton.click());
  document.getElementById('panel-run-key').textContent = keybindingLabel('workbench.action.debug.run');
  document.getElementById('search-pill-key').textContent = keybindingLabel('workbench.action.search');
  document.getElementById('search-pill').title = `Search files, symbols, text and commands (${keybindingLabel('workbench.action.search')})`;
  document.getElementById('activity-search').title = `Search Text in Files (${keybindingLabel('workbench.action.findInFiles')})`;

  // Empty editor area: the mark of the app and a few shortcuts.
  const shortcuts = [
    ['Open Folder', 'workbench.openFolder'],
    ['New File', 'file.new'],
    ['Show Explorer', 'workbench.view.explorer'],
    ['Toggle Terminal', 'workbench.action.terminal.toggleTerminal'],
    ['Start Debugging', 'workbench.action.debug.start'],
    ['Run Without Debugging', 'workbench.action.debug.run'],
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
    renderBreadcrumb();
  }

  // The breadcrumb under the tabs: the file's folders, the file, and the symbol at the cursor.
  const breadcrumbEl = document.getElementById('breadcrumb');
  let breadcrumbSymbol = null;
  const crumbChevron = '<svg class="i crumb-sep" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>';
  function renderBreadcrumb() {
    const tab = editor.active;
    const path = tab?.kind === 'text' ? tab.path : null;
    breadcrumbEl.classList.toggle('hidden', !path);
    if (!path) return;
    const root = explorer.rootPath;
    const rel = root && isEqualOrParent(path, root) ? path.slice(root.length + 1) : path;
    const parts = rel.split(/[\\/]/).filter(Boolean);
    const nodes = [];
    parts.forEach((part, i) => {
      if (i) nodes.push(crumbChevron);
      const last = i === parts.length - 1;
      nodes.push(`<span class="crumb${last && !breadcrumbSymbol ? ' current' : ''}">${escapeHtml(part)}</span>`);
    });
    if (breadcrumbSymbol) nodes.push(crumbChevron, `<span class="crumb current"><span class="symbol-glyph kind-${breadcrumbSymbol.kind}">${breadcrumbSymbol.glyph}</span>${escapeHtml(breadcrumbSymbol.name)}</span>`);
    breadcrumbEl.innerHTML = nodes.join('');
  }
  const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // --- source control: the repository pill, the explorer's letters, the change marks ----------

  const BRANCH_SVG = '<svg class="i thick" width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.5" cy="5.5" r="2" /><circle cx="6.5" cy="18.5" r="2" /><circle cx="17.5" cy="7.5" r="2" /><path d="M6.5 7.5v9" /><path d="M17.5 9.5c0 4.5-5.5 4-10 7.5" /></svg>';
  const WORKTREE_SVG = '<svg class="i thick" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7.5" width="10" height="13" rx="2.5" /><path d="M9.5 3.5h8a3 3 0 0 1 3 3v9" /></svg>';
  const tildify = (p) => (info.homedir && p && (p === info.homedir || p.startsWith(`${info.homedir}/`) || p.startsWith(`${info.homedir}\\`)) ? `~${p.slice(info.homedir.length)}` : p);
  const branchLabel = (s) => s.branch || (s.sha ? `${s.sha.slice(0, 7)} (detached)` : 'no commits yet');

  function renderRepo(s) {
    const pill = document.getElementById('repo-pill');
    const name = s?.name || explorer.root?.name || 'Longhand';
    document.getElementById('repo-name').textContent = name;
    document.getElementById('repo-branch-group').classList.toggle('hidden', !s);
    document.getElementById('worktree-chip').classList.toggle('hidden', !s?.worktree.linked);
    if (s) document.getElementById('repo-branch').textContent = branchLabel(s);
    const label = s ? `Repository ${name}, branch ${branchLabel(s)}${s.worktree.linked ? ', checked out in a worktree' : ''}` : explorer.root ? `Folder ${name}, not a git repository` : 'No folder open';
    pill.setAttribute('aria-label', `${label}. Switch branch or worktree`);
    pill.title = s ? `${label}\n${tildify(s.root)}` : label;
    const chip = document.getElementById('explorer-branch-chip');
    chip.classList.toggle('hidden', !s);
    if (s) {
      chip.innerHTML = BRANCH_SVG;
      const text = document.createElement('span');
      text.textContent = branchLabel(s);
      chip.append(text);
      chip.title = `Branch ${branchLabel(s)}${s.worktree.linked ? ' (worktree)' : ''}`;
    }
    const badge = document.getElementById('scm-badge');
    const count = git.changeCount;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.classList.toggle('hidden', !count);
    document.getElementById('activity-scm').setAttribute('aria-label', `Source Control${count ? `, ${count} change${count === 1 ? '' : 's'}` : ''}`);
  }

  /** The text a tab's change marks compare with: the file at HEAD (none for new, untracked files). */
  async function loadGitBase(tab) {
    const s = git.state;
    if (tab.kind !== 'text') return;
    const inRepo = !!(s && tab.path && isEqualOrParent(tab.path, s.root));
    const rel = inRepo ? git.rel(tab.path) : null;
    const untracked = inRepo && s.untracked.some((f) => f.path === rel);
    const key = !inRepo || !s.sha || untracked ? 'none' : `${s.sha}`;
    if (tab.gitBaseKey === key) return;
    const first = tab.gitBaseKey === undefined;
    tab.gitBaseKey = key;
    const content = key === 'none' ? null : await git.contentAt(tab.path).catch(() => null);
    if (tab.gitBaseKey !== key || !editor.tabs.includes(tab)) return;
    if (content === null && first) return; // nothing to clear
    editor.updateTab(tab, { effects: setGitBase.of(content) });
  }

  git.onDidChange((s) => {
    renderRepo(s);
    explorer.setGitStatus(git.explorerStatus());
    for (const tab of editor.tabs) loadGitBase(tab);
    renderStatus();
  });
  window.addEventListener('focus', () => git.scheduleRefresh(50));

  let agentStatus = null;
  api.automation.onStatus((status) => {
    agentStatus = status;
    renderStatus();
  });
  api.automation.status().then((status) => {
    agentStatus = status;
    renderStatus();
  });

  const statusLeft = document.getElementById('statusbar-left');
  const statusRight = document.getElementById('statusbar-right');
  const item = (text, { icon, title, command, className } = {}) => {
    const el = document.createElement(command ? 'button' : 'span');
    el.className = `statusbar-item${className ? ` ${className}` : ''}`;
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
    const repo = git.state;
    if (repo) {
      const where = item('', { title: `${tildify(repo.root)}\nBranch ${branchLabel(repo)}${repo.upstream ? ` → ${repo.upstream}` : ''}${repo.ahead || repo.behind ? ` (${repo.ahead} ahead, ${repo.behind} behind)` : ''}`, command: 'git.switchBranch', className: 'repo-status' });
      where.innerHTML = BRANCH_SVG;
      where.append(document.createTextNode(`${repo.name} / ${branchLabel(repo)}${repo.ahead ? ` ↑${repo.ahead}` : ''}${repo.behind ? ` ↓${repo.behind}` : ''}`));
      left.push(where);
      if (repo.worktree.linked) {
        const tree = item('', { title: `A linked worktree of ${repo.name} (${tildify(repo.worktree.mainPath)})`, command: 'git.openWorktree', className: 'worktree-status' });
        tree.innerHTML = WORKTREE_SVG;
        const path = document.createElement('span');
        path.className = 'worktree-path';
        path.textContent = tildify(repo.worktree.path);
        tree.append(document.createTextNode('Worktree'), path);
        left.push(tree);
      }
    }
    const { errors, warnings } = lsp.counts();
    const problems = item('', { title: `Errors: ${errors}, Warnings: ${warnings}`, command: 'workbench.actions.view.problems', className: 'problems-status' });
    problems.append(icon('error'), document.createTextNode(` ${errors} `), icon('warning'), document.createTextNode(` ${warnings}`));
    left.push(problems);
    if (debug.active) {
      const name = debug.focused?.name || '';
      const others = debug.sessions.length - 1;
      const label = `${debug.state === 'stopped' ? 'Paused: ' : debug.state === 'starting' ? 'Starting: ' : ''}${name}${others ? ` (+${others})` : ''}`;
      left.push(item(label, { icon: debug.state === 'stopped' ? 'debug-pause' : 'debug-alt', title: `Debugging: ${debug.sessions.map((x) => `${x.name} (${x.state})`).join(', ')}`, command: 'workbench.view.debug', className: 'debug-status' }));
    }
    if (agentStatus?.enabled) {
      const clients = agentStatus.clients || [];
      const claude = clients.find((c) => /claude/i.test(c));
      const label = claude ? claude.replace(/\s*\(\/ide\)/, '') : clients.length ? `${clients.length} agent${clients.length > 1 ? 's' : ''}` : '';
      if (label) left.push(item(label, { icon: 'plug', title: `Connected: ${clients.join(', ')}`, command: 'agent.setup', className: 'agent-status' }));
      else left.push(item('', { icon: 'plug', title: 'Connect an agent: Claude Code or Claude Desktop', command: 'agent.setup', className: 'agent-connect' }));
    }
    statusLeft.replaceChildren(...left);

    const badge = document.getElementById('problems-badge');
    badge.textContent = String(errors + warnings);
    badge.classList.toggle('hidden', !(errors + warnings));

    const s = editor.status;
    const right = [];
    if (s) {
      const pos = `Ln ${s.line}, Col ${s.col}${s.selected ? ` (${s.selected} selected)` : ''}`;
      right.push(item(pos, { title: 'Go to Line/Column', command: 'editor.gotoLine' }));
      right.push(item(s.indent.useTabs ? `Tab Size: ${s.indent.size}` : `Spaces: ${s.indent.size}`, { title: 'Indentation' }));
      right.push(item(s.encoding, { title: 'Encoding' }));
      right.push(item(s.eol, { title: 'End of Line Sequence' }));
      right.push(item(s.language, { title: 'Language Mode' }));
      if (queryTab()) right.push(item(queries.describe(queryTab()) || 'No Connection', { icon: 'database', title: 'Connection of this query (click to change)', command: 'db.selectConnection', className: 'db-status' }));
      if (httpTab()) {
        const env = http.environment;
        right.push(item(env ? `Env: ${env}` : 'No Environment', { icon: 'server-environment', title: 'HTTP environment (click to change)', command: 'http.selectEnvironment', className: 'http-env-status' }));
      }
      const server = lsp.statusFor(editor.active);
      if (server) {
        // A dot (teal when ready) and the language server's name.
        right.push(
          item(server.label, {
            title: server.state === 'error' ? `${server.label}: ${server.error}\nClick for the log.` : `${server.label} language server: ${server.state}`,
            command: 'longhand.lsp.showLog',
            className: `lsp-status ${server.state}`,
          })
        );
      }
    }
    right.push(item('', { icon: 'terminal', title: `Toggle Terminal (${keybindingLabel('workbench.action.terminal.toggleTerminal')})`, command: 'workbench.action.terminal.toggleTerminal' }));
    statusRight.replaceChildren(...right);
  }
  function icon(name) {
    const el = document.createElement('span');
    el.className = `codicon codicon-${name}`;
    return el;
  }

  /** A short message in the status bar (e.g. "Copied as cURL"). */
  let flashTimer = 0;
  function flashStatus(text) {
    let el = document.getElementById('status-flash');
    if (!el) {
      el = document.createElement('span');
      el.id = 'status-flash';
      el.className = 'statusbar-item status-flash';
      statusLeft.after(el);
    }
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.add('hidden'), 4000);
  }
  let statusScheduled = false;
  lsp.onDidChange(() => {
    if (statusScheduled) return;
    statusScheduled = true;
    requestAnimationFrame(() => {
      statusScheduled = false;
      renderStatus();
    });
  });

  // Tools (debuggers, csharp-ls) are downloaded on first use: say so.
  api.tools.onProgress((text) => text && debug.print('console', `${text}\n`));

  // --- session -------------------------------------------------------------

  function saveSession() {
    if (restoring) return;
    const session = {
      folder: explorer.rootPath,
      files: editor.tabs.filter((t) => t.path).map((t) => t.path),
      active: editor.active?.path || null,
      breakpoints: debug.listBreakpoints().map(({ path, line, condition, enabled }) => ({ path, line, condition, enabled })),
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

  // --- the agent bridge ------------------------------------------------------------

  agent = createAgentHandlers({
    editor,
    explorer,
    terminal,
    layout,
    lsp,
    debug,
    annotations,
    diffs,
    info,
    openFolder: (path) => openFolder(path),
    run: async ({ debug: withDebugger, configuration }) => {
      if (withDebugger) {
        const result = await startDebugging(configuration || debugView.selected, { interactive: false });
        if (!result) throw new Error('Nothing to debug: open a file Longhand can debug, or name a configuration from longhand.json.');
        if (result.started === false) throw new Error(`Could not start debugging ${result.configuration}: ${result.error}`);
        await debug.waitForStop(1500);
        return { ...result, state: debug.state };
      }
      const result = await runWithoutDebugging(configuration, { interactive: false });
      if (!result) throw new Error('Nothing to run: open a file Longhand can run, or name a configuration from longhand.json.');
      const run = terminal.runInstance;
      await new Promise((r) => setTimeout(r, 1500));
      return { ...result, terminal: run ? terminal.instances.indexOf(run) + 1 : null, output: run ? terminal.tail(run, 60) : '' };
    },
    attach: (config) =>
      startConfiguration(config, { interactive: false }).then((r) => {
        if (!r.started) throw new Error(r.error);
        return r;
      }),
    selection: { current: () => selectionForIde(), latest: () => latestSelection },
    http,
    sendHttp: (path, options) => sendHttp(path, options),
    db,
    queries,
    tablePages,
    redisPages,
    dbView,
    selectTop: (profile, database, table, options) => selectTop(profile, database, table, options),
    onDiffsChanged: () => updateEditorActions(),
  });

  api.automation.onRequest(async (requestId, method, params, client) => {
    const handler = agent.handlers[method];
    if (!handler) {
      api.automation.respond(requestId, { error: { message: `Unknown tool "${method}".` } });
      return;
    }
    try {
      const result = await handler(params || {}, { requestId, client });
      api.automation.respond(requestId, { result: result ?? null });
    } catch (err) {
      api.automation.respond(requestId, { error: { message: err?.message || String(err) } });
    }
  });
  api.automation.onCancel((requestId) => agent.cancel(requestId));

  // --- wiring -------------------------------------------------------------

  editor.on('active', (tab) => {
    if (tab?.meta?.drawing) requestAnimationFrame(() => drawings.focusActive());
    preview.update();
    loadOutline();
    updateTitle();
    updateEditorActions();
    updateResponsePane();
    if (tab?.path) explorer.reveal(tab.path);
    if (tab?.kind === 'text') debugView.refreshConfigurations();
    saveSession();
  });
  editor.on('tabs', () => {
    updateEditorActions();
    saveSession();
  });
  editor.on('status', () => {
    renderStatus();
    updateCurrentSymbol();
    preview.changed();
  });
  editor.on('dirty', () => {
    updateTitle();
    api.window.setEdited(editor.dirtyTabs.length > 0);
  });
  debug.on('breakpoints', () => saveSession());

  // Folders/files opened while running (macOS: Finder, the Dock, `open -a Longhand <path>`).
  api.app.onOpenPaths(async (paths) => {
    const dir = paths.find((p) => p.isDirectory);
    if (dir) await openFolder(dir.path);
    for (const p of paths.filter((p) => !p.isDirectory)) await editor.openFile(p.path);
  });

  // Closing the window with unsaved changes: ask first.
  api.window.onRequestClose(async () => {
    await editor.flushViews(); // drawings write their pending edits
    const dirty = editor.dirtyTabs;
    if (dirty.length) {
      const choice = await editor.confirmSaveMany(dirty);
      if (choice === 2) return;
      if (choice === 0 && !(await editor.saveAll())) return;
    }
    await debug.stopAll().catch(() => {});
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
    if (session.folder === explorer.rootPath) {
      for (const bp of session.breakpoints || []) {
        if (bp?.path && Number.isInteger(bp.line)) debug.setBreakpoints(bp.path, [...debug.breakpointsFor(bp.path), { line: bp.line, condition: bp.condition || null, enabled: bp.enabled !== false, verified: null }]);
      }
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
  updateEditorActions();
  debugView.refreshConfigurations();

  if (layout.panelVisible) {
    if (layout.panelView === 'terminal') terminal.show();
    else layout.showPanel(layout.panelView);
  }
  if (editor.active) editor.focus();
  else if (explorer.root) explorer.focus();

  // Agents' requests wait until the workbench is ready.
  api.automation.ready();
  document.body.classList.add('ready');
}

main().catch((err) => {
  console.error(err);
  document.body.textContent = `Failed to start: ${err.message}`;
});
