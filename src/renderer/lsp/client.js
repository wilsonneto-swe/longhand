// Language services: completion, diagnostics, hover, signature help, go to definition,
// references, rename and formatting, from real, open-source language servers. The main
// process runs one server per
// kind and folder (src/main/services/lsp.js); here @codemirror/lsp-client talks to it.
//
// The editor keeps one CodeMirror view and swaps a state per tab, which destroys and
// recreates the LSP view plugin on every tab switch. So the workspace below keeps a file
// open on the server for as long as its tab exists, and resynchronises (with the full
// text when needed) whatever changed while the tab was in the background.
import {
  LSPClient,
  LSPPlugin,
  Workspace,
  serverCompletion,
  hoverTooltips,
  signatureHelp,
  jumpToDefinition,
  formatDocument,
} from '@codemirror/lsp-client';
import { ChangeSet, Text, Prec } from '@codemirror/state';
import { ViewPlugin, keymap } from '@codemirror/view';
import { acceptCompletion, completionStatus } from '@codemirror/autocomplete';
import { setDiagnostics } from '@codemirror/lint';
import { pathToUri, uriToPath, sameUri } from '../platform/uri.js';
import { dirname, isEqualOrParent } from '../platform/path.js';
import { languageForFile } from '../editor/languages.js';
import { dotenvCompletion, checkDotenv } from './dotenv.js';

const api = window.longhand;

// --- transport (IPC to the main process) ------------------------------------------------

const subscribers = new Map(); // server id -> Set(handler)
api.lsp.onMessage((id, json) => subscribers.get(id)?.forEach((handler) => handler(json)));

function ipcTransport(id) {
  const handlers = new Set();
  subscribers.set(id, handlers);
  return {
    send: (message) => api.lsp.send(id, message),
    subscribe: (handler) => handlers.add(handler),
    unsubscribe: (handler) => handlers.delete(handler),
  };
}

// --- helpers -------------------------------------------------------------------------------

/** Hover and completion docs are Markdown rendered to HTML: keep it inert. */
function sanitizeHTML(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,textarea,select,base').forEach((n) => n.remove());
  for (const node of template.content.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style' || name === 'href' || name === 'src' || name === 'srcset' || name === 'xlink:href') node.removeAttribute(attr.name);
    }
  }
  return template.innerHTML;
}

export function fromPosition(doc, position) {
  const line = doc.line(Math.min(Math.max((position?.line ?? 0) + 1, 1), doc.lines));
  return line.from + Math.min(Math.max(position?.character ?? 0, 0), line.length);
}

export function toPosition(doc, offset) {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };
const wholeDoc = (from, to) => ChangeSet.of([{ from: 0, to: from.length, insert: to }], from.length);

/** Apply LSP TextEdits to a string (positions are line/character; works with CRLF too). */
export function applyTextEdits(text, edits) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const offset = ({ line, character }) => {
    if (line >= starts.length) return text.length;
    const start = starts[line];
    let end = line + 1 < starts.length ? starts[line + 1] - 1 : text.length;
    if (end > start && text[end - 1] === '\r') end--;
    return Math.min(start + character, end);
  };
  const sorted = edits.map((e) => ({ from: offset(e.range.start), to: offset(e.range.end), text: e.newText })).sort((a, b) => b.from - a.from);
  for (const e of sorted) text = text.slice(0, e.from) + e.text + text.slice(e.to);
  return text;
}

/** Hover contents (MarkupContent, MarkedString or an array of them) as plain text. */
export function hoverText(contents) {
  if (!contents) return '';
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join('\n\n');
  if (typeof contents === 'string') return contents;
  if (contents.language) return '```' + contents.language + '\n' + contents.value + '\n```';
  return contents.value || '';
}

// --- the workspace: files open on a server --------------------------------------------------

class TabWorkspace extends Workspace {
  constructor(client, host) {
    super(client);
    this.host = host;
    this.files = [];
  }

