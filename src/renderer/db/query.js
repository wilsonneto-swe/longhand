// Query tabs: an editor bound to a connection and database (SQL
// highlighting and completion in that engine's dialect, with its tables), run with ⌘↵ / F5
// (the selection, or the whole text), and the results in a pane below the editor: one tab per
// result set and a Messages tab, with the magnifiers of the grid.
import { sql, PostgreSQL, MSSQL, SQLite } from '@codemirror/lang-sql';
import { autocompletion } from '@codemirror/autocomplete';
import { ResultGrid } from './grid.js';
import { showRow, showJson, revealRow, closeModal } from './json.js';
import { quickPick } from '../parts/quickinput.js';
import { ENGINE_LABELS } from './service.js';
import { redisSupport } from './redis-language.js';
import { asJson } from './json.js';

const DIALECTS = { postgres: PostgreSQL, mssql: MSSQL, sqlite: SQLite };
const HEIGHT_KEY = 'longhand.db.resultsHeight';
const UI_MAX_ROWS = 1000;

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

let queryNumber = 1;

export class QueryRunner {
  /** host: { editor, service, flash(text), copy(text), openText({ name, content }) } */
  constructor(host) {
    this.host = host;
    this.editor = host.editor;
    this.service = host.service;
    this.pane = document.getElementById('db-results');
    this.sash = document.getElementById('db-results-sash');
    this.listeners = new Set();
    this.last = null; // { connection, database } of the last query tab bound
    const saved = Number(localStorage.getItem(HEIGHT_KEY));
    if (saved > 0) this.pane.style.height = `${saved}px`;
    this.installSash();
    this.editor.on('active', () => {
      closeModal(); // a row or JSON dialog belongs to the tab it was opened from
      this.render();
    });
  }

  onDidChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed() {
    this.listeners.forEach((l) => l());
  }

  isQueryTab(tab) {
    return tab?.kind === 'text' && (tab.lang?.id === 'sql' || tab.lang?.id === 'redis');
  }

  isRedis(tab) {
    return !!tab?.db && this.service.profile(tab.db.connection)?.type === 'redis';
  }

  /** "connection · database" of a query tab, for the status bar. */
  describe(tab) {
    if (!tab?.db) return null;
    const p = this.service.profile(tab.db.connection);
    return p ? `${p.name} · ${tab.db.database}` : null;
  }

  /** A new query tab, optionally bound to a connection, filled and run. */
  async newQuery({ connection, database, sql: text = '', run = false, focus = true, maxRows } = {}) {
    // Without one, a new query uses the connection of the last one.
    if (!connection && this.last && this.service.profile(this.last.connection)) ({ connection, database } = this.last);
    const redis = connection && this.service.profile(connection)?.type === 'redis';
    const tab = this.editor.newUntitled({ name: redis ? `RedisConsole${queryNumber++}.redis` : `SQLQuery${queryNumber++}.sql`, content: text, focus });
    if (connection) await this.bind(tab, connection, database);
    if (run && text.trim()) await this.run(tab, { maxRows });
    return tab;
  }

  /** Bind a query tab to a connection and database (dialect and table completion follow). */
  async bind(tab, connectionRef, database) {
    const p = this.service.require(connectionRef);
    const db = database || (await this.service.defaultDatabase(p.id));
    tab.db = { connection: p.id, database: db };
    this.last = tab.db;
    const schema = p.type === 'redis' ? {} : await this.service.completionSchema(p.id, db);
    if (p.type === 'redis') this.editor.setTabLanguage(tab, redisSupport());
    // Keywords of the dialect and the tables of the database (no language server for SQL).
    else this.editor.setTabLanguage(tab, [sql({ dialect: DIALECTS[p.type], schema, upperCaseKeywords: true }), autocompletion()]);
    this.changed();
    return tab.db;
  }

