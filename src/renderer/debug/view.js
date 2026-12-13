// The Run and Debug view (side bar) and the floating debug toolbar:
// a configuration picker with Start, then Variables, Call Stack (one group per session when
// several run at once) and Breakpoints. The toolbar acts on the focused session.
import { basename } from '../platform/path.js';
import { keybindingLabel } from '../platform/commands.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconButton(icon, title, onClick) {
  const button = el('button', `action codicon codicon-${icon}`);
  button.title = title;
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return button;
}

export class DebugView {
  /**
   * service: DebugService. actions: { start(name), configure(), attach(), openLocation(path, line),
   * command(id) }. getConfigurations(): Promise<[{ name, automatic? }]>.
   */
  constructor({ service, actions, getConfigurations }) {
    this.service = service;
    this.actions = actions;
    this.getConfigurations = getConfigurations;
    this.root = document.getElementById('debug-view');
    this.collapsed = new Set();
    this.expanded = new Set(); // variable paths that are open
    this.selectedName = localStorage.getItem('longhand.debug.configuration') || null;

    this.header = el('div', 'debug-header');
    this.startButton = iconButton('debug-start', 'Start Debugging (also next to running sessions)', () => this.actions.start(this.selected));
    this.select = el('select', 'debug-select');
    this.select.title = 'Debug configuration';
    this.select.addEventListener('change', () => {
      this.selectedName = this.select.value;
      localStorage.setItem('longhand.debug.configuration', this.selectedName);
    });
    this.header.append(this.startButton, this.select, iconButton('gear', 'Open longhand.json', () => this.actions.configure()), iconButton('plug', 'Attach to Process...', () => this.actions.attach()));

    this.welcome = el('div', 'debug-welcome');
    this.sections = el('div', 'debug-sections');
    this.variablesEl = this.section('variables', 'Variables');
    this.stackEl = this.section('stack', 'Call Stack');
    this.breakpointsEl = this.section('breakpoints', 'Breakpoints', [
      iconButton('close-all', 'Remove All Breakpoints', () => this.service.clearBreakpoints()),
    ]);
    this.root.append(this.header, this.welcome, this.sections);
    this.renderWelcome();

    service.on('state', () => this.render());
    service.on('stopped', () => this.render());
    service.on('sessions', () => this.render());
    service.on('frame', () => this.renderVariables());
    service.on('breakpoints', () => this.renderBreakpoints());
    this.render();

    // The floating toolbar over the editor.
    this.toolbar = document.getElementById('debug-toolbar');
    this.renderToolbar();
    service.on('state', () => this.renderToolbar());
    service.on('sessions', () => this.renderToolbar());
  }

  get selected() {
    return this.selectedName;
  }

  section(id, title, actions = []) {
    const wrap = el('div', 'debug-section');
    const head = el('div', 'section-header');
    const twistie = el('span', 'codicon codicon-chevron-down twistie');
    head.append(twistie, el('span', 'section-title', title));
    const act = el('div', 'section-actions');
    act.append(...actions);
    head.append(act);
    const body = el('div', 'debug-section-body');
    head.addEventListener('click', () => {
      if (this.collapsed.has(id)) this.collapsed.delete(id);
      else this.collapsed.add(id);
      wrap.classList.toggle('collapsed', this.collapsed.has(id));
      twistie.className = `codicon codicon-chevron-${this.collapsed.has(id) ? 'right' : 'down'} twistie`;
    });
    wrap.append(head, body);
    this.sections.append(wrap);
    return body;
  }

  /** Refill the configuration picker (longhand.json may have changed). */
  async refreshConfigurations() {
    let list = [];
    try {
      list = await this.getConfigurations();
    } catch (err) {
      list = [];
      this.select.title = err.message;
    }
    this.configurations = list;
    const names = list.map((c) => c.name);
    if (!names.includes(this.selectedName)) this.selectedName = names[0] || null;
    this.select.replaceChildren(
      ...list.map((c) => {
        const option = el('option', null, c.name);
        option.value = c.name;
        option.selected = c.name === this.selectedName;
        return option;
      })
    );
    this.select.disabled = !list.length;
    if (!list.length) this.select.append(el('option', null, 'No Configurations'));
  }

