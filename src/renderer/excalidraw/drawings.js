// Drawings: a .excalidraw file opens in the drawing editor (Excalidraw with Excaliboard's system-design figures), in a
// tab of its own, wherever it is opened from (the explorer, ⌘K, an agent, the last session). The editor's bundle
// (out/renderer/excalidraw.js) loads the first time a drawing opens.
// A drawing writes itself (DrawingSession, session.ts): 2 seconds after an edit, with ⌘S at once, when its tab closes
// and before the window closes; it is never written when only the view changed. Where each drawing was left (scroll
// and zoom) is kept here, never in the file.
import { basename, dirname, join } from '../platform/path.js';
import { EMPTY_SCENE } from './scene.ts';

const api = window.longhand;
export const DRAWING_EXTENSION = '.excalidraw';
export const isDrawing = (path) => typeof path === 'string' && path.toLowerCase().endsWith(DRAWING_EXTENSION);

const VIEWS_KEY = 'longhand.drawings.views';
const MODE_KEY = 'longhand.drawings.toolbarMode';
const MAX_VIEWS = 200;

let loading = null;
/** The drawing editor's bundle and stylesheet, once. */
function loadEditor() {
  if (window.LonghandExcalidraw) return Promise.resolve(window.LonghandExcalidraw);
  loading ||= new Promise((resolve, reject) => {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = 'excalidraw.css';
    document.head.append(style);
    const script = document.createElement('script');
    script.src = 'excalidraw.js';
    script.onload = () => (window.LonghandExcalidraw ? resolve(window.LonghandExcalidraw) : reject(new Error('the drawing editor did not start')));
    script.onerror = () => reject(new Error('the drawing editor could not be loaded'));
    document.head.append(script);
  });
  loading.catch(() => (loading = null));
  return loading;
}

function readViews() {
  try {
    const views = JSON.parse(localStorage.getItem(VIEWS_KEY) || '{}');
    return views && typeof views === 'object' ? views : {};
  } catch {
    return {};
  }
}

export class Drawings {
  /**
   * editor: the editor part; openFile(path): open a file in Longhand; message(text): tell the user something;
   * defaultFolder(): where a new drawing goes.
   */
  constructor({ editor, openFile, message, defaultFolder }) {
    this.editor = editor;
    this.openFileElsewhere = openFile;
    this.message = message;
    this.defaultFolder = defaultFolder;
    this.sessions = new Map(); // tab -> { session, path }
    this.views = readViews();
  }

  tabFor(path) {
    return this.editor.tabs.find((t) => t.kind === 'view' && t.meta?.drawing && t.path === path) || null;
  }

  /** Opens a drawing in its tab (or shows the tab it has). */
  async open(path, { focus = true } = {}) {
    const existing = this.tabFor(path);
    if (existing) {
      this.editor.activate(existing, { focus });
      return existing;
    }
    let result;
    try {
      result = await api.fs.readFile(path);
    } catch (err) {
      await this.message(`Unable to open '${basename(path)}'`, err.message);
      return null;
    }
    if (result.missing || result.tooLarge || result.binary) {
      const why = result.missing ? 'The file does not exist.' : result.tooLarge ? `The drawing is too large (${(result.size / 1048576).toFixed(1)} MB).` : 'It is not a text file.';
      await this.message(`Unable to open '${basename(path)}'`, why);
      return null;
    }
    const dom = document.createElement('div');
    dom.className = 'excaliboard-view';
    const loadingEl = document.createElement('div');
    loadingEl.className = 'excaliboard-loading';
    loadingEl.textContent = 'Opening the drawing…';
    dom.append(loadingEl);
    const entry = { session: null, path };
    const tab = this.editor.openView({
      key: `drawing:${path}`,
      name: basename(path),
      dom,
      path,
      focus,
      meta: {
        drawing: true,
        flush: () => entry.session?.save() ?? Promise.resolve(),
        retargeted: (to) => {
          entry.path = to;
          entry.session?.setName(basename(to).replace(/\.excalidraw$/i, ''));
        },
      },
    });
    this.sessions.set(tab, entry);
    let lib;
    try {
      lib = await loadEditor();
    } catch (err) {
      loadingEl.textContent = `The drawing editor could not start: ${err.message}.`;
      return tab;
    }
    if (!this.editor.tabs.includes(tab)) return null; // closed while loading
    const name = basename(path).replace(/\.excalidraw$/i, '');
    const storedMode = localStorage.getItem(MODE_KEY);
    entry.session = new lib.DrawingSession(dom, result.content, {
      name,
      viewState: lib.validViewState(this.views[path]?.view),
      toolbarMode: lib.isToolbarMode(storedMode) ? storedMode : undefined,
      isActive: () => this.editor.active === tab,
      write: async (text) => {
        await api.fs.writeFile(entry.path, text);
        tab.deleted = false;
      },
      dirtyChanged: (dirty) => this.editor.setViewDirty(tab, dirty),
      rememberView: (view) => this.rememberView(entry.path, view),
      toolbarModeChanged: (mode) => {
        localStorage.setItem(MODE_KEY, mode);
        for (const other of this.sessions.values()) if (other !== entry) other.session?.setToolbarMode(mode);
      },
      openLink: (target) => this.openLink(target, entry.path),
      notify: (text) => this.message(text),
    });
    return tab;
  }

