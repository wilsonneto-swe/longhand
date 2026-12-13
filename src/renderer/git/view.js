// The Source Control view (side bar): a commit box, the changes in sections (merge
// conflicts, staged, not staged), each file with its status letter and actions (open, diff,
// stage or unstage, discard), and the repository's worktrees.
import { basename, dirname } from '../platform/path.js';
import { iconForFile } from '../editor/languages.js';
import { isMac } from '../platform/commands.js';

const LETTER_TITLES = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', T: 'Type changed', U: 'Untracked', '!': 'Conflict' };
const WORKTREE_ICON = '<svg class="i thick" width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7.5" width="10" height="13" rx="2.5" /><path d="M9.5 3.5h8a3 3 0 0 1 3 3v9" /></svg>';
const BRANCH_ICON = '<svg class="i thick" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.5" cy="5.5" r="2" /><circle cx="6.5" cy="18.5" r="2" /><circle cx="17.5" cy="7.5" r="2" /><path d="M6.5 7.5v9" /><path d="M17.5 9.5c0 4.5-5.5 4-10 7.5" /></svg>';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function action(icon, title, run, name) {
  const b = el('button', `action codicon codicon-${icon}`);
  b.title = title;
  if (name) b.dataset.action = name;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    run();
  });
  return b;
}

export class ScmView {
  /**
   * actions: { openFile(path), openChange(file, group), confirm(message, detail, button) → bool,
   * error(err), switchBranch(), addWorktree(), openWorktree(path), removeWorktree(worktree) }
   */
  constructor({ git, actions }) {
    this.git = git;
    this.actions = actions;
    this.root = document.getElementById('scm-view');
    this.collapsed = new Set();
    this.worktreeList = [];
    this.message = '';
    git.onDidChange(() => this.render());
    this.render();
  }

  async loadWorktrees() {
    this.worktreeList = this.git.root ? await this.git.worktrees().catch(() => []) : [];
    this.render();
  }