  renderWelcome() {
    this.welcome.replaceChildren();
    const start = el('button', 'button', 'Run and Debug');
    start.addEventListener('click', () => this.actions.start(this.selected));
    const attach = el('button', 'button secondary', 'Attach to Process...');
    attach.addEventListener('click', () => this.actions.attach());
    const text = el('p', null, `Debug the current file (${keybindingLabel('workbench.action.debug.start') || 'F5'}), or a configuration from longhand.json. To attach to a program you started in the terminal, pick its process.`);
    const configure = el('button', 'link', 'Create or open longhand.json');
    configure.addEventListener('click', () => this.actions.configure());
    this.welcome.append(start, attach, text, configure);
  }

  render() {
    const active = this.service.active;
    this.root.classList.toggle('debugging', active);
    this.welcome.classList.toggle('hidden', active);
    this.renderStack();
    this.renderVariables();
    this.renderBreakpoints();
  }

  renderStack() {
    this.stackEl.replaceChildren();
    const sessions = this.service.sessions;
    const several = sessions.length > 1;
    for (const session of sessions) {
      if (several) {
        // One group per session; click it to focus it (toolbar, Variables, Debug Console).
        const head = el('div', 'debug-session');
        head.classList.toggle('focused', session === this.service.focused);
        head.append(el('span', `codicon codicon-${session.state === 'stopped' ? 'debug-pause' : 'debug-alt'}`), el('span', 'debug-session-name', session.name));
        head.append(el('span', session.state === 'stopped' ? 'debug-paused' : 'debug-session-state', session.state === 'stopped' ? `Paused on ${session.stopped.reason}` : session.state === 'starting' ? 'Starting' : 'Running'));
        head.addEventListener('click', () => this.service.focus(session));
        this.stackEl.append(head);
      }
      const s = session.stopped;
      if (!s) {
        if (!several) this.stackEl.append(el('div', 'debug-empty', session.state === 'starting' ? 'Starting...' : 'Running'));
        continue;
      }
      const thread = s.threads?.find((t) => t.id === s.threadId);
      const head = el('div', 'debug-thread');
      head.append(el('span', null, thread?.name || `Thread ${s.threadId}`));
      if (!several) head.append(el('span', 'debug-paused', `Paused on ${s.reason}`));
      this.stackEl.append(head);
      s.frames.forEach((frame, index) => {
        const row = el('div', 'debug-frame');
        row.classList.toggle('selected', session === this.service.focused && index === s.frameIndex);
        row.classList.toggle('subtle', !frame.path);
        row.append(el('span', 'debug-frame-name', frame.name));
        if (frame.path || frame.source) row.append(el('span', 'debug-frame-location', `${frame.path ? basename(frame.path) : frame.source}:${frame.line}`));
        row.title = frame.path ? `${frame.path}:${frame.line}` : frame.name;
        row.addEventListener('click', () => {
          if (session !== this.service.focused) this.service.focus(session);
          this.service.selectFrame(index);
          if (frame.path) this.actions.openLocation(frame.path, frame.line);
          this.renderStack();
        });
        this.stackEl.append(row);
      });
    }
  }

  async renderVariables() {
    const s = this.service.stopped;
    const token = (this.variablesToken = {});
    if (!s) {
      this.variablesEl.replaceChildren();
      return;
    }
    const frame = s.frames[s.frameIndex];
    let scopes = [];
    try {
      scopes = await this.service.scopes(frame);
    } catch {
      /* frame gone */
    }
    if (token !== this.variablesToken) return;
    const rows = [];
    for (const scope of scopes) {
      const key = `${scope.name}`;
      const open = this.expanded.has(key) || (!scope.expensive && !this.expanded.has(`!${key}`));
      rows.push(await this.variableRow({ name: scope.name, value: '', variablesReference: scope.variablesReference }, key, 0, open, true));
      if (token !== this.variablesToken) return;
    }
    this.variablesEl.replaceChildren(...rows);
  }

