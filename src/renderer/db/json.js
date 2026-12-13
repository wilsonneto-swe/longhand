// JSON as a tree you can fold and unfold (like a browser's devtools), and the dialogs the
// magnifiers of the results grid open: one row's details, and one JSON value.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** A value that holds JSON: an object, or text that parses as an object or array. */
export function asJson(value) {
  if (value !== null && typeof value === 'object') return value;
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function primitive(value) {
  if (value === null) return el('span', 'json-null', 'null');
  if (typeof value === 'string') return el('span', 'json-string', JSON.stringify(value));
  if (typeof value === 'number') return el('span', 'json-number', String(value));
  if (typeof value === 'boolean') return el('span', 'json-boolean', String(value));
  return el('span', null, String(value));
}

/**
 * A foldable tree of `value`. Nodes deeper than `openDepth` start folded.
 * The root gets expandAll()/collapseAll() helpers.
 */
export function jsonTree(value, { openDepth = 2 } = {}) {
  const root = el('div', 'json-tree');
  const node = (key, v, depth) => {
    const row = el('div', 'json-node');
    const isContainer = v !== null && typeof v === 'object';
    const head = el('div', 'json-head');
    if (key !== null) {
      head.append(el('span', 'json-key', typeof key === 'number' ? String(key) : JSON.stringify(key)), el('span', 'json-colon', ': '));
    }
    if (!isContainer) {
      head.prepend(el('span', 'json-toggle empty'));
      head.append(primitive(v));
      row.append(head);
      return row;
    }
    const entries = Array.isArray(v) ? v.map((item, i) => [i, item]) : Object.entries(v);
    const toggle = el('span', 'json-toggle codicon');
    head.prepend(toggle);
    const open = Array.isArray(v) ? '[' : '{';
    const close = Array.isArray(v) ? ']' : '}';
    const summary = el('span', 'json-summary', `${open}${entries.length ? ` … ${entries.length} ${Array.isArray(v) ? (entries.length === 1 ? 'item' : 'items') : entries.length === 1 ? 'key' : 'keys'} ` : ''}${close}`);
    head.append(el('span', 'json-bracket', open), summary);
    const children = el('div', 'json-children');
    let built = false;
    const build = () => {
      if (built) return;
      built = true;
      for (const [k, child] of entries) children.append(node(Array.isArray(v) ? k : k, child, depth + 1));
      children.append(el('div', 'json-bracket json-close', close));
    };
    const setOpen = (isOpen) => {
      row.classList.toggle('open', isOpen);
      toggle.classList.toggle('codicon-chevron-down', isOpen);
      toggle.classList.toggle('codicon-chevron-right', !isOpen);
      if (isOpen) build();
    };
    row.setOpen = setOpen;
    head.addEventListener('click', () => setOpen(!row.classList.contains('open')));
    row.append(head, children);
    setOpen(depth < openDepth && entries.length > 0);
    return row;
  };
  root.append(node(null, value, 0));
  const all = () => root.querySelectorAll('.json-node');
  root.expandAll = () => {
    // Opening builds children, which may hold more nodes: repeat until nothing is folded.
    for (let pass = 0; pass < 50; pass++) {
      const closed = [...all()].filter((n) => n.setOpen && !n.classList.contains('open'));
      if (!closed.length) break;
      closed.forEach((n) => n.setOpen(true));
    }
  };
  root.collapseAll = () => all().forEach((n, i) => n.setOpen && n.setOpen(i === 0));
  return root;
}

let openModal = null;

/** A dialog over the workbench; Escape or a click outside closes it. */
export function modal({ title, subtitle, body, actions = [] }) {
  openModal?.close();
  const overlay = el('div', 'db-modal-overlay');
  const box = el('div', 'db-modal');
  box.setAttribute('role', 'dialog');
  const head = el('div', 'db-modal-head');
  const titles = el('div', 'db-modal-titles');
  titles.append(el('div', 'db-modal-title', title));
  if (subtitle) titles.append(el('div', 'db-modal-subtitle', subtitle));
  const close = el('button', 'action codicon codicon-close');
  close.title = 'Close (Esc)';
  head.append(titles, close);
  const bar = el('div', 'db-modal-actions');
  for (const a of actions) {
    const b = el('button', 'http-button');
    if (a.icon) b.append(el('span', `codicon codicon-${a.icon}`));
    b.append(document.createTextNode(a.label));
    b.title = a.title || a.label;
    b.addEventListener('click', a.run);
    bar.append(b);
  }
  const content = el('div', 'db-modal-body');
  content.append(body);
  box.append(head, ...(actions.length ? [bar] : []), content);
  overlay.append(box);
  document.body.append(overlay);
  const previous = document.activeElement;
  const handle = {
    element: box,
    close() {
      overlay.remove();
      window.removeEventListener('keydown', onKey, true);
      if (openModal === handle) openModal = null;
      previous?.focus?.();
    },
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handle.close();
    }
  };
  window.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => e.target === overlay && handle.close());
  close.addEventListener('click', () => handle.close());
  box.tabIndex = -1;
  box.focus();
  openModal = handle;
  return handle;
}

