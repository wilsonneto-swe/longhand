// Table pages, opened as editor tabs: the schema of a table (columns, keys, indexes) and
// "Edit Data" (the rows in an editable grid: change cells, add and delete rows, then save).
import { ResultGrid } from './grid.js';
import { showRow, showJson, revealRow } from './json.js';
import { tableLabel, ENGINE_LABELS } from './service.js';
import { cleanError } from './form.js';

const EDIT_ROWS = 200;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, title, onClick, icon) {
  const b = el('button', 'http-button');
  if (icon) b.append(el('span', `codicon codicon-${icon}`));
  if (label) b.append(document.createTextNode(label));
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

export class TablePages {
  /** host: { editor, service, flash(text), copy(text), selectTop(profile, db, table), newQuery(...) } */
  constructor(host) {
    this.host = host;
    this.editors = new Map(); // tab key -> { grid, reload }
  }

  header(profile, database, table, subtitle) {
    const head = el('div', 'db-page-head');
    const title = el('div', 'db-page-title');
    title.append(el('span', `codicon codicon-${table.type === 'view' ? 'eye' : 'table'}`), el('span', null, tableLabel(table)));
    head.append(title, el('div', 'db-page-subtitle', `${profile.name} · ${database} · ${ENGINE_LABELS[profile.type]}${subtitle ? ` · ${subtitle}` : ''}`));
    return head;
  }

  /** The schema of a table. */
  async openSchema(profile, database, table, { focus = true, column } = {}) {
    const info = await this.host.service.describe(profile.id, database, table);
    const dom = el('div', 'db-page');
    const actions = el('div', 'db-page-actions');
    actions.append(
      button('Select Top 1000', 'Show the first 1000 rows', () => this.host.selectTop(profile, database, table), 'table'),
      button('Edit Data', 'Edit the rows', () => this.openEdit(profile, database, table), 'edit'),
      button('New Query', 'A query on this table', () => this.host.newQuery({ connection: profile.id, database, sql: `SELECT * FROM ${tableLabel(table)}` }), 'new-file')
    );
    const columns = el('table', 'db-schema');
    const head = el('tr');
    for (const name of ['#', 'Column', 'Type', 'Null', 'Default', 'Key']) head.append(el('th', null, name));
    columns.append(head);
    info.columns.forEach((c, i) => {
      const tr = el('tr');
      tr.dataset.column = c.name;
      const fk = info.foreignKeys.filter((f) => f.column === c.name).map((f) => `→ ${f.references}`);
      const key = [info.primaryKey.includes(c.name) ? 'PK' : '', c.identity ? 'identity' : '', ...fk].filter(Boolean).join(' · ');
      tr.append(el('td', 'muted', String(i + 1)), el('td', 'db-schema-name', c.name), el('td', 'db-schema-type', c.type), el('td', null, c.nullable ? 'yes' : 'no'), el('td', 'db-schema-default', c.default ?? ''), el('td', 'db-schema-key', key));
      columns.append(tr);
    });
    dom.append(this.header(profile, database, table, `${info.columns.length} columns`), actions, el('h3', null, 'Columns'), columns);
    if (info.indexes.length) {
      dom.append(el('h3', null, 'Indexes'));
      const list = el('div', 'db-indexes');
      for (const index of info.indexes) {
        const row = el('div', 'db-index');
        row.append(el('span', 'db-index-name', index.name), el('span', 'db-index-def', index.definition));
        list.append(row);
      }
      dom.append(list);
    }
    this.host.editor.openView({ key: `db-schema:${profile.id}:${database}:${tableLabel(table)}`, name: `${table.name} (schema)`, description: `${profile.name} · ${database}`, icon: 'symbol-structure', dom, meta: { db: { connection: profile.id, database, table } }, focus });
    if (column) {
      const tr = [...columns.querySelectorAll('tr[data-column]')].find((r) => r.dataset.column.toLowerCase() === String(column).toLowerCase());
      if (!tr) throw new Error(`No column "${column}" in ${tableLabel(table)}. Columns: ${info.columns.map((c) => c.name).join(', ')}.`);
      tr.classList.add('highlight');
      requestAnimationFrame(() => tr.scrollIntoView({ block: 'center' }));
    }
    return info;
  }

  /** "Edit Data": the first rows in an editable grid. */
  async openEdit(profile, database, table, { focus = true } = {}) {
    const key = `db-edit:${profile.id}:${database}:${tableLabel(table)}`;
    const open = this.editors.get(key);
    if (open && this.host.editor.tabs.some((t) => t.key === key)) {
      // Already open: show it as it is (its pending changes stay).
      const tab = this.host.editor.tabs.find((t) => t.key === key);
      this.host.editor.activate(tab, { focus });
      if (!open.grid) await this.loadEdit(key);
      return open;
    }
    const dom = el('div', 'db-page db-edit');
    const toolbar = el('div', 'db-page-actions');
    const status = el('span', 'db-edit-status');
    const save = button('Save Changes', 'Write the changes to the database', () => this.saveEdit(key), 'save');
    const discard = button('Discard', 'Forget the changes', () => this.editors.get(key)?.grid.discard(), 'discard');
    const add = button('Add Row', 'A new row (filled in the grid, written on save)', () => this.editors.get(key)?.grid.addRow(), 'add');
    const remove = button('Delete Row', 'Delete the selected row on save; again to undo (⌘⌫)', () => this.editors.get(key)?.grid.deleteSelected(), 'trash');
    const refresh = button('Refresh', 'Read the rows again', () => this.loadEdit(key), 'refresh');
    toolbar.append(save, discard, add, remove, refresh, status);
    const gridHost = el('div', 'db-edit-grid');
    dom.append(this.header(profile, database, table, `first ${EDIT_ROWS} rows`), toolbar, gridHost);
    this.editors.set(key, { profile, database, table, dom, gridHost, status, save, discard, add, remove, grid: null });
    this.host.editor.openView({ key, name: `${table.name} (edit)`, description: `${profile.name} · ${database}`, icon: 'edit', dom, meta: { db: { connection: profile.id, database, table, edit: true } }, focus });
    await this.loadEdit(key);
    return this.editors.get(key);
  }

  async loadEdit(key) {
    const page = this.editors.get(key);
    if (!page) return;
    const { profile, database, table } = page;
    let info;
    let res;
    try {
      info = await this.host.service.describe(profile.id, database, table);
      // In key order, so rows keep their place after a save.
      res = await this.host.service.query(profile.id, database, await this.host.service.selectTop(profile.id, table, EDIT_ROWS, info.primaryKey), EDIT_ROWS);
    } catch (err) {
      page.gridHost.replaceChildren(el('div', 'db-readonly error', cleanError(err)));
      throw err;
    }
    const set = res.results.find((r) => r.columns.length) || { columns: info.columns.map((c) => ({ name: c.name, type: c.type })), rows: [] };
    const editable = info.primaryKey.length > 0 && table.type !== 'view';
    const subtitle = `${profile.name} · ${database} · ${tableLabel(table)}`;
    const grid = new ResultGrid(set.columns, set.rows, {
      editable,
      primaryKey: info.primaryKey,
      identity: new Set(info.columns.filter((c) => c.identity).map((c) => c.name)),
      actions: {
        copy: (text) => this.host.copy(text),
        changed: (count) => this.updateStatus(key, count),
        openRow: (r, column, inserted) => showRow({ title: inserted ? 'New row' : `Row ${r + 1}`, subtitle, columns: set.columns, row: grid.rowValues(r, inserted), copy: (t) => this.host.copy(t), focusColumn: column }),
        openJson: (r, c, inserted) => showJson({ title: `${set.columns[c].name} · row ${r + 1}`, subtitle, value: grid.valueAt(r, c, inserted), copy: (t) => this.host.copy(t) }),
      },
    });
    page.grid = grid;
    page.columns = set.columns;
    page.gridHost.replaceChildren(grid.element);
    if (!editable) page.gridHost.prepend(el('div', 'db-readonly', table.type === 'view' ? 'Views are read-only here.' : 'This table has no primary key: Longhand edits rows by their primary key, so it is read-only here.'));
    page.add.disabled = !editable;
    page.remove.disabled = !editable;
    this.updateStatus(key, 0);
  }

  updateStatus(key, count) {
    const page = this.editors.get(key);
    if (!page) return;
    page.status.textContent = count ? `${count} pending change${count === 1 ? '' : 's'}` : page.grid ? `${page.grid.rows.length} rows` : '';
    page.save.disabled = !count;
    page.discard.disabled = !count;
    page.dom.classList.toggle('dirty', count > 0);
  }

  /** Write an Edit Data page's changes; resolves with { changed }. */
  async saveEdit(key) {
    const page = this.editors.get(key);
    if (!page?.grid) return { changed: 0 };
    const changes = page.grid.changes();
    try {
      const result = await this.host.service.edit(page.profile.id, page.database, page.table, changes);
      this.host.flash(`Saved: ${result.changed} row${result.changed === 1 ? '' : 's'} changed`);
      await this.loadEdit(key);
      return result;
    } catch (err) {
      page.status.textContent = `Not saved: ${err.message}`;
      page.status.classList.add('error');
      throw err;
    }
  }

  /** Point at data in an Edit Data page (agents): a row's details or a value, or a column. */
  reveal(page, { row, column }) {
    const grid = page.grid;
    const col = column ? grid.columnIndex(column) : 0;
    if (column && col < 0) throw new Error(`No column "${column}". Columns: ${page.columns.map((c) => c.name).join(', ')}.`);
    if (row == null) {
      grid.reveal(0, col, { highlight: true });
      return { column: page.columns[col].name, shownAs: 'column' };
    }
    if (row < 0 || row >= grid.rows.length) throw new Error(grid.rows.length ? `Row ${row} is out of range (0-${grid.rows.length - 1}).` : 'The table has no rows.');
    grid.reveal(row, Math.max(col, 0));
    const shown = revealRow({ title: `Row ${row + 1}`, subtitle: `${page.profile.name} · ${page.database} · ${tableLabel(page.table)}`, columns: page.columns, row: grid.rowValues(row), column, copy: (t) => this.host.copy(t) });
    return { row, ...shown };
  }

  /** The Edit Data page shown for a table, if any. */
  editorFor(profileId, database, table) {
    return this.editors.get(`db-edit:${profileId}:${database}:${tableLabel(table)}`) || null;
  }

  closed(tab) {
    if (tab?.key?.startsWith('db-edit:')) this.editors.delete(tab.key);
  }
}
