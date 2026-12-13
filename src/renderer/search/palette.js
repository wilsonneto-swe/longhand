// The ⌘K search: one palette for files, symbols (of the file in front, and of the folder from
// the language servers), text in the folder's files, and commands. Without a prefix it looks
// everywhere and groups what it finds; the chips or a prefix narrow it:
//   > commands   @ symbols in this file   # symbols in the folder   / text
import { isMac, executeCommand, keybindingLabel } from '../platform/commands.js';
import { iconForFile } from '../editor/languages.js';
import { join } from '../platform/path.js';

const api = window.longhand;

const MODES = [
  { id: 'all', label: 'All', prefix: '' },
  { id: 'files', label: 'Files', prefix: '' },
  { id: 'symbols', label: 'Symbols', prefix: '@' },
  { id: 'text', label: 'Text', prefix: '/' },
  { id: 'commands', label: 'Commands', prefix: '>' },
];
const PREFIXES = { '>': 'commands', '@': 'symbols', '#': 'symbols', '/': 'text', '%': 'text' };
const GLYPHS = { heading: '#', function: 'ƒ', method: 'ƒ', constructor: 'ƒ', class: 'C', struct: 'S', interface: 'I', enum: 'E', enumMember: 'e', type: 'T', variable: 'v', constant: 'c', property: 'p', field: 'p', module: '{}', namespace: '{}', package: '{}' };
const GROUP_LIMIT = { files: 6, symbols: 6, text: 6, commands: 4 };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Fuzzy match: { score, hits } (indices of the matched characters), or null. */
export function fuzzy(query, text) {
  if (!query) return { score: 0, hits: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const hits = [];
  let score = 0;
  let ti = 0;
  let last = -2;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    hits.push(found);
    score += found === last + 1 ? 6 : 1; // runs of characters count most
    if (found === 0 || /[\\/._\-\s:]/.test(text[found - 1])) score += 4; // starts of words
    if (text[found] !== t[found] && text[found] === query[q.indexOf(ch)]) score += 1; // case
    last = found;
    ti = found + 1;
  }
  const exact = t.indexOf(q);
  if (exact >= 0) score += 20 + (exact === 0 ? 10 : 0);
  return { score: score - text.length * 0.02, hits };
}

function highlight(text, hits) {
  const frag = document.createDocumentFragment();
  if (!hits?.length) {
    frag.append(text);
    return frag;
  }
  const set = new Set(hits);
  let run = '';
  let marked = false;
  const flush = () => {
    if (!run) return;
    if (marked) frag.append(el('mark', null, run));
    else frag.append(run);
    run = '';
  };
  [...text].forEach((ch, i) => {
    const m = set.has(i);
    if (m !== marked) {
      flush();
      marked = m;
    }
    run += ch;
  });
  flush();
  return frag;
}

export class SearchPalette {
  /**
   * host: { getRoot(), activeFile() → path, openFile(path), openLocation(path, line, opts),
   * documentSymbols(path), workspaceSymbols(query), commands() → [{ id, title, category }] }
   */
  constructor(host) {
    this.host = host;
    this.root = null;
    this.mode = 'all';
    this.options = { caseSensitive: false, regex: false, wholeWord: false };
    this.items = [];
    this.selected = 0;
    this.files = [];
    this.symbolCache = null;
    this.textResults = { query: null, results: [], state: 'idle' };
    this.workspaceResults = { query: null, results: [] };
    this.textTimer = null;
    this.symbolTimer = null;
  }

  get isOpen() {
    return !!this.root;
  }