  getFile(uri) {
    return this.files.find((f) => sameUri(f.uri, uri)) || null;
  }

  /** Open a tab's document on the server (it stays open until the tab closes). */
  add(tab, uri, languageId) {
    let file = this.getFile(uri);
    if (file) {
      file.tab = tab;
      return file;
    }
    file = { uri, languageId, version: 0, doc: this.host.docOf(tab), tab, view: null, getView: () => file.view };
    this.files.push(file);
    this.client.didOpen(file);
    return file;
  }

  /** Open a document that has no tab (an agent asked about a file the user has not opened). */
  addTemporary(uri, languageId, text) {
    const existing = this.getFile(uri);
    if (existing) return { file: existing, release: () => {} };
    const file = { uri, languageId, version: 0, doc: Text.of(text.split(/\r\n?|\n/)), tab: null, view: null, getView: () => null };
    this.files.push(file);
    this.client.didOpen(file);
    return { file, release: () => file.tab || this.remove(file) };
  }

  remove(file) {
    if (!this.files.includes(file)) return;
    this.files = this.files.filter((f) => f !== file);
    if (this.client.connected) this.client.didClose(file.uri);
  }

  syncFiles() {
    const updates = [];
    for (const file of this.files) {
      const plugin = file.view && LSPPlugin.get(file.view);
      let current;
      let changes;
      if (plugin && sameUri(plugin.uri, file.uri)) {
        current = file.view.state.doc;
        changes = plugin.unsyncedChanges;
        // The plugin was created after the server last heard about this file.
        if (plugin.syncedDoc !== file.doc && !plugin.syncedDoc.eq(file.doc)) changes = wholeDoc(file.doc, plugin.syncedDoc).compose(changes);
        plugin.clear();
        if (changes.empty) continue;
      } else if (file.tab) {
        current = this.host.docOf(file.tab);
        if (!current || current === file.doc || current.eq(file.doc)) continue;
        changes = wholeDoc(file.doc, current);
      } else continue;
      updates.push({ file, prevDoc: file.doc, changes });
      file.doc = current;
      file.version++;
    }
    return updates;
  }

  openFile(uri, languageId, view) {
    const file = this.getFile(uri);
    if (file) file.view = view;
    else {
      const extra = { uri, languageId, version: 0, doc: view.state.doc, tab: null, view, getView: () => extra.view };
      this.files.push(extra);
      this.client.didOpen(extra);
    }
  }

  closeFile(uri, view) {
    const file = this.getFile(uri);
    if (file && file.view === view) file.view = null;
  }

  async requestFile(uri) {
    const open = this.getFile(uri);
    if (open) return open;
    const path = uriToPath(uri);
    const result = path ? await api.fs.readFile(path).catch(() => null) : null;
    if (result?.content === undefined) return null;
    return { uri, languageId: '', version: 0, doc: Text.of(result.content.split(/\r\n?|\n/)), getView: () => null };
  }

  updateFile(uri, update) {
    const file = this.getFile(uri);
    if (file?.tab) this.host.updateTab(file.tab, update);
    else file?.getView()?.dispatch(update);
  }

  async displayFile(uri) {
    const path = uriToPath(uri);
    return path ? this.host.openPath(path) : null;
  }
}

// --- editor extensions ------------------------------------------------------------------------

/** Push edits to the server shortly after typing stops (diagnostics follow). */
const autoSync = ViewPlugin.fromClass(
  class {
    constructor() {
      this.timer = 0;
    }
    update(update) {
      if (!update.docChanged) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => LSPPlugin.get(update.view)?.client.sync(), 300);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  }
);

// Tab accepts a suggestion, as Enter does.
const completionKeys = Prec.highest(keymap.of([{ key: 'Tab', run: (view) => completionStatus(view.state) === 'active' && acceptCompletion(view) }]));

