// The Markdown preview, next to the editor or instead of it: a Markdown file (and a Mermaid .mmd file, as its diagram)
// shows as GitHub renders it (render.js), updated as it changes, from typing or from an agent.
// - MODES: Source, Split (side by side) or Preview. A file opens in the mode last chosen (Preview at first); choosing
//   one, with the buttons at the top right or a command, is remembered for the next file.
// - SYNC: in Split, the editor and the preview scroll together; a double-click in the preview goes to its source line.
// - LINKS: web and mail links open in the browser, links to files open them in Longhand, #anchors scroll.
// - PICTURES: relative paths are read from the folder (as data: URLs; the page loads no files), https pictures load
//   (badges), and nothing else does.
// - MERMAID: diagrams render with Mermaid (loaded the first time one is shown), cached by their text so typing
//   elsewhere doesn't redraw them. While a diagram has an error, its message shows over the last version that
//   rendered. A diagram opens in a viewer that zooms and pans, and copies as SVG.
// - MATH: $…$, $$…$$ and ```math are typeset with KaTeX.
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { EditorView } from '@codemirror/view';
import { renderMarkdown } from './render.js';
import { basename, dirname } from '../platform/path.js';

const api = window.longhand;
export const MODES = ['source', 'split', 'preview'];
const MODE_KEY = 'longhand.markdown.viewMode';
const WIDTH_KEY = 'longhand.markdown.previewWidth';
const RENDER_DELAY = 120;
const MAX_DIAGRAMS_CACHED = 200;

export const isPreviewable = (tab) => tab?.kind === 'text' && !!tab.lang?.preview && !tab.untitled;
const isDiagramFile = (tab) => tab?.lang?.id === 'mermaid';

/** A path with "." and ".." resolved (either separator). */
function normalize(path) {
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const parts = [];
  for (const part of path.split(/[\\/]/)) {
    if (part === '.' || (part === '' && parts.length)) continue;
    if (part === '..' && parts.length > 1) parts.pop();
    else parts.push(part);
  }
  return parts.join(sep) || sep;
}

let mermaidLoading = null;
/** Mermaid's bundle (out/renderer/mermaid.js), once. */
function loadMermaid() {
  if (window.LonghandMermaid) return Promise.resolve(window.LonghandMermaid);
  mermaidLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'mermaid.js';
    script.onload = () => (window.LonghandMermaid ? resolve(window.LonghandMermaid) : reject(new Error('Mermaid did not start')));
    script.onerror = () => reject(new Error('Mermaid could not be loaded'));
    document.head.append(script);
  });
  mermaidLoading.catch(() => (mermaidLoading = null));
  return mermaidLoading;
}

const button = (icon, title, onClick) => {
  const b = document.createElement('button');
  b.className = `action codicon codicon-${icon}`;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return b;
};

export class MarkdownPreview {
  /**
   * editor: the editor part; getRoot(): the open folder; openFile(path): open a file in Longhand;
   * message(text, detail): tell the user; onModeChange(): the mode of the active tab changed.
   */
  constructor({ editor, getRoot, openFile, message, onModeChange }) {
    this.editor = editor;
    this.getRoot = getRoot;
    this.openFile = openFile;
    this.message = message;
    this.onModeChange = onModeChange;
    this.root = document.getElementById('markdown-preview');
    this.sash = document.getElementById('markdown-preview-sash');
    this.split = document.getElementById('editor-split');
    this.root.tabIndex = -1;
    this.body = document.createElement('article');
    this.body.className = 'markdown-body';
    this.root.append(this.body);
    this.tab = null; // the tab shown
    this.lastText = null;
    this.renderedTab = null;
    this.diagrams = new Map(); // diagram text -> { svg } | { error }
    this.lastGood = []; // per diagram (by its place in the document): the last svg that rendered
    this.images = new Map(); // path -> data: URL
    this.lines = []; // [{ line, el }] in document order, for the scroll sync
    this.ignoreScroll = { editor: 0, preview: 0 };
    const stored = localStorage.getItem(MODE_KEY);
    this.preferred = MODES.includes(stored) ? stored : 'preview';
    const width = Number(localStorage.getItem(WIDTH_KEY));
    if (width > 0) this.root.style.width = `${width}px`;
    this.installSash();
    this.body.addEventListener('click', (e) => this.onClick(e));
    this.body.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.root.addEventListener('scroll', () => this.syncToEditor(), { passive: true });
    editor.view.scrollDOM.addEventListener('scroll', () => this.syncFromEditor(), { passive: true });
  }