  /** Ask which connection (and database) a query tab runs on. */
  async choose(tab) {
    if (!this.service.profiles.length) await this.service.reload();
    if (!this.service.profiles.length) throw new Error('No database connections yet: add one in the Database view (+).');
    const picked = await quickPick(
      this.service.profiles.map((p) => ({ label: p.name, description: `${ENGINE_LABELS[p.type]}${p.type === 'sqlite' ? ` · ${p.file}` : ` · ${p.host}:${p.port}`}`, profile: p })),
      { title: 'Connection', placeholder: 'The database connection to run this query on' }
    );
    if (!picked) return null;
    const dbs = await this.service.databases(picked.profile.id);
    let database = dbs[0];
    if (dbs.length > 1) {
      const choice = await quickPick(
        dbs.map((name) => ({ label: name, description: name === picked.profile.database ? 'default' : '' })),
        { title: `Database on ${picked.profile.name}`, placeholder: 'Pick a database', activeIndex: Math.max(dbs.indexOf(picked.profile.database), 0) }
      );
      if (!choice) return null;
      database = choice.label;
    }
    return this.bind(tab, picked.profile.id, database);
  }

  /** Run the selection (or the whole query) of a tab; the results show below it. */
  async run(tab, { text, maxRows } = {}) {
    if (!tab.db && !(await this.choose(tab))) return null;
    let query = text;
    if (query === undefined) {
      const state = this.editor.stateOf(tab);
      const sel = state.selection.main;
      query = sel.empty ? state.doc.toString() : state.sliceDoc(sel.from, sel.to);
    }
    tab.dbRun = { running: true, sql: query, closed: false };
    this.render();
    const started = Date.now();
    if (this.isRedis(tab)) {
      try {
        const res = await this.service.redisCommand(tab.db.connection, tab.db.database, query);
        tab.dbRun = { redis: true, ...res, sql: query, at: Date.now(), selected: 'replies' };
        // SELECT in the console moves it to that database.
        if (res.database && res.database !== tab.db.database) {
          tab.db = { ...tab.db, database: res.database };
          this.changed();
        }
      } catch (err) {
        tab.dbRun = { redis: true, error: err.message, sql: query, at: Date.now(), durationMs: Date.now() - started, results: [], selected: 'replies' };
      }
      this.render();
      this.changed();
      return tab.dbRun;
    }
    try {
      const res = await this.service.query(tab.db.connection, tab.db.database, query, Math.max(UI_MAX_ROWS, Number(maxRows) || 0));
      const firstSet = res.results.findIndex((r) => r.columns.length);
      tab.dbRun = { ...res, sql: query, at: Date.now(), selected: firstSet >= 0 ? firstSet : 'messages' };
    } catch (err) {
      tab.dbRun = { error: err.message, sql: query, at: Date.now(), durationMs: Date.now() - started, selected: 'messages', results: [] };
    }
    this.render();
    this.changed();
    return tab.dbRun;
  }

  // --- the results pane ----------------------------------------------------------------------

