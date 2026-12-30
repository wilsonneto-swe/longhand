// Editor part: the tab strip and a single CodeMirror view. Every open file has
// its own EditorState (document, undo history, selection); switching tabs swaps
// the state into the view.
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
} from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { history, defaultKeymap, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands';
import { indentOnInput, bracketMatching, foldGutter, foldKeymap, syntaxHighlighting, indentUnit } from '@codemirror/language';
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel, gotoLine } from '@codemirror/search';
// Bracket auto-closing; completion itself comes per tab from the language servers (lsp/client.js).
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { showMinimap } from '@replit/codemirror-minimap';
import { gitGutter } from '../git/gutter.js';
import { longhandTheme, longhandHighlightStyle } from '../editor/theme.js';
import { languageForFile, iconForFile, detectIndentation, PLAIN_TEXT } from '../editor/languages.js';
import { basename, dirname, join, isEqualOrParent } from '../platform/path.js';
import { annotationField, setAnnotations, annotationRange } from '../annotations/decorations.js';
import { diffExtensions, normalizeText } from '../editor/diff.js';
import { wordWrap } from '../editor/wrap.js';

const api = window.longhand;
const languageConf = new Compartment();
const indentConf = new Compartment();
// Language features (completion, hover, diagnostics...) of a text tab, set by lsp/client.js.
const featuresConf = new Compartment();
const wrapConf = new Compartment();
const WRAP_KEY = 'longhand.wordWrap';

function indentExtensions({ useTabs, size }) {
  return [indentUnit.of(useTabs ? '\t' : ' '.repeat(size)), EditorState.tabSize.of(size)];
}

function foldMarker(open) {
  const el = document.createElement('span');
  el.className = `codicon codicon-chevron-${open ? 'down' : 'right'}`;
  return el;
}

let nextTabId = 1;
let untitledCounter = 1;

/**
 * Tabs that live in the CodeMirror view: files ('text'), read-only diffs ('diff'), changes
 * proposed by Claude Code that the user accepts or rejects ('suggestion') and read-only
 * documents such as "Show All Changes" ('readonly'). 'message' tabs (binary or huge files)
 * only show a sentence; 'view' tabs show their own DOM.
 */
export const isViewTab = (tab) => !!tab && (tab.kind === 'text' || tab.kind === 'diff' || tab.kind === 'suggestion' || tab.kind === 'readonly');

/** The smallest single change turning `before` into `after` (keeps cursors and annotations in place). */
function minimalChange(before, after) {
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
    endBefore--;
    endAfter--;
  }
  return { from: start, to: endBefore, insert: after.slice(start, endAfter) };
}