  render() {
    const s = this.git.state;
    const focusedMessage = document.activeElement?.classList.contains('scm-message');
    if (!s) {
      const empty = el('div', 'scm-empty');
      empty.append(el('p', null, this.git.dir ? 'This folder is not in a git repository.' : 'Open a folder to see its changes.'));
      this.root.replaceChildren(empty);
      return;
    }
    const nodes = [];

    // where we are: branch, upstream, worktree
    const where = el('button', 'scm-branch');
    where.title = 'Switch branch or worktree';
    where.innerHTML = BRANCH_ICON;
    where.append(el('span', 'scm-branch-name', s.branch || (s.sha ? `${s.sha.slice(0, 7)} (detached)` : 'no commits yet')));
    if (s.ahead || s.behind) where.append(el('span', 'scm-sync', `${s.ahead ? `↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''}`.trim()));
    if (s.worktree.linked) {
      const chip = el('span', 'worktree-chip');
      chip.innerHTML = WORKTREE_ICON;
      chip.append(el('span', null, 'Worktree'));
      where.append(chip);
    }
    where.addEventListener('click', () => this.actions.switchBranch());
    nodes.push(where);

    // the commit box
    const box = el('div', 'scm-commit');
    const message = el('textarea', 'scm-message');
    message.rows = 1;
    message.placeholder = `Message (${isMac ? '⌘↵' : 'Ctrl+Enter'} to commit)`;
    message.value = this.message;
    message.spellcheck = false;
    const autosize = () => {
      message.style.height = 'auto';
      message.style.height = `${Math.min(message.scrollHeight, 160)}px`;
    };
    message.addEventListener('input', () => {
      this.message = message.value;
      autosize();
    });
    message.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.commit();
      }
    });
    const commit = el('button', 'button scm-commit-button');
    commit.innerHTML = '<span class="codicon codicon-check"></span>';
    commit.append(document.createTextNode(s.staged.length ? `Commit ${s.staged.length} staged` : 'Commit'));
    commit.disabled = !this.git.changeCount;
    commit.addEventListener('click', () => this.commit());
    box.append(message, commit);
    nodes.push(box);
    requestAnimationFrame(autosize);

    if (!this.git.changeCount) nodes.push(el('div', 'scm-clean', 'No changes. The working tree is clean.'));
    if (s.conflicts.length) nodes.push(...this.section('conflicts', 'Merge Changes', s.conflicts, []));
    if (s.staged.length) nodes.push(...this.section('staged', 'Staged Changes', s.staged, [action('remove', 'Unstage All', () => this.run(this.git.unstage(s.staged.map((f) => f.path))), 'unstageAll')]));
    const changes = [...s.unstaged, ...s.untracked];
    if (changes.length)
      nodes.push(
        ...this.section('changes', 'Changes', changes, [
          action('discard', 'Discard All Changes', () => this.discard(changes), 'discardAll'),
          action('add', 'Stage All Changes', () => this.run(this.git.stage(changes.map((f) => f.path))), 'stageAll'),
        ])
      );
    if (s.truncated) nodes.push(el('div', 'scm-clean', 'Too many changes: the first 5000 are listed.'));

    // worktrees
    const trees = this.worktreeList;
    nodes.push(...this.worktreeSection(trees));
    this.root.replaceChildren(...nodes);
    if (focusedMessage) {
      message.focus();
      message.setSelectionRange(message.value.length, message.value.length);
    }
  }

  section(id, title, files, actions) {
    const open = !this.collapsed.has(id);
    const head = el('div', 'scm-section-header');
    head.dataset.section = id;
    head.append(el('span', `codicon codicon-chevron-${open ? 'down' : 'right'} twistie`), el('span', 'scm-section-title', title), el('span', 'scm-count', String(files.length)));
    const acts = el('span', 'scm-section-actions');
    acts.append(...actions);
    head.append(acts);
    head.addEventListener('click', () => {
      if (open) this.collapsed.add(id);
      else this.collapsed.delete(id);
      this.render();
    });
    if (!open) return [head];
    return [head, ...files.map((f) => this.row(f, id))];
  }

  row(file, group) {
    const abs = this.git.abs(file.path);
    const row = el('div', 'scm-row');
    row.dataset.path = file.path;
    row.dataset.group = group;
    row.title = `${file.path}${file.oldPath ? ` (renamed from ${file.oldPath})` : ''} · ${LETTER_TITLES[file.status] || file.status}`;
    const icon = el('span', 'file-icon');
    const info = iconForFile(file.path);
    if (info) {
      icon.textContent = info.text;
      icon.style.color = info.color;
    } else icon.classList.add('codicon', 'codicon-file');
    const name = el('span', `scm-name${file.status === 'D' ? ' deleted' : ''}`, basename(file.path));
    const dir = dirname(file.path);
    row.append(icon, name, el('span', 'scm-dir', dir === '.' || dir === file.path ? '' : dir));
    const acts = el('span', 'scm-row-actions');
    if (file.status !== 'D') acts.append(action('go-to-file', 'Open File', () => this.actions.openFile(abs), 'open'));
    if (group === 'staged') acts.append(action('remove', 'Unstage Changes', () => this.run(this.git.unstage([file.path])), 'unstage'));
    else {
      if (group === 'changes') acts.append(action('discard', file.status === 'U' ? 'Move to the Trash' : 'Discard Changes', () => this.discard([file]), 'discard'));
      acts.append(action('add', group === 'conflicts' ? 'Mark as Resolved (Stage)' : 'Stage Changes', () => this.run(this.git.stage([file.path])), 'stage'));
    }
    row.append(acts, el('span', `scm-letter git-${file.status === '!' ? 'conflict' : file.status}`, file.status));
    row.addEventListener('click', () => this.actions.openChange(file, group));
    row.addEventListener('dblclick', () => file.status !== 'D' && this.actions.openFile(abs));
    return row;
  }

  worktreeSection(trees) {
    const open = !this.collapsed.has('worktrees');
    const head = el('div', 'scm-section-header worktrees');
    head.dataset.section = 'worktrees';
    head.append(el('span', `codicon codicon-chevron-${open ? 'down' : 'right'} twistie`), el('span', 'scm-section-title', 'Worktrees'), el('span', 'scm-count', String(trees.length || '')));
    const acts = el('span', 'scm-section-actions');
    acts.append(action('add', 'Add Worktree...', () => this.actions.addWorktree(), 'addWorktree'), action('refresh', 'Refresh', () => this.loadWorktrees(), 'refreshWorktrees'));
    head.append(acts);
    head.addEventListener('click', () => {
      if (open) this.collapsed.add('worktrees');
      else this.collapsed.delete('worktrees');
      this.render();
    });
    if (!open) return [head];
    const rows = trees.map((w) => {
      const row = el('div', `scm-row worktree${w.current ? ' current' : ''}`);
      row.dataset.path = w.path;
      row.title = `${w.path}${w.current ? ' (this window)' : ''}`;
      const icon = el('span', 'scm-worktree-icon');
      icon.innerHTML = w.main ? '<span class="codicon codicon-repo"></span>' : WORKTREE_ICON;
      const shortPath = this.actions.tildify ? this.actions.tildify(w.path) : w.path;
      row.append(icon, el('span', 'scm-name', w.branch || (w.detached ? `${(w.sha || '').slice(0, 7)} (detached)` : basename(w.path))), el('span', 'scm-dir mono', shortPath));
      const acts = el('span', 'scm-row-actions');
      if (!w.current) acts.append(action('folder-opened', 'Open in This Window', () => this.actions.openWorktree(w.path), 'openWorktree'));
      if (!w.main && !w.current) acts.append(action('trash', 'Remove Worktree...', () => this.actions.removeWorktree(w), 'removeWorktree'));
      row.append(acts);
      if (w.current) row.append(el('span', 'scm-here', 'here'));
      if (!w.current) row.addEventListener('dblclick', () => this.actions.openWorktree(w.path));
      return row;
    });
    if (!rows.length) rows.push(el('div', 'scm-clean', 'Loading...'));
    return [head, ...rows];
  }

  async run(promise) {
    try {
      await promise;
    } catch (err) {
      this.actions.error(err);
    }
  }

  async discard(files) {
    const tracked = files.filter((f) => f.status !== 'U').map((f) => f.path);
    const untracked = files.filter((f) => f.status === 'U').map((f) => f.path);
    const what = files.length === 1 ? basename(files[0].path) : `${files.length} files`;
    const detail = untracked.length && !tracked.length ? 'New files go to the Trash.' : `This can't be undone${untracked.length ? '; new files go to the Trash' : ''}.`;
    if (!(await this.actions.confirm(`Discard the changes in ${what}?`, detail, 'Discard Changes'))) return;
    await this.run(this.git.discard({ paths: tracked, untracked }));
  }

  async commit() {
    const s = this.git.state;
    if (!s) return;
    const message = this.message.trim();
    if (!message) {
      this.root.querySelector('.scm-message')?.focus();
      return this.actions.error(new Error('Write a commit message first.'));
    }
    let all = false;
    if (!s.staged.length) {
      if (!this.git.changeCount) return;
      if (!(await this.actions.confirm('There are no staged changes. Stage all your changes and commit them?', 'New files are included.', 'Stage All and Commit'))) return;
      all = true;
    }
    try {
      await this.git.commit(message, { all });
      this.message = '';
      this.render();
    } catch (err) {
      this.actions.error(err);
    }
  }
}