  /** Open the palette, in a mode (all, files, symbols, text, commands) and with a query. */
  async open({ mode = 'all', query = '' } = {}) {
    if (this.isOpen) this.close();
    this.mode = mode;
    const backdrop = el('div', 'quick-input-backdrop');
    backdrop.addEventListener('mousedown', () => this.close());
    const box = el('div', 'quick-input search-palette');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Search');
    const head = el('div', 'quick-input-head');
    head.innerHTML = '<svg class="i" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>';
    this.input = el('input', 'quick-input-box');
    this.input.spellcheck = false;
    this.input.setAttribute('aria-label', 'Search files, symbols, text and commands');
    this.input.value = query;
    this.optionsEl = el('div', 'search-options');
    for (const [key, label, title] of [
      ['caseSensitive', 'Aa', 'Match Case'],
      ['wholeWord', 'ab', 'Match Whole Word'],
      ['regex', '.*', 'Use Regular Expression'],
    ]) {
      const b = el('button', 'search-option', label);
      b.title = title;
      b.dataset.option = key;
      b.classList.toggle('active', this.options[key]);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        this.options[key] = !this.options[key];
        b.classList.toggle('active', this.options[key]);
        this.textResults.query = null;
        this.update();
      });
      this.optionsEl.append(b);
    }
    const esc = el('kbd', 'quick-input-key', 'esc');
    head.append(this.input, this.optionsEl, esc);
    this.modesEl = el('div', 'search-modes');
    for (const m of MODES) {
      const b = el('button', 'search-mode', m.label);
      b.dataset.mode = m.id;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => this.setMode(m.id));
      this.modesEl.append(b);
    }
    this.list = el('div', 'quick-input-list');
    this.list.setAttribute('role', 'listbox');
    const footer = el('div', 'quick-input-footer');
    const hints = el('div', 'hints');
    hints.append(el('span', null, '↑↓ move'), el('span', null, '↵ open'), el('span', null, '⇥ next kind'));
    footer.append(hints, el('span', 'note', '>  commands   @  symbols   #  in the folder   /  text'));
    box.append(head, this.modesEl, this.list, footer);
    this.root = el('div', 'search-palette-root');
    this.root.append(backdrop, box);
    document.body.append(this.root);
    this.previousFocus = document.activeElement;
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.focus();
    this.input.select();
    this.symbolCache = null;
    this.workspaceResults = { query: null, results: [] };
    this.textResults = { query: null, results: [], state: 'idle' };
    this.files = [];
    this.update();
    // The folder's files (git's list, or a walk), then the results again.
    const root = this.host.getRoot();
    if (root) {
      this.files = await api.search.files(root).catch(() => []);
      if (this.isOpen) this.update();
    }
  }

  close() {
    if (!this.root) return;
    clearTimeout(this.textTimer);
    clearTimeout(this.symbolTimer);
    this.root.remove();
    this.root = null;
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
  }

  setMode(mode) {
    this.mode = mode;
    // A prefix typed for another kind no longer applies.
    if (PREFIXES[this.input.value[0]]) this.input.value = this.input.value.slice(1).trimStart();
    this.update();
    this.input.focus();
  }

  /** The kind and text of the query (a prefix wins over the chips). */
  parse() {
    const raw = this.input.value;
    const prefix = PREFIXES[raw[0]];
    if (prefix) return { mode: prefix, query: raw.slice(1).trim(), workspace: raw[0] === '#' };
    return { mode: this.mode, query: raw.trim(), workspace: false };
  }

  update() {
    if (!this.isOpen) return;
    const { mode, query, workspace } = this.parse();
    for (const b of this.modesEl.children) b.classList.toggle('active', b.dataset.mode === mode);
    this.optionsEl.classList.toggle('hidden', mode !== 'text' && mode !== 'all');
    const groups = [];
    if (mode === 'all' || mode === 'files') groups.push(['Files', this.fileItems(query, mode === 'files' ? 200 : GROUP_LIMIT.files)]);
    if (mode === 'all' || mode === 'symbols') groups.push(['Symbols', this.symbolItems(query, mode === 'symbols' ? 300 : GROUP_LIMIT.symbols, workspace || mode === 'all')]);
    if (mode === 'all' || mode === 'text') groups.push(['Text', this.textItems(query, mode === 'text' ? 300 : GROUP_LIMIT.text)]);
    if (mode === 'all' || mode === 'commands') groups.push(['Commands', this.commandItems(query, mode === 'commands' ? 200 : GROUP_LIMIT.commands)]);
    this.render(groups, { mode, query });
  }

  // --- sources ----------------------------------------------------------------------------

  fileItems(query, limit) {
    const root = this.host.getRoot();
    if (!root) return [{ empty: 'Open a folder to search its files.' }];
    const scored = [];
    for (const rel of this.files) {
      const base = rel.slice(rel.lastIndexOf('/') + 1);
      const onBase = fuzzy(query, base);
      const onPath = onBase ? null : fuzzy(query, rel);
      if (!onBase && !onPath) continue;
      const score = onBase ? onBase.score + 15 : onPath.score;
      scored.push({ rel, base, score, hits: onBase ? onBase.hits : null, pathHits: onPath?.hits || null });
      if (!query && scored.length > limit * 4) break;
    }
    scored.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length);
    return scored.slice(0, limit).map((f) => ({
      kind: 'file',
      label: f.base,
      hits: f.hits,
      description: f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '',
      icon: iconForFile(f.base),
      run: () => this.host.openFile(join(root, f.rel)),
    }));
  }

  symbolItems(query, limit, workspace) {
    const file = this.host.activeFile();
    const items = [];
    // The file in front: its symbols (asked once per opening).
    if (file) {
      if (!this.symbolCache || this.symbolCache.path !== file) {
        this.symbolCache = { path: file, list: null };
        this.host
          .documentSymbols(file)
          .then((list) => {
            if (this.symbolCache?.path === file) this.symbolCache.list = list || [];
            this.update();
          })
          .catch(() => {
            if (this.symbolCache?.path === file) this.symbolCache.list = [];
            this.update();
          });
      }
      for (const s of this.symbolCache.list || []) {
        const m = fuzzy(query, s.name);
        if (m) items.push({ s, path: file, score: m.score + 5, hits: m.hits, local: true });
      }
    }
    // The folder: workspace symbols from the language servers, for a query of 2+ characters.
    if (workspace && query.length >= 2) {
      if (this.workspaceResults.query !== query) {
        this.workspaceResults.query = query;
        clearTimeout(this.symbolTimer);
        this.symbolTimer = setTimeout(async () => {
          const results = await this.host.workspaceSymbols(query).catch(() => []);
          if (this.workspaceResults.query === query) {
            this.workspaceResults.results = results;
            this.update();
          }
        }, 180);
      }
      for (const s of this.workspaceResults.results) {
        if (s.path === file && items.some((i) => i.s.name === s.name && i.s.line === s.line)) continue;
        const m = fuzzy(query, s.name);
        if (m) items.push({ s, path: s.path, score: m.score, hits: m.hits, local: false });
      }
    }
    items.sort((a, b) => b.score - a.score || a.s.line - b.s.line);
    if (!query) items.sort((a, b) => (a.local === b.local ? a.s.line - b.s.line : a.local ? -1 : 1));
    const root = this.host.getRoot();
    const rel = (p) => (root && p.startsWith(root) ? p.slice(root.length + 1) : p);
    const out = items.slice(0, limit).map(({ s, path, hits }) => ({
      kind: 'symbol',
      label: s.name,
      hits,
      mono: true,
      glyph: GLYPHS[s.kind] || '·',
      symbolKind: s.kind,
      description: `${rel(path).split('/').pop()}:${s.line}${s.container ? ` · ${s.container}` : ''}`,
      run: () => this.host.openLocation(path, s.line, { focus: true }),
    }));
    if (!out.length && file && !this.symbolCache?.list) return [{ empty: 'Reading symbols...' }];
    if (!out.length && !file && !(workspace && query.length >= 2)) return [{ empty: 'Open a file to see its symbols, or type # and a name to search the folder.' }];
    return out;
  }

  textItems(query, limit) {
    const root = this.host.getRoot();
    if (!root) return [{ empty: 'Open a folder to search its text.' }];
    if (query.length < 2) return [{ empty: 'Type two or more characters to search the text of the files.' }];
    const key = JSON.stringify([query, this.options]);
    if (this.textResults.query !== key) {
      this.textResults = { query: key, results: [], state: 'searching' };
      clearTimeout(this.textTimer);
      this.textTimer = setTimeout(async () => {
        try {
          const res = await api.search.text({ root, query, ...this.options, maxResults: 300 });
          if (this.textResults.query === key && !res.cancelled) this.textResults = { query: key, results: res.results, state: 'done', truncated: res.truncated, files: res.files };
        } catch (err) {
          if (this.textResults.query === key) this.textResults = { query: key, results: [], state: 'error', error: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
        }
        if (this.isOpen) this.update();
      }, 220);
    }
    const t = this.textResults;
    if (t.state === 'searching') return [{ empty: 'Searching...' }];
    if (t.state === 'error') return [{ empty: t.error, error: true }];
    if (!t.results.length) return [{ empty: `No text matches "${query}".` }];
    return t.results.slice(0, limit).map((r) => ({
      kind: 'text',
      label: r.preview.trim(),
      previewHit: { from: r.previewColumn - (r.preview.length - r.preview.trimStart().length), length: r.length },
      mono: true,
      icon: iconForFile(r.path),
      description: `${r.path}:${r.line}`,
      run: () => this.host.openLocation(join(root, r.path), r.line, { column: r.column, focus: true }),
    }));
  }

  commandItems(query, limit) {
    const scored = [];
    // Among everything else (All), a command shows only when its name contains the query.
    const strict = this.parse().mode === 'all';
    for (const c of this.host.commands()) {
      const text = `${c.category ? `${c.category}: ` : ''}${c.title}`;
      if (strict && query && !text.toLowerCase().includes(query.toLowerCase())) continue;
      const m = fuzzy(query, text);
      if (m) scored.push({ c, text, ...m });
    }
    if (query) scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ c, text, hits }) => ({
      kind: 'command',
      label: text,
      hits,
      key: keybindingLabel(c.id) || '',
      codicon: c.icon || 'symbol-event',
      run: () => executeCommand(c.id),
    }));
  }

  // --- the list ---------------------------------------------------------------------------

  render(groups, { mode }) {
    this.items = [];
    const nodes = [];
    for (const [title, items] of groups) {
      const real = items.filter((i) => !i.empty);
      if (mode === 'all' && !real.length && !items.some((i) => i.empty === 'Searching...' || i.empty === 'Reading symbols...')) continue;
      const header = el('div', 'quick-input-group');
      header.append(document.createTextNode(title));
      if (real.length) header.append(el('span', 'quick-input-count', String(real.length)));
      nodes.push(header);
      for (const item of items) {
        if (item.empty) {
          nodes.push(el('div', `quick-input-empty${item.error ? ' error' : ''}`, item.empty));
          continue;
        }
        const index = this.items.length;
        this.items.push(item);
        nodes.push(this.row(item, index));
      }
    }
    if (!this.items.length && !nodes.length) nodes.push(el('div', 'quick-input-empty', 'Nothing found.'));
    this.selected = Math.min(this.selected, Math.max(this.items.length - 1, 0));
    this.list.replaceChildren(...nodes);
    this.markSelected();
  }

  row(item, index) {
    const row = el('div', `quick-input-item kind-${item.kind}`);
    row.dataset.index = String(index);
    row.setAttribute('role', 'option');
    const glyph = el('span', `quick-input-glyph${item.kind === 'symbol' ? ` symbol kind-${item.symbolKind}` : ''}`);
    if (item.glyph) glyph.textContent = item.glyph;
    else if (item.icon) {
      const icon = el('span', 'file-icon', item.icon.text);
      icon.style.color = item.icon.color;
      glyph.append(icon);
    } else glyph.append(el('span', `codicon codicon-${item.codicon || (item.kind === 'file' ? 'file' : 'search')}`));
    const text = el('div', 'quick-input-text');
    const line = el('div', 'quick-input-row');
    const label = el('span', `quick-input-label${item.mono ? ' mono' : ''}`);
    if (item.previewHit) {
      const { from, length } = item.previewHit;
      const start = Math.max(0, from);
      label.append(item.label.slice(0, start), el('mark', null, item.label.slice(start, start + length)), item.label.slice(start + length));
    } else label.append(highlight(item.label, item.hits));
    line.append(label);
    if (item.description) line.append(el('span', 'quick-input-description', item.description));
    text.append(line);
    row.append(glyph, text);
    if (item.key) row.append(el('kbd', 'quick-input-key', item.key));
    row.addEventListener('mousemove', () => {
      if (this.selected !== index) {
        this.selected = index;
        this.markSelected(false);
      }
    });
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.accept(index);
    });
    return row;
  }

  markSelected(scroll = true) {
    for (const row of this.list.querySelectorAll('.quick-input-item')) {
      const on = Number(row.dataset.index) === this.selected;
      row.classList.toggle('selected', on);
      row.setAttribute('aria-selected', String(on));
      if (on && scroll) row.scrollIntoView({ block: 'nearest' });
    }
  }

  accept(index = this.selected) {
    const item = this.items[index];
    if (!item) return;
    this.close();
    item.run();
  }

  onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.items.length) return;
      this.selected = (this.selected + (e.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
      this.markSelected();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.accept();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = MODES.findIndex((m) => m.id === this.parse().mode);
      this.setMode(MODES[(i + (e.shiftKey ? MODES.length - 1 : 1)) % MODES.length].id);
    }
    e.stopPropagation();
  }
}

export const SEARCH_KEY = isMac ? '⌘K' : 'Ctrl+K';