  rememberView(path, view) {
    this.views[path] = { view, at: Date.now() };
    clearTimeout(this.viewTimer);
    this.viewTimer = setTimeout(() => {
      const kept = Object.entries(this.views)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_VIEWS);
      this.views = Object.fromEntries(kept);
      localStorage.setItem(VIEWS_KEY, JSON.stringify(this.views));
    }, 500);
  }

  /** A link on a shape: web and mail links in the browser, anything else as a file next to the drawing. */
  async openLink(target, from) {
    if (target.url) {
      await api.app.openExternal(target.url).catch((err) => this.message('Unable to open the link', err.message));
      return;
    }
    const file = target.file.replace(/^~(?=$|[\\/])/, '');
    const path = /^([\\/]|[A-Za-z]:)/.test(file) ? file : join(dirname(from), file);
    if (await api.fs.exists(path)) await this.openFileElsewhere(path);
    else await this.message(`'${target.file}' was not found`, `Links on shapes open web addresses, or files relative to ${basename(from)}.`);
  }

  /** The tab's drawing is going: write its pending edit, then take the editor down. */
  async closed(tab) {
    const entry = this.sessions.get(tab);
    if (!entry) return;
    this.sessions.delete(tab);
    await entry.session?.dispose();
  }

  /** Files that changed on disk: an open drawing takes the new version (or keeps its unsaved edits). */
  async handleFileChanges(paths) {
    const changed = new Set(paths);
    for (const [tab, entry] of this.sessions) {
      if (!changed.has(entry.path) || !entry.session) continue;
      const result = await api.fs.readFile(entry.path).catch(() => null);
      if (!result || result.missing) {
        tab.deleted = true;
        this.editor.renderTabs();
        continue;
      }
      if (typeof result.content === 'string') await entry.session.changedOnDisk(result.content);
    }
  }

  /** Writes every pending edit (before the window closes or the folder changes). */
  flushAll() {
    return Promise.all([...this.sessions.values()].map((e) => e.session?.save().catch(() => {})));
  }

  focusActive() {
    const entry = this.sessions.get(this.editor.active);
    entry?.session?.focus();
  }

  exportImage() {
    this.sessions.get(this.editor.active)?.session?.exportImage();
  }

  /** A new, empty drawing in `folder` (the explorer's selection or the open folder), opened. */
  async create(folder = this.defaultFolder()) {
    if (!folder) {
      await this.message('Open a folder first', 'A new drawing is a .excalidraw file in the open folder.');
      return null;
    }
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stem = `Drawing ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
    let path = join(folder, `${stem}${DRAWING_EXTENSION}`);
    for (let n = 2; await api.fs.exists(path); n++) path = join(folder, `${stem} ${n}${DRAWING_EXTENSION}`);
    await api.fs.writeFile(path, `${EMPTY_SCENE}\n`);
    return this.open(path);
  }
}
