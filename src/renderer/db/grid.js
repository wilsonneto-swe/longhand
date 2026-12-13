// The results grid: rows of a query or a table, with a magnifier at the start of each row
// (its details) and on JSON values (a foldable tree). In "Edit Data" it is editable: double-
// click a cell, add rows, delete rows; changes stay pending until saved. Typing NULL (in
// capitals) sets a cell to NULL.
import { asJson, cellText } from './json.js';

const api = window.longhand;
const MAX_CELL = 200;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconButton(icon, title, onClick) {
  const b = el('button', `db-cell-button codicon codicon-${icon}`);
  b.title = title;
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

export class ResultGrid {
  /**
   * columns: [{ name, type }], rows: [[values]].
   * options: { editable, primaryKey: [names], identity: Set(names), actions: { openRow(row, column),
   * openJson(row, columnIndex), copy(text), changed(count) } }
   */
  constructor(columns, rows, { editable = false, primaryKey = [], identity = new Set(), actions = {} } = {}) {
    this.columns = columns;
    this.rows = rows;
    this.editable = editable;
    this.primaryKey = primaryKey;
    this.identity = identity;
    this.actions = actions;
    this.edits = new Map(); // row index -> Map(column index -> value)
    this.deleted = new Set();
    this.inserted = []; // arrays of values (undefined: not set)
    this.selected = null; // { row, col, inserted }
    this.element = el('div', 'db-grid');
    this.element.tabIndex = 0;
    this.element.addEventListener('keydown', (e) => this.onKey(e));
    this.render();
  }

  get pendingCount() {
    let n = this.deleted.size + this.inserted.length;
    for (const [row, cols] of this.edits) if (!this.deleted.has(row)) n += cols.size ? 1 : 0;
    return n;
  }

  valueAt(row, col, inserted = false) {
    if (inserted) return this.inserted[row][col];
    const edit = this.edits.get(row);
    return edit?.has(col) ? edit.get(col) : this.rows[row][col];
  }

  /** The current values of a row (pending edits included), for its details. */
  rowValues(row, inserted = false) {
    return this.columns.map((_c, col) => this.valueAt(row, col, inserted) ?? null);
  }

  render() {
    const table = el('table', 'db-table');
    const head = el('thead');
    const hr = el('tr');
    hr.append(el('th', 'db-rownum', ''));
    this.columns.forEach((c, col) => {
      const th = el('th');
      th.dataset.col = String(col);
      th.append(el('span', 'db-col-name', c.name));
      if (this.primaryKey.includes(c.name)) th.prepend(el('span', 'codicon codicon-key db-key'));
      th.title = `${c.name}${c.type ? ` · ${c.type}` : ''}`;
      hr.append(th);
    });
    head.append(hr);
    const body = el('tbody');
    this.rows.forEach((row, r) => body.append(this.renderRow(r, false)));
    this.inserted.forEach((_row, r) => body.append(this.renderRow(r, true)));
    table.append(head, body);
    this.element.replaceChildren(table);
  }

  renderRow(r, inserted) {
    const tr = el('tr');
    tr.dataset.row = String(r);
    if (inserted) tr.classList.add('inserted');
    if (!inserted && this.deleted.has(r)) tr.classList.add('deleted');
    const num = el('td', 'db-rownum');
    num.append(el('span', 'db-rownum-text', inserted ? '+' : String(r + 1)));
    num.append(iconButton('search', 'Show this row', () => this.actions.openRow?.(r, null, inserted)));
    tr.append(num);
    this.columns.forEach((c, col) => {
      const value = this.valueAt(r, col, inserted);
      const td = el('td');
      td.dataset.col = String(col);
      const edited = inserted ? value !== undefined : this.edits.get(r)?.has(col);
      if (edited) td.classList.add('edited');
      if (value === null || (value === undefined && !inserted)) {
        td.append(el('span', 'db-null', 'NULL'));
      } else if (value === undefined) {
        td.append(el('span', 'db-default', this.identity.has(c.name) ? '(auto)' : '(default)'));
      } else {
        const text = cellText(value);
        const json = asJson(value);
        if (json !== undefined) {
          td.classList.add('json');
          td.append(iconButton('json', 'Show this JSON', () => this.actions.openJson?.(r, col, inserted)));
        }
        td.append(document.createTextNode(text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text));
        if (text.length > MAX_CELL || /\n/.test(text)) td.title = text.slice(0, 2000);
        if (typeof value === 'number') td.classList.add('number');
      }
      td.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        this.select(r, col, inserted);
      });
      td.addEventListener('dblclick', () => this.edit(r, col, inserted));
      td.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.select(r, col, inserted);
        this.contextMenu(r, col, inserted);
      });
      tr.append(td);
    });
    return tr;
  }

  cellElement(r, col, inserted) {
    const rows = [...this.element.querySelectorAll('tbody tr')];
    const tr = inserted ? rows[this.rows.length + r] : rows[r];
    return tr?.querySelector(`td[data-col="${col}"]`) || null;
  }

  select(r, col, inserted = false) {
    this.element.querySelector('td.selected')?.classList.remove('selected');
    this.selected = { row: r, col, inserted };
    this.cellElement(r, col, inserted)?.classList.add('selected');
  }

  /** Select a cell and scroll to it; with highlight, mark its whole column (agents point at data). */
  reveal(r, col, { highlight = false } = {}) {
    if (highlight) {
      for (const node of this.element.querySelectorAll('.highlight')) node.classList.remove('highlight');
      for (const node of this.element.querySelectorAll(`[data-col="${col}"]`)) node.classList.add('highlight');
    }
    if (r < this.rows.length) this.select(r, col);
    (this.cellElement(r, col) || this.element.querySelector(`th[data-col="${col}"]`))?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  columnIndex(name) {
    const exact = this.columns.findIndex((c) => c.name === name);
    return exact >= 0 ? exact : this.columns.findIndex((c) => c.name.toLowerCase() === String(name).toLowerCase());
  }

  /** Delete the selected row on save (again: undo); a new row is just removed. */
  deleteSelected() {
    const s = this.selected;
    if (!s || !this.editable) return false;
    if (s.inserted) this.removeInserted(s.row);
    else this.toggleDelete(s.row);
    return true;
  }

  onKey(e) {
    const s = this.selected;
    if (!s) return;
    if ((e.metaKey || e.ctrlKey) && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      this.deleteSelected();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'c') {
      e.preventDefault();
      this.actions.copy?.(cellText(this.valueAt(s.row, s.col, s.inserted)));
    } else if (e.key === 'Enter' && this.editable) {
      e.preventDefault();
      this.edit(s.row, s.col, s.inserted);
    } else if (/^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      e.preventDefault();
      const total = this.rows.length + this.inserted.length;
      let index = s.inserted ? this.rows.length + s.row : s.row;
      let col = s.col;
      if (e.key === 'ArrowUp') index = Math.max(index - 1, 0);
      if (e.key === 'ArrowDown') index = Math.min(index + 1, total - 1);
      if (e.key === 'ArrowLeft') col = Math.max(col - 1, 0);
      if (e.key === 'ArrowRight') col = Math.min(col + 1, this.columns.length - 1);
      const inserted = index >= this.rows.length;
      this.select(inserted ? index - this.rows.length : index, col, inserted);
      this.cellElement(this.selected.row, col, inserted)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  async contextMenu(r, col, inserted) {
    const value = this.valueAt(r, col, inserted);
    const items = [
      { id: 'copy', label: 'Copy', accelerator: 'CmdOrCtrl+C' },
      { id: 'copyRow', label: 'Copy Row as JSON' },
      { type: 'separator' },
      { id: 'row', label: 'Show Row' },
      ...(asJson(value) !== undefined ? [{ id: 'json', label: 'Show JSON' }] : []),
      ...(this.editable
        ? [
            { type: 'separator' },
            { id: 'edit', label: 'Edit Cell' },
            { id: 'null', label: 'Set to NULL' },
            ...(inserted ? [{ id: 'removeNew', label: 'Remove New Row' }] : [{ id: 'delete', label: this.deleted.has(r) ? 'Undo Delete Row' : 'Delete Row' }]),
          ]
        : []),
    ];
    const choice = await api.menu.context(items);
    const rowObject = () => Object.fromEntries(this.columns.map((c, i) => [c.name, this.valueAt(r, i, inserted) ?? null]));
    if (choice === 'copy') this.actions.copy?.(cellText(value));
    else if (choice === 'copyRow') this.actions.copy?.(JSON.stringify(rowObject(), null, 2));
    else if (choice === 'row') this.actions.openRow?.(r, this.columns[col].name, inserted);
    else if (choice === 'json') this.actions.openJson?.(r, col, inserted);
    else if (choice === 'edit') this.edit(r, col, inserted);
    else if (choice === 'null') this.setValue(r, col, null, inserted);
    else if (choice === 'delete') this.toggleDelete(r);
    else if (choice === 'removeNew') this.removeInserted(r);
  }

  // --- editing ------------------------------------------------------------------------

  edit(r, col, inserted = false) {
    if (!this.editable || (!inserted && this.deleted.has(r))) return;
    const td = this.cellElement(r, col, inserted);
    if (!td) return;
    const value = this.valueAt(r, col, inserted);
    const text = value === undefined ? '' : value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
    const multiline = /\n/.test(text) || text.length > 60;
    const input = el(multiline ? 'textarea' : 'input', 'db-cell-input');
    input.value = text;
    if (multiline) input.rows = Math.min(10, text.split('\n').length + 1);
    td.replaceChildren(input);
    td.classList.add('editing');
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit && input.value !== text) this.setValue(r, col, input.value === 'NULL' ? null : input.value, inserted);
      else this.render();
      this.select(r, col, inserted);
      this.element.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
  }

  setValue(r, col, value, inserted = false) {
    if (inserted) this.inserted[r][col] = value;
    else {
      const original = this.rows[r][col];
      if (!this.edits.has(r)) this.edits.set(r, new Map());
      const same = value === original || (value !== null && original !== null && typeof original === 'object' && value === JSON.stringify(original, null, 2));
      if (same) this.edits.get(r).delete(col);
      else this.edits.get(r).set(col, value);
      if (!this.edits.get(r).size) this.edits.delete(r);
    }
    this.render();
    this.actions.changed?.(this.pendingCount);
  }

  addRow() {
    this.inserted.push(this.columns.map(() => undefined));
    this.render();
    this.actions.changed?.(this.pendingCount);
    const r = this.inserted.length - 1;
    const first = this.columns.findIndex((c) => !this.identity.has(c.name));
    this.select(r, Math.max(first, 0), true);
    this.cellElement(r, Math.max(first, 0), true)?.scrollIntoView({ block: 'nearest' });
    return r;
  }

  toggleDelete(r) {
    if (this.deleted.has(r)) this.deleted.delete(r);
    else this.deleted.add(r);
    this.render();
    this.actions.changed?.(this.pendingCount);
  }

  removeInserted(r) {
    this.inserted.splice(r, 1);
    this.render();
    this.actions.changed?.(this.pendingCount);
  }

  discard() {
    this.edits.clear();
    this.deleted.clear();
    this.inserted = [];
    this.render();
    this.actions.changed?.(0);
  }

  /** The pending changes, as the main process applies them. */
  changes() {
    const index = (name) => this.columns.findIndex((c) => c.name === name);
    const key = (r) => Object.fromEntries(this.primaryKey.map((name) => [name, this.rows[r][index(name)]]));
    const updates = [];
    for (const [r, cols] of this.edits) {
      if (this.deleted.has(r) || !cols.size) continue;
      updates.push({ key: key(r), values: Object.fromEntries([...cols].map(([col, v]) => [this.columns[col].name, v])) });
    }
    const deletes = [...this.deleted].map(key);
    const inserts = this.inserted.map((row) => Object.fromEntries(row.map((v, col) => [this.columns[col].name, v]).filter(([, v]) => v !== undefined && v !== '')));
    return { updates, inserts, deletes };
  }
}
