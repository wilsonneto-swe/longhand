// Connect an Agent: how Claude Code and Claude Desktop reach Longhand, each with a button that does it.
// 1. Claude Code in Longhand's terminal: nothing to set up (its /ide connection finds Longhand).
// 2. Claude Code in every project: `claude mcp add` with Longhand's MCP server, typed into a terminal.
// 3. Claude Desktop: an entry in its settings, added after asking (src/main/services/agent-setup.js).
// Opened from Agent → Connect Claude Code or Claude Desktop…, ⌘K, and the agent item of the status bar.
const api = window.longhand;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const tildify = (path, home) => (home && path.startsWith(home) ? `~${path.slice(home.length)}` : path);

export class AgentSetupView {
  /** terminal: the terminal panel; message(text, detail): tell the user; home: the home folder. */
  constructor({ editor, terminal, message, home }) {
    this.editor = editor;
    this.terminal = terminal;
    this.message = message;
    this.home = home;
    this.dom = el('div', 'agent-setup');
    api.automation.onStatus(() => this.dom.isConnected && this.refresh());
  }

  open() {
    this.editor.openView({ key: 'agent-setup', name: 'Connect an Agent', icon: 'plug', dom: this.dom, meta: { agentSetup: true } });
    return this.refresh();
  }

  async refresh() {
    const [info, status] = await Promise.all([api.agentSetup.info(), api.automation.status()]);
    this.info = info;
    this.render(info, status);
  }

  card(number, title, badge, body, actions) {
    const card = el('section', 'agent-setup-card');
    const head = el('div', 'agent-setup-card-head');
    head.append(el('span', 'agent-setup-step', String(number)), el('h2', null, title));
    if (badge) head.append(el('span', `agent-setup-badge ${badge.kind || ''}`, badge.text));
    card.append(head, ...body);
    if (actions?.length) {
      const row = el('div', 'agent-setup-actions');
      row.append(...actions);
      card.append(row);
    }
    return card;
  }

  button(text, onClick, { primary = false, icon } = {}) {
    const b = el('button', primary ? 'button' : 'button secondary');
    if (icon) b.append(el('span', `codicon codicon-${icon}`));
    b.append(document.createTextNode(text));
    b.addEventListener('click', onClick);
    return b;
  }

  code(text, label) {
    const box = el('div', 'agent-setup-code');
    const pre = el('pre', null, text);
    const copy = el('button', 'action codicon codicon-copy');
    copy.title = `Copy ${label}`;
    copy.setAttribute('aria-label', `Copy ${label}`);
    copy.addEventListener('click', () => {
      api.app.copyText(text);
      copy.classList.replace('codicon-copy', 'codicon-check');
      setTimeout(() => copy.classList.replace('codicon-check', 'codicon-copy'), 1200);
    });
    box.append(pre, copy);
    return box;
  }

  render(info, status) {
    const intro = el('header', 'agent-setup-intro');
    intro.append(
      el('h1', null, 'Connect an agent'),
      el('p', null, 'Longhand has no AI inside. Coding agents connect to it and use the same parts you do: the editor, the terminal, the debugger, HTTP requests and databases. You see what they do, and edits can be undone.')
    );
    if (!status.enabled) {
      const off = el('p', 'agent-setup-warning', 'Agent connections are off. Turn them on with Agent → Allow Agent Connections.');
      intro.append(off);
    }
    if (status.clients?.length) intro.append(el('p', 'agent-setup-connected', `Connected now: ${status.clients.join(', ')}`));

    const claudeFound = info.claude ? { text: `claude: ${tildify(info.claude, this.home)}`, kind: 'ok' } : { text: 'Claude Code not found', kind: 'warn' };
    const install = el('p', 'agent-setup-note');
    if (!info.claude) {
      install.append(document.createTextNode('Install Claude Code first: '));
      const link = el('a', null, 'Claude Code docs');
      link.href = '#';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        api.app.openExternal('https://docs.anthropic.com/en/docs/claude-code/overview');
      });
      install.append(link, document.createTextNode('.'));
    }

    const terminalCard = this.card(
      1,
      "Claude Code in Longhand's terminal",
      claudeFound,
      [
        el('p', null, "Run claude in a terminal here: it connects to Longhand by itself (its /ide connection) and sees the file in front of you and the lines you select. In a terminal elsewhere, run claude in a folder Longhand has open and type /ide."),
        ...(info.claude ? [] : [install]),
      ],
      [this.button('Run Claude Code in a terminal', () => this.terminal.runInNew('claude', { name: 'Claude Code' }), { primary: true, icon: 'terminal' })]
    );

    const mcpCard = this.card(
      2,
      'Claude Code in every project (MCP)',
      null,
      [
        el('p', null, "Adds Longhand's tools to Claude Code wherever you run it, once for all your projects. Longhand starts when an agent needs it."),
        this.code(info.claudeCodeCommand, 'the command'),
      ],
      [this.button('Add to Claude Code', () => this.terminal.runInNew(info.claudeCodeCommand, { name: 'Claude Code setup' }), { primary: !!info.claude, icon: 'add' })]
    );

    const desktop = info.desktop;
    const desktopBadge = desktop.invalid
      ? { text: 'Settings file not readable', kind: 'warn' }
      : desktop.current
        ? { text: 'Added', kind: 'ok' }
        : desktop.added
          ? { text: 'Added for another copy of Longhand', kind: 'warn' }
          : desktop.installed
            ? { text: 'Not added', kind: '' }
            : { text: 'Claude Desktop not found', kind: 'warn' };
    const desktopCard = this.card(
      3,
      'Claude Desktop',
      desktopBadge,
      [
        el('p', null, "Adds Longhand to Claude Desktop's local MCP servers, in its settings file. Quit and reopen Claude Desktop afterwards."),
        el('p', 'agent-setup-path', tildify(desktop.path, this.home)),
        this.code(info.desktopJson, 'the settings'),
      ],
      [
        this.button(desktop.current ? 'Add again' : 'Add to Claude Desktop', () => this.addToDesktop(), { primary: !desktop.current, icon: 'add' }),
      ]
    );

    const what = el('section', 'agent-setup-what');
    what.append(
      el('h3', null, 'What an agent can do here'),
      el('p', null, 'Read and edit files through the editor, run commands in the terminal and read them, run and debug, send HTTP requests, query databases (never seeing their passwords), comment on lines, and open diffs for you to accept or reject.')
    );

    this.dom.replaceChildren(intro, terminalCard, mcpCard, desktopCard, what);
  }

  async addToDesktop() {
    try {
      const result = await api.agentSetup.addToClaudeDesktop();
      this.info = result;
      this.render(result, await api.automation.status());
      if (result.added) await this.message('Longhand was added to Claude Desktop', 'Quit and reopen Claude Desktop to use it.');
    } catch (err) {
      await this.message('Could not add Longhand to Claude Desktop', String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }
}
