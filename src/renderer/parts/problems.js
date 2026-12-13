// The Problems panel: errors and warnings from the language servers (and the .env
// checker), grouped by file. Click one to go there.
import { basename, dirname, relative } from '../platform/path.js';
import { iconForFile } from '../editor/languages.js';

const ICONS = { error: 'error', warning: 'warning', info: 'info', hint: 'lightbulb' };

export class ProblemsView {
  constructor({ lsp, openLocation, getRoot }) {
    this.lsp = lsp;
    this.openLocation = openLocation;
    this.getRoot = getRoot;
    this.root = document.getElementById('problems-view');
    this.collapsed = new Set();
    let scheduled = false;
    lsp.onDidChange(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        this.render();
      });
    });
    this.render();
  }

  render() {
    const problems = this.lsp.problems().filter((p) => p.severity !== 'hint');
    const byFile = new Map();
    for (const p of problems) byFile.set(p.path, [...(byFile.get(p.path) || []), p]);
    const rows = [];
    for (const [path, list] of byFile) {
      const head = document.createElement('div');
      head.className = 'problem-file';
      const open = !this.collapsed.has(path);
      const twistie = document.createElement('span');
      twistie.className = `codicon codicon-chevron-${open ? 'down' : 'right'} twistie`;
      const icon = document.createElement('span');
      icon.className = 'file-icon';
      const info = iconForFile(path);
      if (info) {
        icon.textContent = info.text;
        icon.style.color = info.color;
      } else icon.classList.add('codicon', 'codicon-file');
      const name = document.createElement('span');
      name.className = 'problem-file-name';
      name.textContent = basename(path);
      const dir = document.createElement('span');
      dir.className = 'problem-file-dir';
      const root = this.getRoot();
      dir.textContent = root ? relative(root, dirname(path)) : dirname(path);
      const count = document.createElement('span');
      count.className = 'problem-count';
      count.textContent = String(list.length);
      head.append(twistie, icon, name, dir, count);
      head.addEventListener('click', () => {
        if (open) this.collapsed.add(path);
        else this.collapsed.delete(path);
        this.render();
      });
      rows.push(head);
      if (!open) continue;
      for (const p of list) {
        const row = document.createElement('div');
        row.className = `problem ${p.severity}`;
        const sev = document.createElement('span');
        sev.className = `codicon codicon-${ICONS[p.severity] || 'error'}`;
        const message = document.createElement('span');
        message.className = 'problem-message';
        message.textContent = p.message;
        const source = document.createElement('span');
        source.className = 'problem-source';
        source.textContent = `${p.source || ''}${p.code != null ? `(${p.code})` : ''} [Ln ${p.line}, Col ${p.column}]`;
        row.append(sev, message, source);
        row.title = `${p.message}\n${path}:${p.line}:${p.column}`;
        row.addEventListener('click', () => this.openLocation(p.path, p.line, p.column));
        rows.push(row);
      }
    }
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'problems-empty';
      empty.textContent = 'No problems have been detected in the open files.';
      rows.push(empty);
    }
    this.root.replaceChildren(...rows);
  }
}
