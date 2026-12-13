// Terminal panel: xterm.js instances backed by node-pty processes in the main
// process. Several terminals can exist; one is shown at a time. Most run the user's
// shell; the debugger can also start a program directly in one ("run in terminal"),
// which then stays open after the program ends until a key is pressed.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';

const api = window.longhand;
let nextKey = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The design's palette: the panel's colour behind, accents for the ANSI colours.
const THEME = {
  background: '#14151B',
  foreground: '#B4B9C6',
  cursor: '#B4B9C6',
  cursorAccent: '#14151B',
  selectionBackground: 'rgba(125, 166, 255, 0.28)',
  black: '#2A2D39',
  red: '#FF8A75',
  green: '#6FD6C2',
  yellow: '#F2B77E',
  blue: '#7DA6FF',
  magenta: '#C3A6FF',
  cyan: '#6FD6C2',
  white: '#D3D7E2',
  brightBlack: '#8A90A0',
  brightRed: '#FFA393',
  brightGreen: '#8FE3D3',
  brightYellow: '#F6C99C',
  brightBlue: '#A9C3FF',
  brightMagenta: '#D5BFFF',
  brightCyan: '#8FE3D3',
  brightWhite: '#FFFFFF',
};
const FONT = "'JetBrains Mono', ui-monospace, monospace";
const FONT_SIZE = 13;

/**
 * Draw with WebGL, as terminals usually do: block and box-drawing characters are drawn to fill
 * their cells, so the art and frames of full-screen programs join up. Without WebGL, or when the
 * GPU drops the context, the terminal goes on drawing with the DOM.
 */
function useWebgl(term) {
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch {
    // the DOM renderer stays
  }
}

/** The rows on screen as text, wrapped rows joined (WebGL draws them on a canvas, not in the DOM). */
function screenText(term) {
  const b = term.buffer.active;
  const rows = [];
  for (let y = b.viewportY; y < b.viewportY + term.rows; y++) {
    const line = b.getLine(y);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && rows.length) rows[rows.length - 1] += text;
    else rows.push(text);
  }
  return rows.join('\n');
}