  /** The mode a tab shows in: its own once chosen, else the one last chosen. */
  modeOf(tab) {
    if (!isPreviewable(tab)) return 'source';
    tab.markdownMode ||= this.preferred;
    return tab.markdownMode;
  }

  /** Shows the active tab in `mode`; `remember` keeps it for the next files opened. */
  setMode(mode, { remember = true } = {}) {
    const tab = this.editor.active;
    if (!isPreviewable(tab) || !MODES.includes(mode)) return;
    tab.markdownMode = mode;
    if (remember) {
      this.preferred = mode;
      localStorage.setItem(MODE_KEY, mode);
    }
    this.update({ focus: true });
  }

  /** The active tab, or its mode, changed: show or hide the preview as the mode says. */
  update({ focus = false } = {}) {
    const tab = this.editor.active;
    const mode = this.modeOf(tab);
    const visible = isPreviewable(tab) && mode !== 'source';
    this.root.classList.toggle('hidden', !visible);
    this.sash.classList.toggle('hidden', !visible || mode !== 'split');
    this.split.classList.toggle('markdown-preview-only', visible && mode === 'preview');
    this.root.classList.toggle('preview-only', visible && mode === 'preview');
    this.tab = visible ? tab : null;
    if (visible) this.render({ force: tab !== this.renderedTab });
    requestAnimationFrame(() => this.editor.view.requestMeasure());
    const focusInEditor = this.editor.view.dom.contains(document.activeElement) || document.activeElement === document.body;
    if (visible && mode === 'preview' && (focus || focusInEditor)) this.root.focus({ preventScroll: true });
    else if (focus) this.editor.focus();
    this.onModeChange?.();
  }