  installSash() {
    this.sash.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.sash.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const start = this.pane.getBoundingClientRect().height;
      document.body.classList.add('sash-dragging-y');
      const move = (ev) => {
        const max = this.pane.parentElement.getBoundingClientRect().height - 80;
        this.pane.style.height = `${Math.round(Math.min(Math.max(start - (ev.clientY - startY), 90), max))}px`;
      };
      const up = () => {
        this.sash.removeEventListener('pointermove', move);
        this.sash.removeEventListener('pointerup', up);
        document.body.classList.remove('sash-dragging-y');
        localStorage.setItem(HEIGHT_KEY, String(Math.round(this.pane.getBoundingClientRect().height)));
      };
      this.sash.addEventListener('pointermove', move);
      this.sash.addEventListener('pointerup', up);
    });
  }

  render() {
    const tab = this.editor.active;
    const run = this.isQueryTab(tab) ? tab.dbRun : null;
    const visible = !!run && !run.closed;
    this.pane.classList.toggle('hidden', !visible);
    this.sash.classList.toggle('hidden', !visible);
    if (!visible) {
      this.grid = null;
      this.pane.replaceChildren();
      return;
    }
    if (run.redis) return this.renderReplies(tab, run);
    const head = el('div', 'db-results-head');
    const tabs = el('div', 'db-results-tabs');
    const sets = (run.results || []).map((r, i) => ({ r, i })).filter(({ r }) => r.columns.length);
    sets.forEach(({ r, i }, n) => {
      const t = el('button', 'http-tab', `Result ${n + 1}`);
      t.dataset.result = String(i);
      t.title = `${r.rowCount} row${r.rowCount === 1 ? '' : 's'}`;
      t.classList.toggle('active', run.selected === i);
      t.addEventListener('click', () => {
        run.selected = i;
        this.render();
      });
      tabs.append(t);
    });
    const messagesTab = el('button', 'http-tab', 'Messages');
    messagesTab.dataset.result = 'messages';
    messagesTab.classList.toggle('active', run.selected === 'messages' || !!run.running);
    if (run.error) messagesTab.classList.add('failed');
    messagesTab.addEventListener('click', () => {
      run.selected = 'messages';
      this.render();
    });
    tabs.append(messagesTab);
    const summary = el('span', 'db-results-summary');
    const current = typeof run.selected === 'number' ? run.results[run.selected] : null;
    if (run.running) summary.textContent = 'Running...';
    else if (run.error) summary.textContent = `Error · ${run.durationMs} ms`;
    else if (current) summary.textContent = `${current.rowCount} row${current.rowCount === 1 ? '' : 's'}${current.truncated ? ` (first ${current.rows.length} shown)` : ''} · ${run.durationMs} ms`;
    else summary.textContent = `${run.durationMs} ms`;
    const actions = el('div', 'db-results-actions');
    if (current) {
      actions.append(
        button('Copy as JSON', 'Copy these rows as JSON', () => this.host.copy(JSON.stringify(current.rows.map((row) => Object.fromEntries(current.columns.map((c, i) => [c.name, row[i]]))), null, 2)), 'copy')
      );
    }
    const close = button('', 'Close the results', () => {
      run.closed = true;
      this.render();
    }, 'close');
    actions.append(close);
    head.append(tabs, summary, actions);

    const body = el('div', 'db-results-body');
    if (run.running) body.append(el('div', 'http-empty', 'Running the query...'));
    else if (current) {
      const p = this.service.profile(tab.db?.connection);
      const subtitle = p ? `${p.name} · ${tab.db.database}` : '';
      this.grid = new ResultGrid(current.columns, current.rows, {
        actions: {
          copy: (text) => this.host.copy(text),
          openRow: (r, column) => showRow({ title: `Row ${r + 1}`, subtitle, columns: current.columns, row: current.rows[r], copy: (t) => this.host.copy(t), focusColumn: column }),
          openJson: (r, c) => showJson({ title: `${current.columns[c].name} · row ${r + 1}`, subtitle, value: current.rows[r][c], copy: (t) => this.host.copy(t), openInEditor: (content) => this.host.openText({ name: `${current.columns[c].name}.json`, content }) }),
        },
      });
      body.append(this.grid.element);
    } else {
      this.grid = null;
      const list = el('div', 'db-messages');
      if (run.error) list.append(el('div', 'db-message error', run.error));
      for (const r of run.results || []) {
        list.append(el('div', 'db-message', r.columns.length ? `${r.command || 'SELECT'} · ${r.rowCount} row${r.rowCount === 1 ? '' : 's'}` : `${r.command || 'OK'}${r.affected != null ? ` · ${r.affected} row${r.affected === 1 ? '' : 's'} affected` : ''}`));
      }
      if (!run.error) list.append(el('div', 'db-message muted', `Done in ${run.durationMs} ms.`));
      body.append(list);
    }
    this.pane.replaceChildren(head, body);
  }

  /** The replies of a Redis console, as redis-cli prints them. */
  renderReplies(tab, run) {
    const head = el('div', 'db-results-head');
    const tabs = el('div', 'db-results-tabs');
    const t = el('button', 'http-tab active', 'Replies');
    t.dataset.result = 'replies';
    if (run.error || run.results?.some((r) => r.error)) t.classList.add('failed');
    tabs.append(t);
    const failed = (run.results || []).filter((r) => r.error).length;
    const summary = el('span', 'db-results-summary', run.running ? 'Running...' : `${run.results.length} command${run.results.length === 1 ? '' : 's'}${failed ? ` · ${failed} failed` : ''} · ${run.durationMs} ms`);
    const actions = el('div', 'db-results-actions');
    actions.append(
      button('', 'Close the replies', () => {
        run.closed = true;
        this.render();
      }, 'close')
    );
    head.append(tabs, summary, actions);
    const body = el('div', 'db-results-body redis-replies');
    if (run.running) body.append(el('div', 'http-empty', 'Running...'));
    if (run.error) body.append(el('div', 'db-message error', run.error));
    const p = this.service.profile(tab.db?.connection);
    (run.results || []).forEach((r, i) => {
      const block = el('div', `redis-reply-block${r.error ? ' failed' : ''}`);
      block.dataset.index = String(i);
      const cmd = el('div', 'redis-command');
      cmd.append(el('span', 'redis-prompt', `${r.database || tab.db?.database || ''}>`), el('span', null, r.command));
      if (r.ms) cmd.append(el('span', 'redis-ms', `${r.ms} ms`));
      block.append(cmd);
      if (r.error) block.append(el('div', 'redis-reply error', `(error) ${r.error}`));
      else block.append(this.replyView(r.reply, p ? `${p.name} · ${r.database}` : ''));
      body.append(block);
    });
    this.grid = null;
    this.pane.replaceChildren(head, body);
    body.scrollTop = body.scrollHeight;
  }

  /** One reply as redis-cli prints it: (nil), (integer) n, "text" (JSON with a magnifier), numbered lists. */
  replyView(reply, subtitle) {
    const root = el('div', 'redis-reply');
    const EMPTY = Symbol('empty');
    const lines = [];
    // Each line: the numbering before it ("2) 1) "), then the value.
    const walk = (value, firstPre, restPre) => {
      if (!Array.isArray(value) || !value.length) return lines.push({ pre: firstPre, value: Array.isArray(value) ? EMPTY : value });
      value.forEach((item, i) => {
        const p = `${i + 1}) `;
        walk(item, (i === 0 ? firstPre : restPre) + p, restPre + ' '.repeat(p.length));
      });
      return undefined;
    };
    walk(reply, '', '');
    for (const { pre, value } of lines) {
      const row = el('div', 'redis-reply-line');
      if (pre) row.append(el('span', 'redis-index', pre));
      if (value === EMPTY) row.append(el('span', 'nil', '(empty array)'));
      else if (value === null || value === undefined) row.append(el('span', 'nil', '(nil)'));
      else if (typeof value === 'number') row.append(el('span', 'int', `(integer) ${value}`));
      else if (value === 'OK' && !pre) row.append(el('span', 'ok', 'OK'));
      else if (typeof value === 'string') {
        const json = asJson(value);
        if (json !== undefined) {
          const b = el('button', 'db-cell-button codicon codicon-json');
          b.title = 'Show this JSON';
          b.addEventListener('click', () => showJson({ title: 'Reply', subtitle, value: json, copy: (text) => this.host.copy(text) }));
          row.append(b);
        }
        row.append(el('span', 'str', JSON.stringify(value)));
      } else row.append(el('span', 'str', JSON.stringify(value)));
      root.append(row);
    }
    return root;
  }

  /** The result sets with rows of a query tab's last run. */
  resultSets(tab) {
    return (tab?.dbRun?.results || []).map((r, index) => ({ ...r, index })).filter((r) => r.columns?.length);
  }

  /** Point at data in a query tab's results (agents): open a row's details or a value, or mark a column. */
  reveal(tab, { result = 0, row, column }) {
    const sets = this.resultSets(tab);
    const set = sets[result];
    if (!set) throw new Error(sets.length ? `There are ${sets.length} result sets (0-${sets.length - 1}).` : 'The query returned no rows.');
    if (tab.dbRun.closed || tab.dbRun.selected !== set.index) {
      tab.dbRun.closed = false;
      tab.dbRun.selected = set.index;
      if (this.editor.active === tab) this.render();
    }
    if (row == null) {
      const col = this.editor.active === tab && this.grid ? this.grid.columnIndex(column) : -1;
      if (col < 0) throw new Error(`No column "${column}". Columns: ${set.columns.map((c) => c.name).join(', ')}.`);
      this.grid.reveal(0, col, { highlight: true });
      return { column: set.columns[col].name, shownAs: 'column' };
    }
    if (row < 0 || row >= set.rows.length) throw new Error(set.rows.length ? `Row ${row} is out of range (0-${set.rows.length - 1}).` : 'The query returned no rows.');
    if (this.editor.active === tab && this.grid) {
      const col = column ? this.grid.columnIndex(column) : 0;
      this.grid.reveal(row, Math.max(col, 0));
    }
    const p = this.service.profile(tab.db?.connection);
    const shown = revealRow({ title: `Row ${row + 1}`, subtitle: p ? `${p.name} · ${tab.db.database}` : '', columns: set.columns, row: set.rows[row], column, copy: (t) => this.host.copy(t), openInEditor: (content) => this.host.openText({ name: `${column || 'row'}.json`, content }) });
    return { row, ...shown };
  }
}
