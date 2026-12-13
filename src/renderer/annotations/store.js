// Comments and highlights on lines. Agents add them (annotate, highlight) to explain code;
// the user adds comments too (Agent > Add Comment), replies, resolves. Agents read all of
// it back with get_comments. Editors draw them through annotations/decorations.js.
import { AGENT_KINDS, DEFAULT_KIND } from './kinds.js';

let nextId = 1;

export class AnnotationStore {
  constructor() {
    this.items = new Map(); // id -> annotation
    this.listeners = new Set();
  }

  onDidChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Notify editors; `paths` limits the redraw (null: everything). */
  changed(paths = null) {
    this.listeners.forEach((l) => l(paths));
  }

  add({ type, path, line, endLine, kind, title, text, label, author = 'agent', draft = false }) {
    if (typeof path !== 'string' || !path) throw new Error('Each annotation needs a "path".');
    const first = line == null ? null : Math.max(1, Math.trunc(Number(line)) || 1);
    const item = {
      id: `a${nextId++}`,
      type,
      path,
      line: first,
      endLine: first == null ? null : Math.max(first, Math.trunc(Number(endLine ?? first)) || first),
      kind: author === 'user' ? 'user' : AGENT_KINDS.includes(kind) ? kind : DEFAULT_KIND,
      title: typeof title === 'string' ? title : '',
      text: typeof text === 'string' ? text : '',
      label: typeof label === 'string' ? label : '',
      author,
      replies: [],
      resolved: false,
      draft,
      version: 1,
      created: Date.now(),
    };
    this.items.set(item.id, item);
    return item;
  }

  annotate(list) {
    const items = list.map((a) => {
      if (typeof a?.text !== 'string' || !a.text.trim()) throw new Error('Each annotation needs a "text".');
      return this.add({ ...a, type: 'comment' });
    });
    this.changed([...new Set(items.map((i) => i.path))]);
    return items;
  }

  highlight(list) {
    const items = list.map((h) => {
      if (h?.line == null) throw new Error('Each highlight needs a "line".');
      return this.add({ ...h, type: 'highlight' });
    });
    this.changed([...new Set(items.map((i) => i.path))]);
    return items;
  }

  update(id, fn) {
    const item = this.items.get(id);
    if (!item) return null;
    fn(item);
    item.version++;
    this.changed([item.path]);
    return item;
  }

  reply(id, text, author = 'user') {
    return this.update(id, (item) => item.replies.push({ author, text, time: Date.now() }));
  }

  toggleResolved(id) {
    return this.update(id, (item) => (item.resolved = !item.resolved));
  }

  remove(id) {
    const item = this.items.get(id);
    if (!item) return;
    this.items.delete(id);
    this.changed([item.path]);
  }

  /** A comment the user is writing (an empty card with a text box). */
  draft(path, line, endLine) {
    for (const item of [...this.items.values()]) if (item.draft) this.items.delete(item.id);
    const item = this.add({ type: 'comment', path, line, endLine, author: 'user', draft: true });
    this.changed(null);
    return item;
  }

  submitDraft(id, text) {
    return this.update(id, (item) => {
      item.draft = false;
      item.text = text;
    });
  }

  cancelDraft(id) {
    this.remove(id);
  }

  /** Remove everything, or everything on one file. Returns how many were removed. */
  clear(path = null) {
    let count = 0;
    for (const item of [...this.items.values()]) {
      if (path && item.path !== path) continue;
      this.items.delete(item.id);
      count++;
    }
    this.changed(path ? [path] : null);
    return count;
  }

  /** Snapshots for the editor of one file. */
  forPath(path) {
    return [...this.items.values()].filter((item) => item.path === path).map((item) => ({ ...item, replies: item.replies.map((r) => ({ ...r })) }));
  }

  /** Everything, for agents (drafts excluded). */
  list(codeOf = () => null) {
    return [...this.items.values()]
      .filter((item) => !item.draft)
      .map((item) => ({
        id: item.id,
        type: item.type,
        author: item.author,
        path: item.path,
        ...(item.line != null ? { line: item.line, endLine: item.endLine } : {}),
        ...(item.type === 'comment' ? { kind: item.kind } : {}),
        ...(item.title ? { title: item.title } : {}),
        ...(item.text ? { text: item.text } : {}),
        ...(item.label ? { label: item.label } : {}),
        ...(item.author === 'user' && item.line != null ? { code: codeOf(item) } : {}),
        replies: item.replies.map((r) => ({ author: r.author, text: r.text })),
        resolved: item.resolved,
      }));
  }
}