function serverExtensions(client, uri, languageId) {
  return [client.plugin(uri, languageId), serverCompletion({ override: true }), hoverTooltips({ hoverTime: 300 }), signatureHelp(), autoSync, completionKeys];
}

// --- the service ------------------------------------------------------------------------------

export class LanguageServices {
  /**
   * host: { getRoot(), docOf(tab), updateTab(tab, spec), openPath(path) -> view, setExtensions(tab, ext),
   *         tabForPath(path), view }
   */
  constructor(host) {
    this.host = host;
    this.servers = new Map(); // `${kind}\0${root}` -> server entry
    this.attached = new Map(); // tab -> { entry, file, uri }
    this.diagnostics = new Map(); // path -> { uri, path, source, items: LSP diagnostics }
    this.published = new Set(); // paths a server has reported on (even with no problems)
    this.log = [];
    this.listeners = new Set();
    api.lsp.onExit((id, info) => this.onServerExit(id, info));
  }

  onDidChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed() {
    this.listeners.forEach((l) => l());
  }

  addLog(line) {
    this.log.push(`[${new Date().toLocaleTimeString()}] ${line}`);
    if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
  }

  rootFor(tab) {
    const root = this.host.getRoot();
    return root && isEqualOrParent(tab.path, root) ? root : dirname(tab.path);
  }

  /** The server entry for a kind and folder, started on first use. */
  server(kind, root) {
    const key = `${kind}\0${root}`;
    let entry = this.servers.get(key);
    if (entry && entry.state !== 'exited' && entry.state !== 'error') return entry;
    entry = { key, kind, root, label: kind, state: 'starting', error: null, client: null, id: null };
    this.servers.set(key, entry);
    entry.ready = this.startServer(entry);
    this.changed();
    return entry;
  }

  async startServer(entry) {
    try {
      const info = await api.lsp.start({ kind: entry.kind, root: entry.root });
      entry.id = info.id;
      entry.label = info.label;
      const client = new LSPClient({
        rootUri: pathToUri(entry.root),
        initializationOptions: info.initializationOptions || undefined,
        workspace: (c) => new TabWorkspace(c, this.host),
        timeout: 20000,
        sanitizeHTML,
        notificationHandlers: {
          'textDocument/publishDiagnostics': (_c, params) => {
            this.setDiagnostics(params.uri, params.diagnostics || [], entry.label);
            return true;
          },
          'window/logMessage': (_c, params) => {
            this.addLog(`${entry.label}: ${params?.message ?? ''}`);
            return true;
          },
          'window/showMessage': (_c, params) => {
            this.addLog(`${entry.label}: ${params?.message ?? ''}`);
            return true;
          },
        },
        unhandledNotification: () => {},
        extensions: [
          {
            clientCapabilities: {
              textDocument: { publishDiagnostics: { relatedInformation: false, versionSupport: false, tagSupport: { valueSet: [1, 2] } } },
              workspace: { configuration: true, workspaceFolders: true, didChangeConfiguration: { dynamicRegistration: false } },
            },
          },
        ],
      });
      entry.client = client;
      client.connect(ipcTransport(info.id));
      await client.initializing;
      if (entry.state === 'starting') entry.state = 'ready';
      this.addLog(`${entry.label} started for ${entry.root}`);
    } catch (err) {
      entry.state = 'error';
      entry.error = err?.message || String(err);
      this.addLog(`${entry.kind}: ${entry.error}`);
    }
    this.changed();
    return entry;
  }

  onServerExit(id, info) {
    const entry = [...this.servers.values()].find((e) => e.id === id);
    if (!entry || entry.state === 'stopped') return;
    entry.state = 'error';
    entry.error = `The language server stopped${info?.code != null ? ` (exit code ${info.code})` : ''}.${info?.log ? `\n${info.log}` : ''}`;
    this.addLog(`${entry.label}: ${entry.error}`);
    subscribers.delete(id);
    for (const [tab, att] of this.attached) {
      if (att.entry !== entry) continue;
      this.attached.delete(tab);
      this.host.setExtensions(tab, []);
      this.setDiagnostics(att.uri, [], entry.label);
    }
    this.changed();
  }