  /** The document or the selection changed. */
  changed() {
    if (!this.tab) return;
    const text = this.editor.docOf(this.tab).toString();
    if (text !== this.lastText) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.render(), RENDER_DELAY);
    } else if (this.modeOf(this.tab) === 'preview') {
      // The cursor moved with the editor hidden (the outline, a search): show that place.
      const line = this.editor.view.state.doc.lineAt(this.editor.view.state.selection.main.head).number;
      if (line !== this.cursorLine) this.scrollToLine(line);
    }
    this.cursorLine = this.editor.view.state.doc.lineAt(this.editor.view.state.selection.main.head).number;
  }

  /** Files changed on disk: pictures read again. */
  filesChanged(paths) {
    let shown = false;
    for (const path of paths) shown = this.images.delete(path) || shown;
    if (shown && this.tab) this.render({ force: true });
  }

  render({ force = false } = {}) {
    const tab = this.tab;
    if (!tab) return;
    const text = this.editor.docOf(tab).toString();
    if (!force && text === this.lastText && tab === this.renderedTab) return;
    const scrollTop = this.root.scrollTop;
    const { html, mermaid, math } = renderMarkdown(text, { diagram: isDiagramFile(tab) });
    // Parsed inert (a template), so no picture starts loading by its original address.
    const template = document.createElement('template');
    template.innerHTML = html;
    this.prepareImages(template.content, tab.path);
    this.body.replaceChildren(template.content);
    this.body.classList.toggle('diagram-only', isDiagramFile(tab));
    if (math) this.typeset();
    const newTab = tab !== this.renderedTab;
    if (newTab) this.lastGood = []; // before the diagrams: those from the cache are shown at once
    if (mermaid) this.renderDiagrams();
    this.lastText = text;
    this.renderedTab = tab;
    this.collectLines();
    if (newTab) {
      this.root.scrollTop = 0;
      if (this.modeOf(tab) === 'split') this.syncFromEditor();
    } else this.root.scrollTop = scrollTop;
  }

  // --- math and pictures -----------------------------------------------------------------------------------------

  typeset() {
    for (const el of this.body.querySelectorAll('[data-tex]')) {
      const display = el.classList.contains('math-display');
      try {
        el.innerHTML = katex.renderToString(el.dataset.tex, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 1000 });
      } catch (err) {
        el.textContent = el.dataset.tex;
        el.classList.add('math-error');
        el.title = err.message;
      }
    }
  }

  prepareImages(root, docPath) {
    for (const img of root.querySelectorAll('img')) {
      img.loading = 'lazy';
      const src = (img.getAttribute('src') || '').trim();
      if (/^(https:|data:image\/)/i.test(src)) continue;
      img.removeAttribute('src');
      if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
        img.classList.add('blocked');
        if (src) img.title = `Not shown: ${src}`;
        continue;
      }
      let clean = src.split(/[?#]/)[0];
      try {
        clean = decodeURI(clean);
      } catch {
        /* as written */
      }
      const base = clean.startsWith('/') ? this.getRoot() || dirname(docPath) : dirname(docPath);
      const path = normalize(`${base}/${clean.replace(/^\/+/, '')}`);
      const cached = this.images.get(path);
      if (cached) {
        img.src = cached;
        continue;
      }
      img.classList.add('loading');
      api.fs.readImage(path).then(
        (url) => {
          this.images.set(path, url);
          img.classList.remove('loading');
          img.src = url;
        },
        (err) => {
          img.classList.remove('loading');
          img.classList.add('broken');
          img.title = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        }
      );
    }
  }

  // --- diagrams --------------------------------------------------------------------------------------------------

  async renderDiagrams() {
    const blocks = [...this.body.querySelectorAll('.mermaid-block')];
    const waiting = [];
    blocks.forEach((block, index) => {
      const code = block.querySelector('.mermaid-source')?.textContent ?? '';
      block.dataset.index = String(index);
      const result = this.diagrams.get(code);
      if (result) this.showDiagram(block, code, result);
      else {
        block.classList.add('rendering');
        waiting.push({ block, code });
      }
    });
    if (!waiting.length) return;
    let mermaid;
    try {
      mermaid = await loadMermaid();
    } catch (err) {
      for (const { block, code } of waiting) this.showDiagram(block, code, { error: err.message });
      return;
    }
    for (const { block, code } of waiting) {
      let result = this.diagrams.get(code);
      if (!result) {
        result = await mermaid.render(code);
        this.diagrams.set(code, result);
        if (this.diagrams.size > MAX_DIAGRAMS_CACHED) this.diagrams.delete(this.diagrams.keys().next().value);
      }
      if (block.isConnected) this.showDiagram(block, code, result);
    }
    this.collectLines();
  }

  showDiagram(block, code, result) {
    block.classList.remove('rendering');
    const index = Number(block.dataset.index);
    const figure = document.createElement('div');
    figure.className = 'mermaid-diagram';
    const parts = [];
    if (result.svg) {
      this.lastGood[index] = result.svg;
      figure.innerHTML = result.svg;
      figure.title = 'Double-click to open the diagram';
      figure.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.openViewer(result.svg);
      });
      const tools = document.createElement('div');
      tools.className = 'mermaid-tools';
      tools.append(
        button('screen-full', 'Open the diagram (zoom and pan)', () => this.openViewer(result.svg)),
        button('copy', 'Copy as SVG', () => {
          api.app.copyText(result.svg);
          this.flash(block, 'SVG copied');
        })
      );
      parts.push(figure, tools);
      block.classList.remove('has-error');
    } else {
      block.classList.add('has-error');
      const error = document.createElement('div');
      error.className = 'mermaid-error';
      const title = document.createElement('strong');
      title.textContent = 'Mermaid: ';
      const text = document.createElement('span');
      text.textContent = result.error || 'the diagram has an error.';
      error.append(title, text);
      parts.push(error);
      if (this.lastGood[index]) {
        figure.classList.add('stale');
        figure.innerHTML = this.lastGood[index];
        figure.title = 'The last version that rendered';
        parts.push(figure);
      } else {
        const source = document.createElement('pre');
        source.className = 'mermaid-source visible';
        source.textContent = code;
        parts.push(source);
      }
    }
    const keep = block.querySelector('.mermaid-source:not(.visible)');
    block.replaceChildren(...parts, ...(keep ? [keep] : []));
  }

  flash(block, text) {
    const note = document.createElement('div');
    note.className = 'mermaid-flash';
    note.textContent = text;
    block.append(note);
    setTimeout(() => note.remove(), 1400);
  }

  /** A diagram, alone: zoom (wheel, buttons), pan (drag), fit (double-click), copy as SVG. */
  openViewer(svg) {
    const overlay = document.createElement('div');
    overlay.className = 'mermaid-viewer';
    const card = document.createElement('div');
    card.className = 'mermaid-viewer-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Diagram');
    const head = document.createElement('div');
    head.className = 'mermaid-viewer-head';
    const title = document.createElement('span');
    title.className = 'mermaid-viewer-title';
    title.textContent = 'Diagram';
    const zoomLabel = document.createElement('span');
    zoomLabel.className = 'mermaid-viewer-zoom';
    const stage = document.createElement('div');
    stage.className = 'mermaid-viewer-stage';
    const canvas = document.createElement('div');
    canvas.className = 'mermaid-viewer-canvas';
    canvas.innerHTML = svg;
    stage.append(canvas);
    let scale = 1;
    let x = 0;
    let y = 0;
    const apply = () => {
      canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    };
    const fit = () => {
      const box = stage.getBoundingClientRect();
      const el = canvas.firstElementChild;
      const w = el?.getBoundingClientRect().width / scale || 1;
      const h = el?.getBoundingClientRect().height / scale || 1;
      scale = Math.min(Math.max(Math.min((box.width - 48) / w, (box.height - 48) / h), 0.1), 4);
      x = (box.width - w * scale) / 2;
      y = (box.height - h * scale) / 2;
      apply();
    };
    const zoomAt = (factor, cx, cy) => {
      const next = Math.min(Math.max(scale * factor, 0.1), 8);
      x = cx - (cx - x) * (next / scale);
      y = cy - (cy - y) * (next / scale);
      scale = next;
      apply();
    };
    const center = () => {
      const box = stage.getBoundingClientRect();
      return [box.width / 2, box.height / 2];
    };
    const close = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    head.append(
      title,
      zoomLabel,
      button('zoom-out', 'Zoom out', () => zoomAt(1 / 1.25, ...center())),
      button('zoom-in', 'Zoom in', () => zoomAt(1.25, ...center())),
      button('screen-normal', 'Fit', fit),
      button('copy', 'Copy as SVG', () => api.app.copyText(svg)),
      button('close', 'Close (Esc)', close)
    );
    card.append(head, stage);
    overlay.append(card);
    overlay.addEventListener('mousedown', (e) => e.target === overlay && close());
    stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const box = stage.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - box.left, e.clientY - box.top);
      },
      { passive: false }
    );
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('panning');
      const start = { px: e.clientX, py: e.clientY, x, y };
      const move = (ev) => {
        x = start.x + ev.clientX - start.px;
        y = start.y + ev.clientY - start.py;
        apply();
      };
      const up = () => {
        stage.classList.remove('panning');
        stage.removeEventListener('pointermove', move);
        stage.removeEventListener('pointerup', up);
      };
      stage.addEventListener('pointermove', move);
      stage.addEventListener('pointerup', up);
    });
    stage.addEventListener('dblclick', fit);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    requestAnimationFrame(fit);
  }

  // --- links and the source --------------------------------------------------------------------------------------

  async onClick(e) {
    const link = e.target.closest('a');
    if (!link || !this.tab) return;
    e.preventDefault();
    const href = (link.getAttribute('href') || '').trim();
    if (!href) return;
    if (href.startsWith('#')) return this.scrollToAnchor(href.slice(1));
    if (/^(https?:|mailto:)/i.test(href)) {
      await api.app.openExternal(href).catch((err) => this.message('Unable to open the link', err.message));
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return;
    const [target] = href.split('#');
    let clean = target.split('?')[0];
    try {
      clean = decodeURI(clean);
    } catch {
      /* as written */
    }
    const base = clean.startsWith('/') ? this.getRoot() || dirname(this.tab.path) : dirname(this.tab.path);
    const path = normalize(`${base}/${clean.replace(/^\/+/, '')}`);
    const stat = await api.fs.stat(path).catch(() => null);
    if (!stat?.exists) return this.message(`'${href}' was not found`, `Relative links open files of the folder, from ${basename(dirname(this.tab.path))}.`);
    if (stat.isDirectory) return this.message(`'${href}' is a folder`, 'Open its files from the explorer.');
    await this.openFile(path);
  }

  scrollToAnchor(name) {
    let id = name;
    try {
      id = decodeURIComponent(name);
    } catch {
      /* as written */
    }
    const el = this.body.querySelector(`[id="user-content-${CSS.escape(id)}"]`) || this.body.querySelector(`[id="${CSS.escape(id)}"]`) || this.body.querySelector(`[name="${CSS.escape(id)}"]`);
    if (el) this.root.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' });
  }

  /** A double-click goes to the source of the block clicked (in Preview, the editor opens next to it). */
  onDoubleClick(e) {
    if (e.target.closest('a, .mermaid-diagram, .mermaid-tools') || !this.tab) return;
    const el = e.target.closest('[data-source-line]');
    if (!el) return;
    const line = Number(el.dataset.sourceLine);
    if (this.modeOf(this.tab) === 'preview') {
      this.tab.markdownMode = 'split';
      this.update();
    }
    const view = this.editor.view;
    const pos = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from;
    this.ignoreScroll.editor = performance.now() + 300;
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    view.focus();
  }

  // --- scrolling together ----------------------------------------------------------------------------------------

  collectLines() {
    this.lines = [...this.body.querySelectorAll('[data-source-line]')]
      .map((el) => ({ line: Number(el.dataset.sourceLine), el }))
      .filter((l) => l.line > 0)
      .sort((a, b) => a.line - b.line);
  }

  /** The preview's offset for a source line, between the blocks around it. */
  offsetOfLine(line) {
    const lines = this.lines;
    if (!lines.length) return 0;
    let before = lines[0];
    let after = null;
    for (const l of lines) {
      if (l.line <= line) before = l;
      else {
        after = l;
        break;
      }
    }
    const top = before.el.offsetTop;
    if (!after || after.line === before.line) return top + (line > before.line ? Math.min(before.el.offsetHeight, 0) : 0);
    const ratio = Math.min(Math.max((line - before.line) / (after.line - before.line), 0), 1);
    return top + ratio * (after.el.offsetTop - top);
  }

  /** The source line at the preview's offset. */
  lineAtOffset(offset) {
    const lines = this.lines;
    if (!lines.length) return 1;
    let before = lines[0];
    let after = null;
    for (const l of lines) {
      if (l.el.offsetTop <= offset) before = l;
      else {
        after = l;
        break;
      }
    }
    if (!after) return before.line;
    const span = after.el.offsetTop - before.el.offsetTop;
    const ratio = span > 0 ? Math.min(Math.max((offset - before.el.offsetTop) / span, 0), 1) : 0;
    return Math.round(before.line + ratio * (after.line - before.line));
  }

  /** Shows a source line in the preview (a heading picked in the outline), if the active tab shows its preview. */
  revealLine(line) {
    if (this.tab && this.editor.active === this.tab && this.modeOf(this.tab) !== 'source') this.scrollToLine(line);
  }

  scrollToLine(line) {
    this.ignoreScroll.preview = performance.now() + 150;
    this.root.scrollTop = Math.max(this.offsetOfLine(line) - 16, 0);
  }

  syncFromEditor() {
    if (!this.tab || this.modeOf(this.tab) !== 'split' || this.editor.active !== this.tab) return;
    if (performance.now() < this.ignoreScroll.editor) return;
    const view = this.editor.view;
    const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
    const line = view.state.doc.lineAt(block.from).number;
    if (view.scrollDOM.scrollTop <= 0) {
      this.ignoreScroll.preview = performance.now() + 150;
      this.root.scrollTop = 0;
      return;
    }
    this.scrollToLine(line);
  }

  syncToEditor() {
    if (!this.tab || this.modeOf(this.tab) !== 'split' || this.editor.active !== this.tab) return;
    if (performance.now() < this.ignoreScroll.preview) return;
    const view = this.editor.view;
    const line = this.root.scrollTop <= 0 ? 1 : this.lineAtOffset(this.root.scrollTop + 16);
    const pos = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from;
    this.ignoreScroll.editor = performance.now() + 150;
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
  }

  // --- the sash between the editor and the preview -----------------------------------------------------------------

  installSash() {
    this.sash.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.sash.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startWidth = this.root.getBoundingClientRect().width;
      const max = () => this.split.getBoundingClientRect().width - 200;
      document.body.classList.add('sash-dragging-x');
      const move = (ev) => {
        this.root.style.width = `${Math.round(Math.min(Math.max(startWidth - (ev.clientX - startX), 240), max()))}px`;
      };
      const up = () => {
        this.sash.removeEventListener('pointermove', move);
        this.sash.removeEventListener('pointerup', up);
        document.body.classList.remove('sash-dragging-x');
        localStorage.setItem(WIDTH_KEY, String(Math.round(this.root.getBoundingClientRect().width)));
        this.editor.view.requestMeasure();
      };
      this.sash.addEventListener('pointermove', move);
      this.sash.addEventListener('pointerup', up);
    });
  }
}