export const closeModal = () => openModal?.close();
export const currentModal = () => openModal;

/** Text of a cell for display and copying. */
export function cellText(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** The JSON viewer of one value (the magnifier on a JSON cell). */
export function showJson({ title, subtitle, value, copy, openInEditor }) {
  const json = asJson(value);
  const tree = jsonTree(json, { openDepth: 2 });
  return modal({
    title,
    subtitle,
    body: tree,
    actions: [
      { label: 'Expand All', icon: 'expand-all', run: () => tree.expandAll() },
      { label: 'Collapse All', icon: 'collapse-all', run: () => tree.collapseAll() },
      { label: 'Copy', icon: 'copy', run: () => copy(JSON.stringify(json, null, 2)) },
      ...(openInEditor ? [{ label: 'Open in Editor', icon: 'go-to-file', run: () => openInEditor(JSON.stringify(json, null, 2)) }] : []),
    ],
  });
}

/** One row's details (the magnifier at the start of a row). */
export function showRow({ title, subtitle, columns, row, copy, focusColumn }) {
  const list = el('div', 'db-row-detail');
  const objectRow = {};
  columns.forEach((column, i) => {
    const value = row[i];
    objectRow[column.name] = value;
    const item = el('div', 'db-row-field');
    item.dataset.column = column.name;
    const label = el('div', 'db-row-label');
    label.append(el('span', 'db-row-name', column.name), el('span', 'db-row-type', column.type || ''));
    const json = asJson(value);
    let valueEl;
    if (json !== undefined) valueEl = jsonTree(json, { openDepth: 1 });
    else if (value === null || value === undefined) valueEl = el('div', 'db-null', 'NULL');
    else valueEl = el('pre', 'db-row-value', String(value));
    item.append(label, valueEl);
    list.append(item);
  });
  const handle = modal({
    title,
    subtitle,
    body: list,
    actions: [{ label: 'Copy as JSON', icon: 'copy', run: () => copy(JSON.stringify(objectRow, null, 2)) }],
  });
  if (focusColumn) {
    const target = list.querySelector(`.db-row-field[data-column="${CSS.escape(focusColumn)}"]`);
    target?.classList.add('focused');
    target?.scrollIntoView({ block: 'center' });
  }
  return handle;
}

/**
 * Open a row's details, or one of its values (a foldable tree when it holds JSON): what the
 * magnifiers open, for agents pointing at data. Returns what was shown.
 */
export function revealRow({ title, subtitle, columns, row, column, copy, openInEditor }) {
  let index = -1;
  if (column) {
    index = columns.findIndex((c) => c.name === column);
    if (index < 0) index = columns.findIndex((c) => c.name.toLowerCase() === String(column).toLowerCase());
    if (index < 0) throw new Error(`No column "${column}". Columns: ${columns.map((c) => c.name).join(', ')}.`);
  }
  const json = index >= 0 ? asJson(row[index]) : undefined;
  if (json !== undefined) showJson({ title: `${columns[index].name} · ${title.toLowerCase()}`, subtitle, value: json, copy, openInEditor });
  else showRow({ title, subtitle, columns, row, copy, focusColumn: index >= 0 ? columns[index].name : null });
  return { ...(index >= 0 ? { column: columns[index].name } : {}), shownAs: json !== undefined ? 'json' : 'row' };
}