  /** Give a text tab the language features of its file type. */
  async attach(tab) {
    if (tab.kind !== 'text' || !tab.path || tab.untitled) return;
    const lang = tab.lang;
    if (lang.id === 'dotenv') {
      this.attached.set(tab, { dotenv: true, uri: pathToUri(tab.path) });
      this.host.setExtensions(tab, [dotenvCompletion(tab.path), autoCheck(() => this.checkLocal(tab))]);
      this.checkLocal(tab);
      return;
    }
    if (!lang.lsp) return;
    const entry = this.server(lang.lsp.server, this.rootFor(tab));
    const pending = { entry, uri: pathToUri(tab.path), pending: true };
    this.attached.set(tab, pending);
    await entry.ready;
    if (this.attached.get(tab) !== pending) return; // closed or renamed meanwhile
    if (entry.state !== 'ready') {
      this.attached.delete(tab);
      this.changed();
      return;
    }
    const file = entry.client.workspace.add(tab, pending.uri, lang.lsp.languageId);
    this.attached.set(tab, { entry, uri: pending.uri, file });
    this.host.setExtensions(tab, serverExtensions(entry.client, pending.uri, lang.lsp.languageId));
    this.changed();
  }

  detach(tab) {
    const att = this.attached.get(tab);
    if (!att) return;
    this.attached.delete(tab);
    if (att.file) att.entry.client.workspace.remove(att.file);
    this.diagnostics.delete(uriToPath(att.uri));
    this.published.delete(uriToPath(att.uri));
    this.changed();
  }

  /** A tab was renamed or saved under another name: its language may have changed. */
  async reattach(tab) {
    this.detach(tab);
    this.host.setExtensions(tab, []);
    this.host.updateTab(tab, (state) => setDiagnostics(state, []));
    await this.attach(tab);
  }

  /** Push pending edits of every file to its server. */
  syncAll() {
    for (const entry of this.servers.values()) if (entry.state === 'ready') entry.client.sync();
  }

  /** A background tab changed (reloaded from disk, edited by an agent). */
  changedInBackground(tab) {
    const att = this.attached.get(tab);
    if (att?.dotenv) this.checkLocal(tab);
    else if (att?.entry?.state === 'ready') att.entry.client.sync();
  }

  restart() {
    for (const entry of this.servers.values()) {
      entry.state = 'stopped';
      if (entry.id != null) api.lsp.stop(entry.id);
    }
    this.servers.clear();
    const tabs = [...this.attached.keys()];
    this.attached.clear();
    this.diagnostics.clear();
    this.published.clear();
    for (const tab of tabs) {
      this.host.setExtensions(tab, []);
      this.attach(tab);
    }
    this.changed();
  }

  /** Status of the active tab's language server, for the status bar. */
  statusFor(tab) {
    const att = tab && this.attached.get(tab);
    if (!att || att.dotenv) return null;
    const { entry } = att;
    return { label: entry.label, state: att.pending ? 'starting' : entry.state, error: entry.error };
  }

  failedServers() {
    return [...this.servers.values()].filter((e) => e.state === 'error');
  }

  // --- diagnostics ---------------------------------------------------------------------------

  setDiagnostics(uri, items, source) {
    const path = uriToPath(uri);
    if (!path) return;
    this.published.add(path);
    if (items.length) this.diagnostics.set(path, { uri, path, source, items });
    else this.diagnostics.delete(path);
    const tab = this.host.tabForPath(path);
    if (tab) {
      this.host.updateTab(tab, (state) =>
        setDiagnostics(
          state,
          items.map((d) => {
            const from = fromPosition(state.doc, d.range?.start);
            const to = Math.max(fromPosition(state.doc, d.range?.end), from);
            const code = d.code != null ? `(${typeof d.code === 'object' ? d.code.value : d.code})` : '';
            return {
              from,
              to,
              severity: SEVERITY[d.severity] || 'error',
              message: d.message,
              source: [d.source || source, code].filter(Boolean).join(' '),
              markClass: d.tags?.includes(1) ? 'cm-lsp-unnecessary' : undefined,
            };
          })
        )
      );
    }
    this.changed();
  }