  async variableRow(variable, key, depth, open, isScope = false) {
    const wrap = el('div', 'debug-variable-wrap');
    const row = el('div', isScope ? 'debug-variable scope' : 'debug-variable');
    row.style.paddingLeft = `${8 + depth * 12}px`;
    const expandable = variable.variablesReference > 0;
    row.append(el('span', `codicon ${expandable ? `codicon-chevron-${open ? 'down' : 'right'}` : 'codicon-blank'} twistie`));
    row.append(el('span', 'debug-variable-name', variable.name));
    if (!isScope) {
      row.append(el('span', 'debug-variable-separator', ': '));
      row.append(el('span', 'debug-variable-value', variable.value));
      row.title = variable.type ? `${variable.type}: ${variable.value}` : variable.value;
    }
    wrap.append(row);
    if (expandable) {
      row.addEventListener('click', async () => {
        const nowOpen = !open;
        if (nowOpen) {
          this.expanded.add(key);
          this.expanded.delete(`!${key}`);
        } else {
          this.expanded.delete(key);
          if (isScope) this.expanded.add(`!${key}`);
        }
        wrap.replaceWith(await this.variableRow(variable, key, depth, nowOpen, isScope));
      });
      if (open) {
        let children = [];
        try {
          children = await this.service.variables(variable.variablesReference);
        } catch {
          /* gone */
        }
        for (const child of children.slice(0, 300)) {
          const childKey = `${key}/${child.name}`;
          wrap.append(await this.variableRow(child, childKey, depth + 1, this.expanded.has(childKey)));
        }
      }
    }
    return wrap;
  }

  renderBreakpoints() {
    const rows = [];
    for (const [path, list] of this.service.breakpoints) {
      for (const bp of list) {
        const row = el('div', 'debug-breakpoint');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = bp.enabled;
        check.title = bp.enabled ? 'Disable Breakpoint' : 'Enable Breakpoint';
        check.addEventListener('click', (e) => e.stopPropagation());
        check.addEventListener('change', () => {
          this.service.setBreakpoints(
            path,
            list.map((b) => (b === bp ? { ...b, enabled: check.checked } : b))
          );
        });
        const dot = el('span', 'lh-breakpoint');
        if (bp.condition) dot.classList.add('conditional');
        if (bp.verified === false || !bp.enabled) dot.classList.add('unverified');
        row.append(check, dot, el('span', 'debug-breakpoint-file', basename(path)), el('span', 'debug-breakpoint-line', String(bp.line)));
        if (bp.condition) row.append(el('span', 'debug-breakpoint-condition', bp.condition));
        row.append(iconButton('close', 'Remove Breakpoint', () => this.service.removeBreakpoint(path, bp.line)));
        row.title = `${path}:${bp.line}${bp.message ? ` — ${bp.message}` : ''}`;
        row.addEventListener('click', () => this.actions.openLocation(path, bp.line));
        rows.push(row);
      }
    }
    this.breakpointsEl.replaceChildren(...rows);
    if (!rows.length) this.breakpointsEl.append(el('div', 'debug-empty', 'Click left of a line number (or press F9) to add a breakpoint.'));
  }

  renderToolbar() {
    const active = this.service.active;
    this.toolbar.classList.toggle('hidden', !active);
    if (!active) return;
    const stopped = this.service.state === 'stopped';
    // With several sessions, pick the one the buttons act on.
    let picker = null;
    if (this.service.sessions.length > 1) {
      picker = el('select', 'debug-session-picker');
      picker.title = 'Debug session';
      for (const session of this.service.sessions) {
        const option = el('option', null, `${session.name}${session.state === 'stopped' ? ' (paused)' : ''}`);
        option.value = String(session.id);
        option.selected = session === this.service.focused;
        picker.append(option);
      }
      picker.addEventListener('change', () => this.service.focus(this.service.sessions.find((s) => String(s.id) === picker.value)));
    }
    const button = (icon, title, command, enabled = true) => {
      const b = iconButton(icon, `${title}${keybindingLabel(command) ? ` (${keybindingLabel(command)})` : ''}`, () => this.actions.command(command));
      b.disabled = !enabled;
      b.dataset.command = command;
      return b;
    };
    this.toolbar.replaceChildren(
      el('span', 'debug-toolbar-grip codicon codicon-gripper'),
      ...(picker ? [picker] : []),
      stopped ? button('debug-continue', 'Continue', 'workbench.action.debug.continue') : button('debug-pause', 'Pause', 'workbench.action.debug.pause', this.service.state === 'running'),
      button('debug-step-over', 'Step Over', 'workbench.action.debug.stepOver', stopped),
      button('debug-step-into', 'Step Into', 'workbench.action.debug.stepInto', stopped),
      button('debug-step-out', 'Step Out', 'workbench.action.debug.stepOut', stopped),
      button('debug-restart', 'Restart', 'workbench.action.debug.restart'),
      button(this.service.config?.request === 'attach' ? 'debug-disconnect' : 'debug-stop', this.service.config?.request === 'attach' ? 'Disconnect' : 'Stop', 'workbench.action.debug.stop')
    );
  }
}