export class EditorPart {
  /**
   * hooks: { textTabOpened(tab), textTabRetargeted(tab), beforeSwap(), backgroundChange(tab) }
   * extensions: more CodeMirror extensions for every tab (e.g. the breakpoint gutter).
   */
  constructor({ getDefaultFolder, annotationsFor = () => [], onTabClosed = () => {}, hooks = {}, extensions = [] }) {
    this.getDefaultFolder = getDefaultFolder;
    this.annotationsFor = annotationsFor; // tab -> annotation snapshots to draw in it
    this.onTabClosed = onTabClosed;
    this.hooks = hooks;
    this.tabs = [];
    this.active = null;
    this.opening = new Map(); // path -> Promise<tab>, avoids duplicate tabs on fast double clicks
    this.listeners = { active: new Set(), status: new Set(), dirty: new Set(), tabs: new Set() };

    this.tabsEl = document.getElementById('tabs');
    this.titleEl = document.getElementById('editor-title');
    this.containerEl = document.getElementById('editor-container');
    this.messageEl = document.getElementById('editor-message');
    this.customEl = document.getElementById('editor-view');
    this.watermarkEl = document.getElementById('watermark');

    this.wordWrap = localStorage.getItem(WRAP_KEY) === 'on';
    this.sharedExtensions = [
      // Gutters follow this order: breakpoints (passed in) left of the line numbers.
      extensions,
      lineNumbers(),
      gitGutter, // change marks against the last commit, between the numbers and the code
      foldGutter({ markerDOM: foldMarker }),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection({ cursorBlinkRate: 1100 }),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(longhandHighlightStyle),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }), // the find widget floats at the top right
      // Indent guides (the current block's in blue) and the minimap on the right.
      indentationMarkers({
        highlightActiveBlock: true,
        markerType: 'codeOnly',
        thickness: 1,
        activeThickness: 1,
        colors: { light: 'rgba(255, 255, 255, 0.07)', dark: 'rgba(255, 255, 255, 0.07)', activeLight: 'rgba(125, 166, 255, 0.45)', activeDark: 'rgba(125, 166, 255, 0.45)' },
      }),
      showMinimap.compute(['doc'], () => ({ create: () => ({ dom: document.createElement('div') }), displayText: 'blocks', showOverlay: 'always' })),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      longhandTheme,
      annotationField,
      EditorView.updateListener.of((update) => this.onViewUpdate(update)),
    ];

    this.view = new EditorView({ parent: this.containerEl, state: EditorState.create({ extensions: this.baseExtensions }) });

    // Horizontal wheel scrolling over the tab strip.
    this.tabsEl.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        this.tabsEl.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });

    this.render();
  }

  // --- events -------------------------------------------------------------

  on(event, listener) {
    this.listeners[event].add(listener);
    return () => this.listeners[event].delete(listener);
  }

  emit(event) {
    this.listeners[event].forEach((l) => l(this.active));
  }

  // --- state helpers ------------------------------------------------------

  /** What every state starts with: the shared extensions, and word wrap as it is set now. */
  get baseExtensions() {
    return [this.sharedExtensions, wrapConf.of(this.wordWrap ? wordWrap : [])];
  }

  stateOf(tab) {
    return tab === this.active ? this.view.state : tab.state;
  }

  docOf(tab) {
    return this.stateOf(tab)?.doc || null;
  }

  /**
   * Apply a transaction to a tab whether or not it is shown. `spec` may be a function of
   * the tab's state (e.g. setDiagnostics). Keeps the dirty marker right.
   */
  updateTab(tab, spec) {
    if (!isViewTab(tab) || !this.tabs.includes(tab)) return;
    const resolved = typeof spec === 'function' ? spec(this.stateOf(tab)) : spec;
    if (tab === this.active) {
      this.view.dispatch(resolved);
      return;
    }
    const tr = tab.state.update(resolved);
    tab.state = tr.state;
    if (tr.docChanged && tab.kind === 'text') {
      const dirty = !tab.state.doc.eq(tab.savedDoc);
      if (dirty !== tab.dirty) {
        tab.dirty = dirty;
        this.renderTabs();
        this.emit('dirty');
      }
      this.hooks.backgroundChange?.(tab);
    }
  }

  /** Set the language features (completion, hover, diagnostics...) of a text tab. */
  setTabExtensions(tab, extension) {
    if (tab.kind !== 'text') return;
    this.updateTab(tab, { effects: featuresConf.reconfigure(extension) });
  }

  get hasFocus() {
    return this.view.hasFocus;
  }

  get dirtyTabs() {
    return this.tabs.filter((t) => t.dirty);
  }

  onViewUpdate(update) {
    const tab = this.active;
    if (!isViewTab(tab)) return;
    if (tab.kind === 'suggestion') {
      for (const tr of update.transactions) {
        if (tr.isUserEvent('accept')) tab.accepted = (tab.accepted || 0) + 1;
        if (tr.isUserEvent('revert')) tab.rejected = (tab.rejected || 0) + 1;
      }
    }
    if (tab.kind === 'text' && update.docChanged) {
      const dirty = !update.state.doc.eq(tab.savedDoc);
      if (dirty !== tab.dirty) {
        tab.dirty = dirty;
        this.renderTabs();
        this.emit('dirty');
      }
    }
    if (update.docChanged || update.selectionSet) this.emit('status');
  }

  /** Info for the status bar about the active editor. */
  get status() {
    const tab = this.active;
    if (!isViewTab(tab)) return null;
    const state = this.view.state;
    const main = state.selection.main;
    const line = state.doc.lineAt(main.head);
    const selected = state.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0);
    // Column counts tabs as tab-size wide.
    let col = 1;
    for (const ch of line.text.slice(0, main.head - line.from)) col += ch === '\t' ? state.tabSize - ((col - 1) % state.tabSize) : 1;
    return {
      line: line.number,
      col,
      selected,
      cursors: state.selection.ranges.length,
      indent: tab.indent,
      eol: tab.eol === '\r\n' ? 'CRLF' : 'LF',
      encoding: tab.bom ? 'UTF-8 with BOM' : 'UTF-8',
      language: tab.lang.name,
    };
  }

  // --- opening ------------------------------------------------------------

  async openFile(path, { focus = true } = {}) {
    let tab = this.tabs.find((t) => t.path === path);
    // A file another part shows in a view of its own (a drawing): it opens it, wherever the request comes from.
    if (!tab) {
      const custom = this.hooks.openFile?.(path, { focus });
      if (custom) return custom;
    }
    if (!tab) {
      if (!this.opening.has(path)) {
        this.opening.set(path, this.loadTab(path).finally(() => this.opening.delete(path)));
      }
      tab = await this.opening.get(path);
      if (!tab) return null;
      if (!this.tabs.includes(tab)) {
        this.insertTab(tab);
        if (tab.kind === 'text') this.hooks.textTabOpened?.(tab);
      }
    }
    this.activate(tab, { focus });
    return tab;
  }

  /** Open a file and select (or put the cursor at) 1-based line/column. */
  async openLocation(path, line, { column = 1, endLine, focus = true, select = false } = {}) {
    const tab = await this.openFile(path, { focus });
    if (!tab || !isViewTab(tab) || !line) return tab;
    if (select || endLine) this.revealLines(tab, line, endLine ?? line, { select: true, focus });
    else {
      const doc = this.view.state.doc;
      const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
      const pos = l.from + Math.min(Math.max(column - 1, 0), l.length);
      this.view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    }
    return tab;
  }

  async loadTab(path) {
    let result;
    try {
      result = await api.fs.readFile(path);
    } catch (err) {
      await api.dialog.message({ type: 'error', message: `Unable to open '${basename(path)}'`, detail: err.message, buttons: ['OK'] });
      return null;
    }
    if (result.missing) {
      await api.dialog.message({ type: 'error', message: `Unable to open '${basename(path)}'`, detail: 'The file does not exist.', buttons: ['OK'] });
      return null;
    }
    const tab = { id: nextTabId++, path, name: basename(path), untitled: false, deleted: false };
    if (result.binary || result.tooLarge) {
      tab.kind = 'message';
      tab.lang = PLAIN_TEXT;
      tab.message = result.binary
        ? 'The file is not displayed in the text editor because it is either binary or uses an unsupported text encoding.'
        : `The file is not displayed in the text editor because it is very large (${(result.size / 1048576).toFixed(1)} MB).`;
      return tab;
    }
    this.initTextTab(tab, result.content);
    return tab;
  }

  initTextTab(tab, content) {
    let text = content;
    tab.bom = text.charCodeAt(0) === 0xfeff;
    if (tab.bom) text = text.slice(1);
    const firstNewline = text.indexOf('\n');
    tab.eol = firstNewline > 0 && text[firstNewline - 1] === '\r' ? '\r\n' : '\n';
    tab.kind = 'text';
    tab.lang = languageForFile(tab.name);
    tab.indent = detectIndentation(text);
    tab.state = EditorState.create({
      doc: text,
      extensions: [this.baseExtensions, languageConf.of(tab.lang.support()), indentConf.of(indentExtensions(tab.indent)), featuresConf.of([])],
    });
    tab.state = this.withAnnotations(tab, tab.state);
    tab.savedDoc = tab.state.doc;
    tab.dirty = false;
    tab.scroll = null;
  }

  /** Open (or refresh) a read-only document tab, e.g. the output of "Show All Changes". */
  openDocument({ key, name, description, content, icon, meta = {}, focus = true }) {
    let tab = this.tabs.find((t) => t.key === key);
    const lang = languageForFile(name);
    const text = normalizeText(content);
    const state = EditorState.create({
      doc: text,
      extensions: [this.baseExtensions, languageConf.of(lang.support()), indentConf.of(indentExtensions(detectIndentation(text))), EditorState.readOnly.of(true)],
    });
    if (!tab) {
      tab = { id: nextTabId++, key, kind: 'readonly', path: null, name, description, icon, meta, untitled: false, deleted: false };
      this.insertTab(tab);
    }
    Object.assign(tab, { name, description, icon, meta, lang, state, savedDoc: state.doc, dirty: false, scroll: null, eol: '\n', bom: false, indent: detectIndentation(text) });
    if (tab === this.active) {
      this.view.setState(tab.state);
      this.render();
      this.emit('status');
    }
    this.activate(tab, { focus });
    return tab;
  }

  withAnnotations(tab, state) {
    const items = this.annotationsFor(tab);
    return items.length ? state.update({ effects: setAnnotations.of(items) }).state : state;
  }

  // --- diffs and suggestions ---------------------------------------------------

  /**
   * Open (or activate) a diff tab identified by `key`: `modified` is shown with the
   * deleted lines of `original` between its lines. `controls` makes it a suggestion
   * tab with Accept/Reject buttons on every change; otherwise it is read-only.
   * `message` replaces the diff with a sentence (binary or very large files).
   */
  openDiff({ key, targetPath, name, description, original = '', modified = '', controls = false, live = false, meta = {}, message, variant = '', focus = true }) {
    let tab = this.tabs.find((t) => t.key === key);
    if (tab && (tab.targetPath !== targetPath || tab.variant !== variant)) {
      // One tab per key, a preview editor: show another file (or another
      // comparison) in place instead of opening a tab per file of a review.
      Object.assign(tab, { targetPath, name, description, live, meta, variant, deleted: false, accepted: 0, rejected: 0 });
      this.fillDiffTab(tab, { original, modified, controls, message });
      if (tab === this.active) {
        if (isViewTab(tab)) this.view.setState(tab.state);
        this.render();
        this.emit('active');
        this.emit('status');
      }
    } else if (!tab) {
      tab = { id: nextTabId++, key, path: null, targetPath, name, description, untitled: false, deleted: false, live, meta, variant };
      this.fillDiffTab(tab, { original, modified, controls, message });
      this.insertTab(tab);
    }
    this.activate(tab, { focus });
    return tab;
  }

  fillDiffTab(tab, { original, modified, controls, message }) {
    if (message) {
      tab.kind = 'message';
      tab.lang = PLAIN_TEXT;
      tab.message = message;
      tab.state = null;
    } else this.initDiffTab(tab, original, modified, controls);
  }

  /**
   * Open (or activate) a tab that shows its own DOM instead of the code editor, e.g. an
   * agent's plan. `dom` is owned by the caller, which keeps it up to date.
   */
  openView({ key, name, description, icon, dom, meta = {}, focus = true, path = null }) {
    let tab = this.tabs.find((t) => t.key === key);
    if (!tab) {
      tab = { id: nextTabId++, key, kind: 'view', path, name, description, icon, dom, meta, untitled: false, deleted: false, lang: PLAIN_TEXT };
      this.insertTab(tab);
    } else Object.assign(tab, { name, description, icon, dom, meta });
    this.activate(tab, { focus });
    if (this.active === tab) this.render();
    return tab;
  }

  /** A view that edits a file (a drawing) has, or no longer has, a change waiting to be written. */
  setViewDirty(tab, dirty) {
    if (tab.kind !== 'view' || !!tab.dirty === dirty) return;
    tab.dirty = dirty;
    this.renderTabs();
    this.emit('dirty');
  }

  /** Views that write their own files (meta.flush): write what is waiting, so nothing asks to save them. */
  async flushViews(tabs = this.tabs) {
    await Promise.all(tabs.filter((t) => t.kind === 'view' && t.meta?.flush).map((t) => t.meta.flush().catch(() => {})));
  }

  initDiffTab(tab, original, modified, controls) {
    const text = normalizeText(modified);
    tab.kind = controls ? 'suggestion' : 'diff';
    tab.lang = languageForFile(tab.name);
    tab.indent = detectIndentation(text);
    tab.eol = '\n';
    tab.bom = false;
    tab.state = EditorState.create({
      doc: text,
      extensions: [
        this.baseExtensions,
        languageConf.of(tab.lang.support()),
        indentConf.of(indentExtensions(tab.indent)),
        controls ? [] : EditorState.readOnly.of(true),
        diffExtensions({ original, controls }),
      ],
    });
    tab.state = this.withAnnotations(tab, tab.state);
    tab.savedDoc = tab.state.doc;
    tab.dirty = false;
    tab.scroll = null;
  }

  /** Redraw the annotations of every tab showing one of `paths` (all tabs when omitted). */
  refreshAnnotations(paths = null) {
    for (const tab of this.tabs) {
      if (!isViewTab(tab)) continue;
      if (paths && !paths.includes(tab.path || tab.targetPath)) continue;
      const effects = setAnnotations.of(this.annotationsFor(tab));
      if (tab === this.active) this.view.dispatch({ effects });
      else tab.state = tab.state.update({ effects }).state;
    }
  }

  /** Activate `tab` and bring lines `line`..`endLine` (1-based) into view, optionally selected. */
  revealLines(tab, line, endLine = line, { select = false, focus = true } = {}) {
    this.activate(tab, { focus });
    if (!isViewTab(tab)) return;
    const doc = this.view.state.doc;
    const clamp = (n) => Math.min(Math.max(Math.trunc(n) || 1, 1), doc.lines);
    const start = doc.line(clamp(line));
    const end = doc.line(Math.max(clamp(endLine), start.number));
    this.view.dispatch({
      selection: { anchor: start.from, head: select ? end.to : start.from },
      effects: EditorView.scrollIntoView(start.from, { y: 'start', yMargin: 80 }),
    });
  }

  /** Activate `tab` and scroll to an annotation (by its edit-mapped position when known). */
  revealAnnotation(tab, annotation, { focus = true } = {}) {
    this.activate(tab, { focus });
    if (!isViewTab(tab)) return;
    const range = annotationRange(this.view.state, annotation.id);
    if (range && !range.fileLevel) {
      this.view.dispatch({ selection: { anchor: range.from }, effects: EditorView.scrollIntoView(range.from, { y: 'start', yMargin: 80 }) });
    } else if (range?.fileLevel || annotation.line == null) {
      this.view.dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(0, { y: 'start' }) });
    } else this.revealLines(tab, annotation.line, annotation.endLine, { focus });
  }

  tabForPath(path) {
    return this.tabs.find((t) => t.kind === 'text' && t.path === path) || null;
  }

  /** Current text of a view tab (unsaved edits included). */
  textOf(tab) {
    return this.stateOf(tab).doc.toString();
  }

  /** Replace a text tab's content as one undoable edit; the tab becomes dirty (not saved). */
  replaceText(tab, text, { focus = true, userEvent = 'input.agent' } = {}) {
    this.activate(tab, { focus });
    const change = minimalChange(this.view.state.doc.toString(), normalizeText(text));
    if (change.from !== change.to || change.insert) {
      this.view.dispatch({ changes: change, selection: { anchor: change.from + change.insert.length }, scrollIntoView: true, userEvent });
    }
    return change;
  }

  /** Close every tab matching `predicate` without asking (diff and suggestion tabs are never dirty). */
  closeTabs(predicate) {
    for (const tab of this.tabs.filter(predicate)) {
      if (tab.kind === 'text' && tab.dirty) continue;
      this.remove(tab);
    }
  }

  /** A new unsaved file; `name` (e.g. "SQLQuery1.sql") sets its language. */
  newUntitled({ name, content = '', focus = true } = {}) {
    const tab = { id: nextTabId++, path: null, name: name || `Untitled-${untitledCounter++}`, untitled: true, deleted: false };
    this.initTextTab(tab, content);
    this.insertTab(tab);
    this.activate(tab, { focus });
    this.hooks.textTabOpened?.(tab);
    return tab;
  }

  /** Change the language of a text tab (e.g. the SQL dialect of a query's connection). */
  setTabLanguage(tab, support) {
    if (tab.kind !== 'text') return;
    this.updateTab(tab, { effects: languageConf.reconfigure(support) });
  }

  insertTab(tab) {
    // New editors open to the right of the active one.
    const index = this.active ? this.tabs.indexOf(this.active) + 1 : this.tabs.length;
    this.tabs.splice(index, 0, tab);
    this.emit('tabs');
  }

  activate(tab, { focus = true } = {}) {
    if (this.active !== tab) {
      this.hooks.beforeSwap?.();
      if (isViewTab(this.active) && this.tabs.includes(this.active)) {
        this.active.state = this.view.state;
        this.active.scroll = this.view.scrollSnapshot();
      }
      this.active = tab;
      if (isViewTab(tab)) {
        this.view.setState(tab.state);
        if (tab.scroll) this.view.dispatch({ effects: tab.scroll });
      }
      this.render();
      this.emit('active');
      this.emit('status');
      this.emit('tabs');
    }
    if (focus && isViewTab(tab)) this.view.focus();
  }

  // --- saving -------------------------------------------------------------

  serialize(tab) {
    let text = this.stateOf(tab).doc.toString();
    if (tab.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
    return tab.bom ? '﻿' + text : text;
  }

  async save(tab = this.active) {
    if (tab?.kind === 'view' && tab.meta?.flush) {
      await tab.meta.flush();
      return true;
    }
    if (!tab || tab.kind !== 'text') return false;
    if (tab.untitled) return this.saveAs(tab);
    const doc = this.stateOf(tab).doc;
    try {
      await api.fs.writeFile(tab.path, this.serialize(tab));
    } catch (err) {
      await api.dialog.message({ type: 'error', message: `Failed to save '${tab.name}'`, detail: err.message, buttons: ['OK'] });
      return false;
    }
    tab.savedDoc = doc;
    tab.deleted = false;
    tab.dirty = !this.stateOf(tab).doc.eq(doc);
    this.renderTabs();
    this.emit('dirty');
    return true;
  }

  async saveAs(tab = this.active) {
    if (!tab || tab.kind !== 'text') return false;
    const defaultPath = tab.untitled ? join(this.getDefaultFolder(), tab.name) : tab.path;
    const target = await api.dialog.saveAs(defaultPath);
    if (!target) return false;
    this.retarget(tab, target);
    tab.untitled = false;
    return this.save(tab);
  }

  /** Save every modified file that already has a path (used before running). */
  async saveAllNamed() {
    for (const tab of this.dirtyTabs) {
      if (!tab.untitled && !(await this.save(tab))) return false;
    }
    return true;
  }

  async saveAll() {
    for (const tab of this.dirtyTabs) {
      if (!(await this.save(tab))) return false;
    }
    return true;
  }

  // Point a tab at a new path (save as / rename), updating its language.
  retarget(tab, newPath) {
    tab.path = newPath;
    tab.name = basename(newPath);
    if (tab.kind === 'view') {
      tab.meta?.retargeted?.(newPath);
      this.renderTabs();
      return;
    }
    if (tab.kind !== 'text') return;
    const lang = languageForFile(tab.name);
    if (lang !== tab.lang) {
      tab.lang = lang;
      const effects = languageConf.reconfigure(lang.support());
      if (tab === this.active) this.view.dispatch({ effects });
      else tab.state = tab.state.update({ effects }).state;
    }
    this.hooks.textTabRetargeted?.(tab);
    this.render();
    this.emit('active');
    this.emit('status');
    this.emit('tabs');
  }

  // --- closing ------------------------------------------------------------

  async confirmSave(tab) {
    return api.dialog.message({
      type: 'warning',
      message: `Do you want to save the changes you made to ${tab.name}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
  }

  async close(tab = this.active) {
    if (!tab) return true;
    if (tab.kind === 'view' && tab.meta?.flush) await this.flushViews([tab]);
    if (tab.dirty) {
      this.activate(tab, { focus: false });
      const choice = await this.confirmSave(tab);
      if (choice === 2) return false;
      if (choice === 0 && !(await this.save(tab))) return false;
    }
    this.remove(tab);
    return true;
  }

  remove(tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    const wasActive = tab === this.active;
    const hadFocus = this.view.hasFocus;
    this.tabs.splice(index, 1);
    if (wasActive) {
      this.active = null;
      const next = this.tabs[index] || this.tabs[index - 1] || null;
      if (next) this.activate(next, { focus: hadFocus });
      else {
        this.view.setState(EditorState.create({ extensions: this.baseExtensions }));
        this.render();
        this.emit('active');
        this.emit('status');
      }
    } else {
      this.render();
    }
    this.emit('dirty');
    this.emit('tabs');
    this.onTabClosed(tab);
  }

  /** Close everything, asking once about unsaved files. Returns false if cancelled. */
  async closeAll() {
    await this.flushViews();
    const dirty = this.dirtyTabs;
    if (dirty.length) {
      const choice = await this.confirmSaveMany(dirty);
      if (choice === 2) return false;
      if (choice === 0 && !(await this.saveAll())) return false;
    }
    [...this.tabs].forEach((t) => this.remove(t));
    return true;
  }

  async confirmSaveMany(dirty) {
    if (dirty.length === 1) return this.confirmSave(dirty[0]);
    return api.dialog.message({
      type: 'warning',
      message: `Do you want to save the changes to the following ${dirty.length} files?`,
      detail: dirty.map((t) => t.name).join('\n') + "\n\nYour changes will be lost if you don't save them.",
      buttons: ['Save All', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
  }

  next(direction = 1) {
    if (this.tabs.length < 2 || !this.active) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + direction + this.tabs.length) % this.tabs.length]);
  }

  // --- reacting to the file system ---------------------------------------

  async handleFileChanges(paths) {
    const changed = new Set(paths);
    for (const tab of this.tabs) {
      if (tab.kind === 'diff' && tab.live && changed.has(tab.targetPath)) {
        await this.reloadLiveDiff(tab);
        continue;
      }
      if (!tab.path || !changed.has(tab.path) || tab.kind !== 'text') continue;
      let result;
      try {
        result = await api.fs.readFile(tab.path);
      } catch {
        result = { missing: true };
      }
      if (result.missing) {
        tab.deleted = true; // keep the editor open, but mark it
        this.renderTabs();
        continue;
      }
      tab.deleted = false;
      if (tab.dirty || result.content === undefined) continue;
      const text = result.content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
      const state = this.stateOf(tab);
      if (text === state.doc.toString()) continue;
      const transaction = { changes: minimalChange(state.doc.toString(), text) };
      if (tab === this.active) {
        this.view.dispatch(transaction);
        tab.savedDoc = this.view.state.doc;
      } else {
        tab.state = state.update(transaction).state;
        tab.savedDoc = tab.state.doc;
        this.hooks.backgroundChange?.(tab);
      }
      tab.dirty = false;
      this.renderTabs();
      this.emit('dirty');
    }
  }

  /** A review of the working tree follows the file while the agent keeps editing it. */
  async reloadLiveDiff(tab) {
    let result;
    try {
      result = await api.fs.readFile(tab.targetPath);
    } catch {
      return;
    }
    if (result.content === undefined) return;
    const state = this.stateOf(tab);
    const text = normalizeText(result.content);
    if (text === state.doc.toString()) return;
    const transaction = { changes: minimalChange(state.doc.toString(), text) };
    if (tab === this.active) this.view.dispatch(transaction);
    else tab.state = state.update(transaction).state;
  }

  handleRename(oldPath, newPath) {
    for (const tab of this.tabs) {
      if (tab.path && isEqualOrParent(tab.path, oldPath)) this.retarget(tab, newPath + tab.path.slice(oldPath.length));
    }
  }

  handleDelete(path) {
    for (const tab of [...this.tabs]) {
      if (!tab.path || !isEqualOrParent(tab.path, path)) continue;
      if (tab.dirty) tab.deleted = true;
      else this.remove(tab);
    }
    this.renderTabs();
  }

  // --- editor commands ------------------------------------------------------

  withTextEditor(fn) {
    if (!isViewTab(this.active)) return;
    this.view.focus();
    fn(this.view);
  }

  find() {
    this.withTextEditor(openSearchPanel);
  }

  gotoLine() {
    this.withTextEditor(gotoLine);
  }

  toggleComment() {
    this.withTextEditor(toggleComment);
  }

  /** Word wrap on or off, in every tab and in the ones opened later (kept between sessions). */
  toggleWordWrap() {
    this.wordWrap = !this.wordWrap;
    localStorage.setItem(WRAP_KEY, this.wordWrap ? 'on' : 'off');
    const wrap = wrapConf.reconfigure(this.wordWrap ? wordWrap : []);
    for (const tab of this.tabs) {
      // The first line on screen stays there while the heights change.
      this.updateTab(tab, { effects: tab === this.active ? [wrap, this.view.scrollSnapshot()] : wrap });
    }
    return this.wordWrap;
  }

  focus() {
    if (isViewTab(this.active)) this.view.focus();
  }

  // --- rendering ------------------------------------------------------------

  render() {
    const tab = this.active;
    const showText = isViewTab(tab);
    (this.containerEl.closest('.editor-split') || this.containerEl).classList.toggle('hidden', !showText);
    this.messageEl.classList.toggle('hidden', !(tab && tab.kind === 'message'));
    this.messageEl.textContent = tab && tab.kind === 'message' ? tab.message : '';
    const custom = tab?.kind === 'view' ? tab.dom : null;
    this.customEl.classList.toggle('hidden', !custom);
    if (custom && this.customEl.firstChild !== custom) this.customEl.replaceChildren(custom);
    else if (!custom) this.customEl.replaceChildren();
    this.watermarkEl.classList.toggle('hidden', this.tabs.length > 0);
    this.titleEl.classList.toggle('hidden', this.tabs.length === 0);
    this.renderTabs();
    if (showText) this.view.requestMeasure();
  }

  renderTabs() {
    // Same-named files get their folder as a description; diff and suggestion tabs
    // already describe themselves and don't count.
    const counts = new Map();
    this.tabs.forEach((t) => t.description || counts.set(t.name, (counts.get(t.name) || 0) + 1));
    const frag = document.createDocumentFragment();

    for (const tab of this.tabs) {
      const el = document.createElement('div');
      el.className = 'tab';
      el.classList.toggle('active', tab === this.active);
      el.classList.toggle('dirty', !!tab.dirty);
      el.classList.toggle('deleted', !!tab.deleted);
      el.classList.toggle('diff', tab.kind === 'diff' || tab.kind === 'readonly');
      el.classList.toggle('suggestion', tab.kind === 'suggestion');
      el.setAttribute('role', 'tab');
      el.dataset.id = tab.id;
      el.title = tab.description ? `${tab.targetPath || tab.name} (${tab.description})` : tab.path || tab.name;

      const icon = document.createElement('span');
      icon.className = 'file-icon';
      const info = tab.icon ? null : iconForFile(tab.name);
      if (tab.icon) icon.classList.add('codicon', `codicon-${tab.icon}`);
      else if (info) {
        icon.textContent = info.text;
        icon.style.color = info.color;
      } else icon.classList.add('codicon', 'codicon-file');

      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = tab.name;
      el.append(icon, label);

      const description = tab.description || (counts.get(tab.name) > 1 && tab.path ? basename(dirname(tab.path)) : '');
      if (description) {
        const desc = document.createElement('span');
        desc.className = 'tab-description';
        desc.textContent = description;
        el.append(desc);
      }

      const close = document.createElement('span');
      close.className = 'tab-close codicon';
      close.title = 'Close';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.close(tab);
      });
      el.append(close);

      el.addEventListener('mousedown', (e) => {
        if (e.button === 0 && e.target !== close) this.activate(tab);
      });
      el.addEventListener('auxclick', (e) => {
        if (e.button === 1) this.close(tab);
      });
      frag.append(el);
    }

    this.tabsEl.replaceChildren(frag);
    this.tabsEl.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