  checkLocal(tab) {
    const att = this.attached.get(tab);
    if (!att?.dotenv) return;
    this.setDiagnostics(att.uri, checkDotenv(this.host.docOf(tab).toString()), 'dotenv');
  }

  /** All problems, as { path, line, column, endLine, endColumn, severity, message, source }. */
  problems(path = null) {
    const list = [];
    for (const entry of this.diagnostics.values()) {
      if (path && entry.path !== path) continue;
      for (const d of entry.items) {
        list.push({
          path: entry.path,
          line: (d.range?.start?.line ?? 0) + 1,
          column: (d.range?.start?.character ?? 0) + 1,
          endLine: (d.range?.end?.line ?? 0) + 1,
          endColumn: (d.range?.end?.character ?? 0) + 1,
          severity: SEVERITY[d.severity] || 'error',
          message: d.message,
          source: d.source || entry.source,
          code: typeof d.code === 'object' ? d.code?.value : d.code,
        });
      }
    }
    return list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.column - b.column));
  }

  counts() {
    let errors = 0;
    let warnings = 0;
    for (const entry of this.diagnostics.values()) {
      for (const d of entry.items) {
        if ((d.severity ?? 1) === 1) errors++;
        else if (d.severity === 2) warnings++;
      }
    }
    return { errors, warnings };
  }

  // --- requests ------------------------------------------------------------------------------

  /**
   * Run `fn(client, uri, doc)` against the server of a file: its tab when open, or a document
   * opened just for this request.
   */
  async withDocument(path, fn) {
    const tab = this.host.tabForPath(path);
    let att = tab ? this.attached.get(tab) : null;
    if (tab && !att) {
      await this.attach(tab);
      att = this.attached.get(tab);
    }
    if (att?.pending) {
      await att.entry.ready;
      att = this.attached.get(tab);
    }
    if (att?.file) {
      att.entry.client.sync();
      return fn(att.entry.client, att.uri, this.host.docOf(tab));
    }
    const lang = languageForFile(path);
    if (!lang.lsp) throw new Error(`No language server for ${lang.name} files.`);
    const result = await api.fs.readFile(path);
    if (result.content === undefined) throw new Error('The file does not exist or is not a text file.');
    const entry = this.server(lang.lsp.server, this.rootFor({ path }));
    await entry.ready;
    if (entry.state !== 'ready') throw new Error(entry.error || 'The language server is not available.');
    const uri = pathToUri(path);
    const { file, release } = entry.client.workspace.addTemporary(uri, lang.lsp.languageId, result.content.replace(/^﻿/, ''));
    try {
      return await fn(entry.client, uri, file.doc);
    } finally {
      release();
    }
  }

  /**
   * Problems of a file, asking its server when it has not reported on it yet (a file that is
   * not open is opened on the server just for this). Waits up to `timeout` ms.
   */
  async diagnose(path, timeout = 8000) {
    if (this.published.has(path)) return this.problems(path);
    return this.withDocument(path, async () => {
      if (!this.published.has(path)) {
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            off();
            resolve();
          };
          const timer = setTimeout(done, timeout);
          const off = this.onDidChange(() => this.published.has(path) && done());
        });
      }
      return this.problems(path);
    });
  }

  /**
   * The symbols of a file, flattened in order with their depth: [{ name, kind, detail, line,
   * endLine, depth, container }]. From its language server; a simple scan of the text otherwise.
   */
  async documentSymbols(path) {
    const lang = languageForFile(path);
    if (lang.lsp) {
      try {
        const result = await this.withDocument(path, (client, uri) => client.request('textDocument/documentSymbol', { textDocument: { uri } }));
        if (Array.isArray(result) && result.length) return flattenSymbols(result);
      } catch {
        /* no server: scan the text */
      }
    }
    const tab = this.host.tabForPath(path);
    const text = tab ? this.host.docOf(tab).toString() : (await api.fs.readFile(path)).content || '';
    return scanSymbols(text, lang.id);
  }

  /** Symbols matching `query` across the folder, from the language servers that are running. */
  async workspaceSymbols(query) {
    const entries = [...this.servers.values()].filter((e) => e.state === 'ready' && e.client);
    const lists = await Promise.all(
      entries.map((e) =>
        Promise.race([e.client.request('workspace/symbol', { query }).catch(() => []), new Promise((resolve) => setTimeout(() => resolve([]), 2500))])
      )
    );
    const seen = new Set();
    const out = [];
    for (const list of lists) {
      for (const s of list || []) {
        const uri = s.location?.uri;
        const path = uri ? uriToPath(uri) : null;
        if (!path) continue;
        const line = (s.location.range?.start?.line ?? 0) + 1;
        const id = `${path}:${line}:${s.name}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ name: s.name, kind: symbolKind(s.kind), container: s.containerName || '', path, line });
      }
    }
    return out;
  }

  /** Definition, references or hover at a 1-based line/column, for agents. */
  async navigate(action, path, line, column) {
    return this.withDocument(path, async (client, uri, doc) => {
      const position = toPosition(doc, fromPosition(doc, { line: line - 1, character: column - 1 }));
      const textDocument = { uri };
      if (action === 'hover') {
        const hover = await client.request('textDocument/hover', { textDocument, position });
        return { text: hoverText(hover?.contents) || null };
      }
      const method = action === 'references' ? 'textDocument/references' : 'textDocument/definition';
      const params = action === 'references' ? { textDocument, position, context: { includeDeclaration: true } } : { textDocument, position };
      const result = await client.request(method, params);
      const locations = (Array.isArray(result) ? result : result ? [result] : []).map((loc) => ({
        uri: loc.targetUri || loc.uri,
        range: loc.targetSelectionRange || loc.range,
      }));
      return {
        locations: await Promise.all(
          locations.slice(0, 200).map(async (loc) => {
            const target = uriToPath(loc.uri) || loc.uri;
            return { path: target, line: loc.range.start.line + 1, column: loc.range.start.character + 1, text: await this.lineText(target, loc.range.start.line) };
          })
        ),
      };
    });
  }

  async lineText(path, line) {
    const tab = this.host.tabForPath(path);
    if (tab) {
      const doc = this.host.docOf(tab);
      return line < doc.lines ? doc.line(line + 1).text.trim() : '';
    }
    try {
      const result = await api.fs.readFile(path);
      return (result.content?.split(/\r\n?|\n/)[line] ?? '').trim();
    } catch {
      return '';
    }
  }

  /** The LSP plugin and client of the active editor, or null. */
  activePlugin() {
    const plugin = LSPPlugin.get(this.host.view);
    return plugin || null;
  }

  goToDefinition() {
    return jumpToDefinition(this.host.view);
  }

  format() {
    return formatDocument(this.host.view);
  }

  /** References of the symbol at the cursor, for a picker. */
  async references() {
    const plugin = this.activePlugin();
    if (!plugin) return null;
    plugin.client.sync();
    const view = this.host.view;
    const result = await plugin.client.request('textDocument/references', {
      textDocument: { uri: plugin.uri },
      position: toPosition(view.state.doc, view.state.selection.main.head),
      context: { includeDeclaration: true },
    });
    return Promise.all(
      (result || []).slice(0, 500).map(async (loc) => {
        const path = uriToPath(loc.uri);
        return { path, line: loc.range.start.line + 1, column: loc.range.start.character + 1, text: path ? await this.lineText(path, loc.range.start.line) : '' };
      })
    );
  }

  /** Rename the symbol at the cursor everywhere; returns the WorkspaceEdit (null: nothing to rename). */
  async rename(newName) {
    const plugin = this.activePlugin();
    if (!plugin) return null;
    plugin.client.sync();
    const view = this.host.view;
    return plugin.client.request('textDocument/rename', {
      textDocument: { uri: plugin.uri },
      position: toPosition(view.state.doc, view.state.selection.main.head),
      newName,
    });
  }
}

/** Re-check a locally validated file shortly after typing stops. */
function autoCheck(run) {
  return ViewPlugin.fromClass(
    class {
      constructor() {
        this.timer = 0;
      }
      update(update) {
        if (!update.docChanged) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(run, 250);
      }
      destroy() {
        clearTimeout(this.timer);
      }
    }
  );
}

/** Edits of a WorkspaceEdit grouped by file path: Map(path -> TextEdit[]). */
export function editsByPath(edit) {
  const byPath = new Map();
  const add = (uri, edits) => {
    const path = uriToPath(uri);
    if (!path || !edits?.length) return;
    byPath.set(path, [...(byPath.get(path) || []), ...edits]);
  };
  for (const [uri, edits] of Object.entries(edit?.changes || {})) add(uri, edits);
  for (const change of edit?.documentChanges || []) if (change.textDocument) add(change.textDocument.uri, change.edits);
  return byPath;
}

// --- symbols ----------------------------------------------------------------------------------

const KINDS = { 1: 'file', 2: 'module', 3: 'namespace', 4: 'package', 5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor', 10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 22: 'enumMember', 23: 'struct', 26: 'type' };
export const symbolKind = (n) => KINDS[n] || 'symbol';

/** LSP document symbols (nested, or flat with locations) → one ordered list with depths. */
function flattenSymbols(symbols) {
  const out = [];
  const visit = (list, depth, container) => {
    for (const s of list) {
      const range = s.selectionRange || s.range || s.location?.range;
      const full = s.range || s.location?.range || range;
      out.push({ name: s.name, kind: symbolKind(s.kind), detail: s.detail || '', line: (range?.start?.line ?? 0) + 1, endLine: (full?.end?.line ?? range?.start?.line ?? 0) + 1, depth, container: container || s.containerName || '' });
      if (s.children?.length) visit(s.children, depth + 1, s.name);
    }
  };
  visit(symbols, 0, '');
  if (symbols[0]?.location) out.sort((a, b) => a.line - b.line);
  return out;
}

// Without a language server: the usual declarations of common languages.
const PATTERNS = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
  [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, 'function'],
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)/, 'class'],
  [/^\s*(?:public|private|protected|internal|static|\s)*(?:class|record|struct|interface|enum)\s+([A-Za-z_]\w*)/, 'class'],
  [/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'function'],
];

/** A Markdown file's headings (not the lines of code blocks or front matter that start with #). */
function markdownHeadings(text) {
  const out = [];
  const lines = String(text).split('\n');
  let start = 0;
  if (/^---\s*$/.test(lines[0] || '')) {
    const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
    if (end > 0) start = end + 1;
  }
  let fence = null;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (m) out.push({ name: m[2], kind: 'heading', detail: '', line: i + 1, endLine: i + 1, depth: m[1].length - 1, container: '' });
  }
  return out;
}

export function scanSymbols(text, languageId) {
  if (languageId === 'markdown') return markdownHeadings(text);
  const out = [];
  const lines = String(text).split('\n');
  lines.forEach((line, i) => {
    if (line.length > 400) return;
    for (const [re, kind] of PATTERNS) {
      const m = re.exec(line);
      if (m) {
        out.push({ name: m[1], kind, detail: '', line: i + 1, endLine: i + 1, depth: /^\s+/.test(line) ? 1 : 0, container: '' });
        break;
      }
    }
  });
  return out;
}
