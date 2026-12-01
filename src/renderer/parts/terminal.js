// Terminal panel: xterm.js instances backed by node-pty processes in the main
// process. Several terminals can exist; one is shown at a time.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

const api = window.longhand;
let nextKey = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// VS Code's default dark terminal palette.
const THEME = {
  background: '#1E1E1E',
  foreground: '#CCCCCC',
  cursor: '#FFFFFF',
  cursorAccent: '#1E1E1E',
  selectionBackground: '#264F78',
  black: '#000000',
  red: '#CD3131',
  green: '#0DBC79',
  yellow: '#E5E510',
  blue: '#2472C8',
  magenta: '#BC3FBC',
  cyan: '#11A8CD',
  white: '#E5E5E5',
  brightBlack: '#666666',
  brightRed: '#F14C4C',
  brightGreen: '#23D18B',
  brightYellow: '#F5F543',
  brightBlue: '#3B8EEA',
  brightMagenta: '#D670D6',
  brightCyan: '#29B8DB',
  brightWhite: '#E5E5E5',
};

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
    api.pty.onExit((id) => this.onExit(id));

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

  async create({ cwd, name, focus = true } = {}) {
    this.layout.setPanelVisible(true); // must be visible to measure rows/cols

    const el = document.createElement('div');
    el.className = 'terminal-instance';
    this.containerEl.append(el);

    const style = getComputedStyle(document.body);
    const term = new Terminal({
      fontFamily: style.getPropertyValue('--editor-font-family').trim() || 'monospace',
      fontSize: parseInt(style.getPropertyValue('--editor-font-size'), 10) || 13,
      theme: THEME,
      cursorBlink: true,
      scrollback: 5000,
      minimumContrastRatio: 4.5,
      drawBoldTextInBrightColors: true,
      macOptionIsMeta: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);

    const inst = { key: nextKey++, id: null, term, fit, el, title: 'terminal' };
    this.instances.push(inst);
    this.setActive(inst, false);
    this.fit();

    let info;
    try {
      info = await api.pty.create({ cols: term.cols, rows: term.rows, cwd: cwd || this.getCwd() });
    } catch (err) {
      term.write(`\x1b[31mFailed to start the terminal process: ${err.message}\x1b[0m\r\n`);
      return inst;
    }
    inst.id = info.id;
    inst.title = name || info.shell;
    inst.cwd = info.cwd;
    term.onData((data) => api.pty.write(inst.id, data));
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
      this.layout.setPanelVisible(true);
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

  setActive(inst, focus) {
    this.active = inst;
    for (const i of this.instances) i.el.classList.toggle('hidden', i !== inst);
    this.renderSelect();
    requestAnimationFrame(() => this.fit());
    if (focus) inst.term.focus();
  }

  onExit(id) {
    const inst = this.byId(id);
    if (!inst) return;
    const hadFocus = this.panelEl.contains(document.activeElement);
    inst.term.dispose();
    inst.el.remove();
    this.instances = this.instances.filter((i) => i !== inst);
    if (this.active === inst) {
      this.active = this.instances[this.instances.length - 1] || null;
      if (this.active) this.setActive(this.active, hadFocus);
    }
    this.renderSelect();
    // Like VS Code: when the last terminal goes away, the panel closes.
    if (!this.instances.length) {
      this.layout.setPanelVisible(false);
      if (hadFocus) this.onFocusLeave();
    }
  }

  kill() {
    if (this.active?.id != null) api.pty.kill(this.active.id);
  }

  clear() {
    this.active?.term.clear();
  }

  focus() {
    if (this.active) this.active.term.focus();
  }

  /** Show the panel and focus the terminal, creating one if needed. */
  async show() {
    this.layout.setPanelVisible(true);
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
        option.textContent = `${index + 1}: ${inst.title}`;
        option.selected = inst === this.active;
        return option;
      })
    );
    this.selectEl.classList.toggle('hidden', this.instances.length < 2);
  }
}
