// Editor part: the tab strip and a single CodeMirror view. Every open file has
// its own EditorState (document, undo history, selection); switching tabs swaps
// the state into the view, similar to how VS Code swaps Monaco models.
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
// Only bracket auto-closing is used from this package — no autocompletion.
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { darkPlusTheme, darkPlusHighlightStyle } from '../editor/theme.js';
import { languageForFile, iconForFile, detectIndentation, PLAIN_TEXT } from '../editor/languages.js';
import { basename, dirname, join, isEqualOrParent } from '../platform/path.js';

const api = window.longhand;
const languageConf = new Compartment();
const indentConf = new Compartment();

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

export class EditorPart {
  constructor({ getDefaultFolder }) {
    this.getDefaultFolder = getDefaultFolder;
    this.tabs = [];
    this.active = null;
    this.opening = new Map(); // path -> Promise<tab>, avoids duplicate tabs on fast double clicks
    this.listeners = { active: new Set(), status: new Set(), dirty: new Set(), tabs: new Set() };

    this.tabsEl = document.getElementById('tabs');
    this.titleEl = document.getElementById('editor-title');
    this.containerEl = document.getElementById('editor-container');
    this.messageEl = document.getElementById('editor-message');
    this.watermarkEl = document.getElementById('watermark');

    this.baseExtensions = [
      lineNumbers(),
      foldGutter({ markerDOM: foldMarker }),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(darkPlusHighlightStyle),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }), // find widget at the top, like VS Code
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      darkPlusTheme,
      EditorView.updateListener.of((update) => this.onViewUpdate(update)),
    ];

    this.view = new EditorView({ parent: this.containerEl, state: EditorState.create({ extensions: this.baseExtensions }) });

    // Horizontal wheel scrolling over the tab strip, like VS Code.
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

  stateOf(tab) {
    return tab === this.active ? this.view.state : tab.state;
  }

  get hasFocus() {
    return this.view.hasFocus;
  }

  get dirtyTabs() {
    return this.tabs.filter((t) => t.dirty);
  }

  onViewUpdate(update) {
    const tab = this.active;
    if (!tab || tab.kind !== 'text') return;
    if (update.docChanged) {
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
    if (!tab || tab.kind !== 'text') return null;
    const state = this.view.state;
    const main = state.selection.main;
    const line = state.doc.lineAt(main.head);
    const selected = state.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0);
    // Column counts tabs as tab-size wide, like VS Code.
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
    if (!tab) {
      if (!this.opening.has(path)) {
        this.opening.set(path, this.loadTab(path).finally(() => this.opening.delete(path)));
      }
      tab = await this.opening.get(path);
      if (!tab) return null;
      if (!this.tabs.includes(tab)) this.insertTab(tab);
    }
    this.activate(tab, { focus });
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
      extensions: [this.baseExtensions, languageConf.of(tab.lang.support()), indentConf.of(indentExtensions(tab.indent))],
    });
    tab.savedDoc = tab.state.doc;
    tab.dirty = false;
    tab.scroll = null;
  }

  newUntitled() {
    const tab = { id: nextTabId++, path: null, name: `Untitled-${untitledCounter++}`, untitled: true, deleted: false };
    this.initTextTab(tab, '');
    this.insertTab(tab);
    this.activate(tab, { focus: true });
    return tab;
  }

  insertTab(tab) {
    // New editors open to the right of the active one.
    const index = this.active ? this.tabs.indexOf(this.active) + 1 : this.tabs.length;
    this.tabs.splice(index, 0, tab);
    this.emit('tabs');
  }

  activate(tab, { focus = true } = {}) {
    if (this.active !== tab) {
      if (this.active && this.active.kind === 'text' && this.tabs.includes(this.active)) {
        this.active.state = this.view.state;
        this.active.scroll = this.view.scrollSnapshot();
      }
      this.active = tab;
      if (tab && tab.kind === 'text') {
        this.view.setState(tab.state);
        if (tab.scroll) this.view.dispatch({ effects: tab.scroll });
      }
      this.render();
      this.emit('active');
      this.emit('status');
      this.emit('tabs');
    }
    if (focus && tab && tab.kind === 'text') this.view.focus();
  }

  // --- saving -------------------------------------------------------------

  serialize(tab) {
    let text = this.stateOf(tab).doc.toString();
    if (tab.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
    return tab.bom ? '﻿' + text : text;
  }

  async save(tab = this.active) {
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
    if (tab.kind !== 'text') return;
    const lang = languageForFile(tab.name);
    if (lang !== tab.lang) {
      tab.lang = lang;
      const effects = languageConf.reconfigure(lang.support());
      if (tab === this.active) this.view.dispatch({ effects });
      else tab.state = tab.state.update({ effects }).state;
    }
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
  }

  /** Close everything, asking once about unsaved files. Returns false if cancelled. */
  async closeAll() {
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
      if (!tab.path || !changed.has(tab.path) || tab.kind !== 'text') continue;
      let result;
      try {
        result = await api.fs.readFile(tab.path);
      } catch {
        result = { missing: true };
      }
      if (result.missing) {
        tab.deleted = true; // keep the editor open, like VS Code, but mark it
        this.renderTabs();
        continue;
      }
      tab.deleted = false;
      if (tab.dirty || result.content === undefined) continue;
      const text = result.content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
      const state = this.stateOf(tab);
      if (text === state.doc.toString()) continue;
      const transaction = { changes: { from: 0, to: state.doc.length, insert: text } };
      if (tab === this.active) {
        this.view.dispatch(transaction);
        tab.savedDoc = this.view.state.doc;
      } else {
        tab.state = state.update(transaction).state;
        tab.savedDoc = tab.state.doc;
      }
      tab.dirty = false;
      this.renderTabs();
      this.emit('dirty');
    }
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
    if (!this.active || this.active.kind !== 'text') return;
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

  focus() {
    if (this.active?.kind === 'text') this.view.focus();
  }

  // --- rendering ------------------------------------------------------------

  render() {
    const tab = this.active;
    const showText = tab && tab.kind === 'text';
    this.containerEl.classList.toggle('hidden', !showText);
    this.messageEl.classList.toggle('hidden', !(tab && tab.kind === 'message'));
    this.messageEl.textContent = tab && tab.kind === 'message' ? tab.message : '';
    this.watermarkEl.classList.toggle('hidden', this.tabs.length > 0);
    this.titleEl.classList.toggle('hidden', this.tabs.length === 0);
    this.renderTabs();
    if (showText) this.view.requestMeasure();
  }

  renderTabs() {
    const counts = new Map();
    this.tabs.forEach((t) => counts.set(t.name, (counts.get(t.name) || 0) + 1));
    const frag = document.createDocumentFragment();

    for (const tab of this.tabs) {
      const el = document.createElement('div');
      el.className = 'tab';
      el.classList.toggle('active', tab === this.active);
      el.classList.toggle('dirty', !!tab.dirty);
      el.classList.toggle('deleted', !!tab.deleted);
      el.setAttribute('role', 'tab');
      el.dataset.id = tab.id;
      el.title = tab.path || tab.name;

      const icon = document.createElement('span');
      icon.className = 'file-icon';
      const info = iconForFile(tab.name);
      if (info) {
        icon.textContent = info.text;
        icon.style.color = info.color;
      } else icon.classList.add('codicon', 'codicon-file');

      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = tab.name;
      el.append(icon, label);

      if (counts.get(tab.name) > 1 && tab.path) {
        const desc = document.createElement('span');
        desc.className = 'tab-description';
        desc.textContent = basename(dirname(tab.path));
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
