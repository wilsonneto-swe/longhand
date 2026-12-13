// The Debug Console (a panel tab): the programs' and the debuggers' output (labelled with
// the session once several have run), and an input that evaluates expressions in the
// focused session's stopped program (Enter; ↑/↓ for history).
const MAX_NODES = 3000;

export class DebugConsole {
  constructor({ service }) {
    this.service = service;
    this.root = document.getElementById('debug-console');
    this.outputEl = document.createElement('div');
    this.outputEl.className = 'debug-console-output';
    this.outputEl.tabIndex = 0;
    const inputRow = document.createElement('div');
    inputRow.className = 'debug-console-input';
    const prompt = document.createElement('span');
    prompt.className = 'codicon codicon-chevron-right';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.placeholder = 'Evaluate an expression when the program is paused';
    inputRow.append(prompt, this.input);
    this.root.append(this.outputEl, inputRow);
    this.history = [];
    this.historyIndex = 0;

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.input.value.trim()) {
        e.preventDefault();
        const expression = this.input.value;
        this.history.push(expression);
        this.historyIndex = this.history.length;
        this.input.value = '';
        this.evaluate(expression);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!this.history.length) return;
        e.preventDefault();
        this.historyIndex = Math.min(Math.max(this.historyIndex + (e.key === 'ArrowUp' ? -1 : 1), 0), this.history.length);
        this.input.value = this.history[this.historyIndex] ?? '';
      }
    });

    this.sessionsSeen = new Set();
    service.on('output', (item) => {
      if (item) return this.append(item.category, item.text, item.session);
      this.sessionsSeen.clear();
      this.lastSession = null;
      this.outputEl.replaceChildren();
      return undefined;
    });
  }

  append(category, text, session = null) {
    const atBottom = this.outputEl.scrollTop + this.outputEl.clientHeight >= this.outputEl.scrollHeight - 4;
    if (session) this.sessionsSeen.add(session);
    // With output from several sessions, say whose it is when it changes.
    const label = session && this.sessionsSeen.size > 1 && session !== this.lastSession;
    if (session) this.lastSession = session;
    const last = this.outputEl.lastElementChild;
    // Continue the previous chunk of the same kind (programs print in pieces).
    if (!label && last && last.dataset.category === category && last.dataset.session === (session || '') && !last.dataset.final) last.textContent += text;
    else {
      if (label) {
        const badge = document.createElement('span');
        badge.className = 'debug-output-session';
        badge.textContent = session;
        if (last && !/\n$/.test(last.textContent)) this.outputEl.append(document.createTextNode('\n'));
        this.outputEl.append(badge);
      }
      const node = document.createElement('span');
      node.className = `debug-output ${category}`;
      node.dataset.category = category;
      node.dataset.session = session || '';
      node.textContent = text;
      this.outputEl.append(node);
    }
    while (this.outputEl.childElementCount > MAX_NODES) this.outputEl.firstElementChild.remove();
    if (atBottom) this.outputEl.scrollTop = this.outputEl.scrollHeight;
  }

  async evaluate(expression) {
    this.appendFinal('input', `> ${expression}\n`);
    try {
      const result = await this.service.evaluate(expression);
      this.appendFinal('result', `${result.result}\n`);
    } catch (err) {
      this.appendFinal('stderr', `${err.message}\n`);
    }
  }

  appendFinal(category, text) {
    this.append(category, text);
    this.outputEl.lastElementChild.dataset.final = '1';
  }

  focus() {
    this.input.focus();
  }
}
