// Source control state of the open folder: its repository, branch, worktree and changes,
// refreshed when files or the repository change (src/main/services/git.js runs git).
import { join, relative } from '../platform/path.js';

const api = window.longhand;
export const toGitPath = (p) => p.replace(/\\/g, '/');

export class GitService {
  constructor() {
    this.dir = null;
    this.state = null; // see status() in src/main/services/git.js
    this.listeners = new Set();
    this.timer = null;
    this.running = null;
    this.pending = false;
    api.git.onChanged(() => this.scheduleRefresh(150));
  }

  onDidChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit() {
    this.listeners.forEach((l) => l(this.state));
  }

  /** The open folder changed. */
  async setFolder(dir) {
    this.dir = dir || null;
    this.state = null;
    this.emit();
    if (this.dir) api.git.watch(this.dir).catch(() => {});
    await this.refresh();
  }

  scheduleRefresh(delay = 400) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), delay);
  }

  /** Read the state again (one run at a time; a request during a run runs once more after it). */
  async refresh() {
    if (!this.dir) return null;
    if (this.running) {
      this.pending = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        this.state = await api.git.status(this.dir);
      } catch {
        this.state = null;
      }
      this.emit();
      return this.state;
    })();
    try {
      return await this.running;
    } finally {
      this.running = null;
      if (this.pending) {
        this.pending = false;
        this.scheduleRefresh(50);
      }
    }
  }

  get root() {
    return this.state?.root || null;
  }

  get changeCount() {
    const s = this.state;
    return s ? s.staged.length + new Set([...s.unstaged, ...s.untracked].map((f) => f.path)).size + s.conflicts.length : 0;
  }

  abs(rel) {
    return join(this.root, rel);
  }

  rel(path) {
    return toGitPath(relative(this.root, path));
  }

  /**
   * For the explorer: { files: Map(abs path → letter), folders: Set(abs folders holding changes),
   * ignored: Set(abs paths git ignores; what is inside an ignored folder is ignored too) }.
   */
  explorerStatus() {
    const files = new Map();
    const folders = new Set();
    const s = this.state;
    const ignored = new Set((s?.ignored || []).map((rel) => this.abs(rel.replace(/\/$/, ''))));
    if (!s) return { files, folders, ignored };
    const mark = (rel, letter) => {
      const abs = this.abs(rel);
      if (!files.has(abs) || letter === '!') files.set(abs, letter);
      let dir = rel.split('/').slice(0, -1);
      while (dir.length) {
        folders.add(this.abs(dir.join('/')));
        dir = dir.slice(0, -1);
      }
    };
    for (const f of s.staged) mark(f.path, f.status === 'R' ? 'R' : f.status);
    for (const f of s.unstaged) mark(f.path, f.status);
    for (const f of s.untracked) mark(f.path, 'U');
    for (const f of s.conflicts) mark(f.path, '!');
    return { files, folders, ignored };
  }

  async after(promise) {
    try {
      return await promise;
    } finally {
      await this.refresh();
    }
  }

  stage(paths) {
    return this.after(api.git.stage({ root: this.root, paths }));
  }

  unstage(paths) {
    return this.after(api.git.unstage({ root: this.root, paths }));
  }

  discard({ paths = [], untracked = [] }) {
    return this.after(api.git.discard({ root: this.root, paths, untracked }));
  }

  commit(message, options = {}) {
    return this.after(api.git.commit({ root: this.root, message, ...options }));
  }

  branches() {
    return api.git.branches(this.root);
  }

  switchBranch(branch, options = {}) {
    return this.after(api.git.switch({ root: this.root, branch, ...options }));
  }

  worktrees() {
    return api.git.worktrees(this.root);
  }

  addWorktree(options) {
    return this.after(api.git.addWorktree({ root: this.root, ...options }));
  }

  removeWorktree(path, force = false) {
    return this.after(api.git.removeWorktree({ root: this.root, path, force }));
  }

  /** The text of a file at HEAD (or in the index), '' when it is not there, null when binary. */
  async contentAt(path, { index = false, ref = 'HEAD' } = {}) {
    if (!this.root) return null;
    const res = await api.git.show({ root: this.root, ref, path: this.rel(path), index });
    if (res.binary || res.tooLarge) return null;
    return res.missing ? '' : res.content;
  }
}