export class TerminalPanel {
  constructor({ layout, getCwd, onFocusLeave, platform }) {
    this.layout = layout;
    this.isWindows = platform === 'win32';
    this.getCwd = getCwd;
    this.onFocusLeave = onFocusLeave || (() => {});
    this.instances = [];
    this.active = null;
    this.early = new Map(); // output that arrived before the instance knew its id

    this.containerEl = document.getElementById('terminal-container');
    this.selectEl = document.getElementById('terminal-select');
    this.panelEl = document.getElementById('panel');

    api.pty.onData((id, data) => {
      const inst = this.byId(id);
      if (inst) {
        inst.term.write(data);
        inst.lastOutput = performance.now();
      } else this.early.set(id, (this.early.get(id) || '') + data);
    });
    api.pty.onExit((id, code) => this.onExit(id, code));

    this.selectEl.addEventListener('change', () => {
      const inst = this.instances.find((i) => String(i.key) === this.selectEl.value);
      if (inst) this.setActive(inst, true);
    });

    this.panelEl.querySelector('.panel-actions').addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'newTerminal') this.create();
      else if (action === 'killTerminal') this.kill();
      else if (action === 'maximize') this.toggleMaximized();
      else if (action === 'hidePanel') this.hide();
    });

    // Re-fit when the panel is resized, shown, or the window changes size.
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => this.fit());
    }).observe(this.containerEl);

    layout.onDidChange(() => this.updateMaximizeButton());
    this.updateMaximizeButton();
  }

  byId(id) {
    return this.instances.find((i) => i.id === id);
  }

  get hasFocus() {
    return this.containerEl.contains(document.activeElement);
  }

  get count() {
    return this.instances.length;
  }

  fit() {
    const inst = this.active;
    if (!inst || !this.layout.panelVisible || !this.containerEl.clientHeight) return;
    try {
      inst.fit.fit();
    } catch {
      /* not measurable yet */
    }
  }

  /**
   * A new terminal running the user's shell, or `command` with `args` and `env` (kept open
   * when it ends if `keepOpen`).
   */
  async create({ cwd, name, focus = true, command, args, env, keepOpen = false, isDebug = false } = {}) {
    this.layout.showPanel('terminal'); // must be visible to measure rows/cols

    const el = document.createElement('div');
    el.className = 'terminal-instance';
    this.containerEl.append(el);

    // Load the font's faces before the terminal measures its cells: the WebGL renderer keeps each
    // glyph it has drawn, so a face that arrived later would never be used.
    await Promise.all(['', 'bold ', 'italic '].map((style) => document.fonts.load(`${style}${FONT_SIZE}px ${FONT}`).catch(() => {})));
    const term = new Terminal({
      fontFamily: FONT,
      fontSize: FONT_SIZE,
      lineHeight: 1, // a terminal's usual spacing: rows touch, as full-screen programs expect
      theme: THEME,
      cursorBlink: true,
      scrollback: 5000,
      minimumContrastRatio: 4.5,
      drawBoldTextInBrightColors: true,
      macOptionIsMeta: false,
      rescaleOverlappingGlyphs: true, // symbols wider than the font's cells are fitted into them
      allowProposedApi: true, // term.unicode
    });
    // Character widths as current programs count them: emoji and CJK take two cells.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    useWebgl(term);
    el.screenText = () => screenText(term); // for tests and tools that read the screen

    const inst = { key: nextKey++, id: null, term, fit, el, title: name || 'terminal', keepOpen, isDebug };
    this.instances.push(inst);
    this.setActive(inst, false);
    this.fit();

    let info;
    try {
      info = await api.pty.create({ cols: term.cols, rows: term.rows, cwd: cwd || this.getCwd(), command, args, env });
    } catch (err) {
      term.write(`\x1b[31mFailed to start the terminal process: ${err.message}\x1b[0m\r\n`);
      return inst;
    }
    inst.id = info.id;
    inst.pid = info.pid;
    inst.title = name || info.shell;
    inst.cwd = info.cwd;
    term.onData((data) => {
      if (inst.exited) this.dispose(inst);
      else api.pty.write(inst.id, data);
    });
    term.onResize(({ cols, rows }) => api.pty.resize(inst.id, cols, rows));
    if (this.early.has(info.id)) {
      term.write(this.early.get(info.id));
      this.early.delete(info.id);
      inst.lastOutput = performance.now();
    }
    // The panel may have been resized while the process was starting.
    this.fit();
    api.pty.resize(inst.id, term.cols, term.rows);

    this.renderSelect();
    if (focus && this.active === inst) term.focus();
    return inst;
  }

  // --- Run (F5) -------------------------------------------------------------

  get runInstance() {
    return this.instances.find((i) => i.isRun && i.id != null) || null;
  }

  /** Resolve once the shell has printed something (after `since`) and then gone quiet: its prompt is up. */
  async whenQuiet(inst, quietMs = 200, timeoutMs = 4000, since = 0) {
    const start = performance.now();
    while (performance.now() - start < timeoutMs) {
      if (inst.lastOutput >= since && performance.now() - inst.lastOutput >= quietMs) return;
      await sleep(50);
    }
  }

  /** A new terminal that types `line` once its shell has settled, as the user would (they see it run). */
  async runInNew(line, { name, cwd } = {}) {
    const inst = await this.create({ cwd, name, focus: true });
    if (inst.id == null) return null;
    await this.whenQuiet(inst);
    api.pty.write(inst.id, `${line}\r`);
    return inst;
  }

  /**
   * Run a command line in the dedicated "Run" terminal, reusing it between
   * runs. A program still running from the previous run is interrupted first.
   */
  async run(command, cwd) {
    let inst = this.runInstance;
    if (!inst) {
      inst = await this.create({ cwd, name: 'Run', focus: false });
      if (inst.id == null) return false;
      inst.isRun = true;
      await this.whenQuiet(inst);
    } else {
      this.layout.showPanel('terminal');
      this.setActive(inst, false);
      if (await api.pty.isBusy(inst.id)) {
        const interruptedAt = performance.now();
        api.pty.write(inst.id, '\x03');
        for (let i = 0; i < 40 && (await api.pty.isBusy(inst.id)); i++) await sleep(50);
        await this.whenQuiet(inst, 100, 1000, interruptedAt);
      }
    }

    let line = command;
    if (cwd && cwd !== inst.cwd) {
      line = this.isWindows ? `Set-Location "${cwd}"; ${command}` : `cd "${cwd}" && ${command}`;
      inst.cwd = cwd;
    }
    inst.term.clear(); // each run starts with a clean screen
    api.pty.write(inst.id, `${line}\r`);
    return true;
  }

  /** Interrupt the program running in the Run terminal (Ctrl+C). */
  stopRun() {
    const inst = this.runInstance;
    if (inst) api.pty.write(inst.id, '\x03');
  }

  // --- for agents --------------------------------------------------------------

  /** A terminal by number (1-based, as listed) or name; the active one when omitted. */
  find(ref) {
    if (ref === undefined || ref === null || ref === '') return this.active;
    const n = Number(ref);
    if (Number.isInteger(n) && n >= 1 && n <= this.instances.length) return this.instances[n - 1];
    const name = String(ref).toLowerCase();
    return this.instances.find((i) => i.title.toLowerCase() === name) || this.instances.find((i) => i.title.toLowerCase().includes(name)) || null;
  }

  describe() {
    return this.instances.map((inst, index) => ({
      number: index + 1,
      name: inst.title,
      cwd: inst.cwd || null,
      active: inst === this.active,
      ...(inst.isRun ? { run: true } : {}),
      ...(inst.exited ? { exited: true, exitCode: inst.exitCode } : {}),
    }));
  }

  /** Text of the cursor's line up to the cursor (at a prompt: the prompt). */
  promptText(inst) {
    const b = inst.term.buffer.active;
    return b.getLine(b.baseY + b.cursorY)?.translateToString(true, 0, b.cursorX) ?? '';
  }

  /** Absolute buffer line where the next output will be written. */
  cursorLine(inst) {
    const b = inst.term.buffer.active;
    return b.baseY + b.cursorY;
  }

  /** Text of buffer lines `from`.. (wrapped lines joined), trailing blank lines dropped. */
  text(inst, from = 0) {
    const b = inst.term.buffer.active;
    const lines = [];
    for (let i = Math.max(from, 0); i < b.length; i++) {
      const line = b.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n');
  }

  /** The last `count` lines of a terminal. */
  tail(inst, count = 200) {
    const all = this.text(inst).split('\n');
    return all.slice(-count).join('\n');
  }

  async isBusy(inst) {
    return inst.id != null && !inst.exited && (await api.pty.isBusy(inst.id));
  }

  /** Remove terminals whose program has ended (debug runs). */
  disposeExited() {
    for (const inst of this.instances.filter((i) => i.exited)) this.dispose(inst);
  }

  setActive(inst, focus) {
    this.active = inst;
    for (const i of this.instances) i.el.classList.toggle('hidden', i !== inst);
    this.renderSelect();
    requestAnimationFrame(() => this.fit());
    if (focus) inst.term.focus();
  }

  onExit(id, code) {
    const inst = this.byId(id);
    if (!inst) return;
    if (inst.keepOpen) {
      // Keep the program's output on screen after it ends.
      inst.exited = true;
      inst.exitCode = code;
      inst.term.write(`\r\n\x1b[90m[process exited with code ${code}; press any key to close this terminal]\x1b[0m\r\n`);
      this.renderSelect();
      return;
    }
    this.dispose(inst);
  }

  dispose(inst) {
    if (!this.instances.includes(inst)) return;
    const hadFocus = this.panelEl.contains(document.activeElement);
    inst.term.dispose();
    inst.el.remove();
    this.instances = this.instances.filter((i) => i !== inst);
    if (this.active === inst) {
      this.active = this.instances[this.instances.length - 1] || null;
      if (this.active) this.setActive(this.active, hadFocus);
    }
    this.renderSelect();
    // When the last terminal goes away, the panel closes.
    if (!this.instances.length && this.layout.panelView === 'terminal') {
      this.layout.setPanelVisible(false);
      if (hadFocus) this.onFocusLeave();
    }
  }

  kill(inst = this.active) {
    if (!inst) return;
    if (inst.exited) this.dispose(inst);
    else if (inst.id != null) api.pty.kill(inst.id);
  }

  clear() {
    this.active?.term.clear();
  }

  focus() {
    if (this.active) this.active.term.focus();
  }

  /** Show the panel and focus the terminal, creating one if needed. */
  async show() {
    this.layout.showPanel('terminal');
    if (!this.instances.length) await this.create();
    else {
      this.fit();
      this.focus();
    }
  }

  hide() {
    const hadFocus = this.panelEl.contains(document.activeElement);
    this.layout.setPanelVisible(false);
    if (hadFocus) this.onFocusLeave();
  }

  toggleMaximized() {
    this.layout.toggleMaximizedPanel();
  }

  updateMaximizeButton() {
    const button = this.panelEl.querySelector('[data-action="maximize"]');
    const max = this.layout.panelMaximized;
    button.classList.toggle('codicon-chevron-up', !max);
    button.classList.toggle('codicon-chevron-down', max);
    button.title = max ? 'Restore Panel Size' : 'Maximize Panel Size';
  }

  renderSelect() {
    this.selectEl.replaceChildren(
      ...this.instances.map((inst, index) => {
        const option = document.createElement('option');
        option.value = inst.key;
        option.textContent = `${index + 1}: ${inst.title}${inst.exited ? ' (exited)' : ''}`;
        option.selected = inst === this.active;
        return option;
      })
    );
    this.selectEl.classList.toggle('hidden', this.instances.length < 2);
  }
}
