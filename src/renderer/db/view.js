// The Database view (side bar): connections, then their databases (straight to the tables
// when there is only one), tables and views, and their columns. Double-click a table to see
// its rows; the buttons on hover and the right-click menu do the rest.
import { ENGINE_LABELS, tableLabel } from './service.js';
import { TYPE_SHORT, TYPE_LABELS, formatTtl } from './redis.js';

const api = window.longhand;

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

const ICONS = { postgres: 'database', mssql: 'database', sqlite: 'file-binary', redis: 'layers' };
const KEY_PAGE = 1000;

export class DbView {
  /**
   * actions: { addConnection(), editConnection(profile), saveDetected(profile), removeConnection(profile),
   * newQuery({ connection, database }), selectTop(profile, db, table), editData(profile, db, table),
   * showSchema(profile, db, table), copy(text) }
   */
  constructor({ service, actions }) {
    this.service = service;
    this.actions = actions;
    this.root = document.getElementById('db-view');
    this.expanded = new Set();
    this.children = new Map(); // node key -> { state: 'loading'|'ready'|'error', items, error }
    const head = el('div', 'section-header db-header');
    head.append(el('span', 'section-title', 'Connections'));
    const acts = el('div', 'section-actions');
    acts.append(action('add', 'Add Connection', () => actions.addConnection(), 'add'), action('refresh', 'Refresh', () => this.refresh(), 'refresh'), action('collapse-all', 'Collapse All', () => this.collapseAll()));
    head.append(acts);
    this.tree = el('div', 'tree db-tree');
    this.tree.tabIndex = 0;
    this.root.append(head, this.tree);
    service.on('profiles', () => this.render());
    // Keys created, deleted or renamed (in a tab, by a command): read the list again.
    service.on('redis:changed', ({ profileId, database, op }) => {
      if (!op || ['create', 'del', 'rename', 'expire'].includes(op)) this.reloadRedis(profileId, op ? database : undefined);
    });
    // Lists the service forgot (a query created or dropped a table...) are read again.
    service.on('invalidate', ({ profileId, database }) => {
      for (const key of [...this.children.keys()]) {
        const scope = database === undefined ? `${profileId}:` : `${profileId}:${database}`;
        const stale = (database === undefined && key === `p:${profileId}:dbs`) || key === `tables:${scope}` || key.startsWith(`tables:${scope}`) || key.startsWith(`cols:t:${scope}`);
        if (stale) this.children.delete(key);
      }
      this.render();
    });
    this.render();
  }

  async refresh() {
    this.children.clear();
    this.redisKeys?.clear();
    this.service.cache.clear();
    await this.service.reload();
  }

  collapseAll() {
    this.expanded.clear();
    this.render();
  }

  // --- loading children --------------------------------------------------------------------

  load(key, loader) {
    const known = this.children.get(key);
    if (known && known.state !== 'error') return known;
    const entry = { state: 'loading', items: [] };
    this.children.set(key, entry);
    loader().then(
      (items) => {
        entry.state = 'ready';
        entry.items = items;
        this.render();
      },
      (err) => {
        entry.state = 'error';
        entry.error = err.message || String(err);
        this.render();
      }
    );
    return entry;
  }

  toggle(key) {
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
    this.render();
  }

  /** Expand a path of nodes (agents show a table this way). */
  async reveal(profileId, database, table) {
    this.expanded.add(`p:${profileId}`);
    const dbs = await this.service.databases(profileId);
    if (dbs.length > 1) this.expanded.add(`d:${profileId}:${database}`);
    if (table) this.expanded.add(`t:${profileId}:${database}:${tableLabel(table)}`);
    this.render();
    requestAnimationFrame(() => this.tree.querySelector(`[data-key="${CSS.escape(table ? `t:${profileId}:${database}:${tableLabel(table)}` : `p:${profileId}`)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }

  // --- rendering -------------------------------------------------------------------------

  row({ key, depth, icon, label, description, twistie, title, actions = [], onClick, onDblClick, onContext, className = '' }) {
    const row = el('div', `tree-row db-node ${className}`);
    row.dataset.key = key;
    row.style.paddingLeft = `${8 + depth * 12}px`;
    const tw = el('span', `twistie codicon ${twistie === undefined ? '' : twistie ? 'codicon-chevron-down' : 'codicon-chevron-right'}`);
    row.append(tw);
    if (icon) row.append(el('span', `db-node-icon codicon codicon-${icon}`));
    row.append(el('span', 'tree-label', label));
    if (description) row.append(el('span', 'db-node-description', description));
    if (actions.length) {
      const acts = el('span', 'db-node-actions');
      acts.append(...actions);
      row.append(acts);
    }
    if (title) row.title = title;
    if (onClick) row.addEventListener('click', onClick);
    if (onDblClick) row.addEventListener('dblclick', onDblClick);
    if (onContext)
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        onContext();
      });
    return row;
  }

  message(depth, text, kind = '') {
    const row = el('div', `tree-row db-message-row ${kind}`, text);
    row.style.paddingLeft = `${20 + depth * 12}px`;
    return row;
  }

  render() {
    const rows = [];
    const profiles = this.service.profiles;
    if (!profiles.length) {
      const empty = el('div', 'db-empty');
      empty.append(el('p', null, 'No database connections. Add one, or open a folder with a docker-compose file (PostgreSQL, SQL Server) or a SQLite database.'));
      const add = el('button', 'button', 'Add Connection');
      add.addEventListener('click', () => this.actions.addConnection());
      empty.append(add);
      this.tree.replaceChildren(empty);
      return;
    }
    for (const p of profiles) this.renderProfile(p, rows);
    this.tree.replaceChildren(...rows);
  }

  renderProfile(p, rows) {
    const key = `p:${p.id}`;
    const open = this.expanded.has(key);
    const where = p.type === 'sqlite' ? p.file?.split(/[\\/]/).slice(-2).join('/') : `${p.host}:${p.port}`;
    const source = p.source === 'compose' ? 'docker-compose' : p.source === 'sqlite-file' ? 'in folder' : '';
    rows.push(
      this.row({
        key,
        depth: 0,
        icon: ICONS[p.type],
        label: p.name,
        description: [ENGINE_LABELS[p.type], source].filter(Boolean).join(' · '),
        twistie: open,
        title: `${ENGINE_LABELS[p.type]} · ${where}${p.detail ? `\n${p.detail}` : ''}`,
        className: `profile ${p.source}`,
        actions: [
          ...(p.type === 'redis'
            ? [action('add', 'New Key...', () => this.actions.newRedisKey(p), 'newKey'), action('terminal', 'Open Console', () => this.actions.newQuery({ connection: p.id }), 'console')]
            : [action('new-file', 'New Query', () => this.actions.newQuery({ connection: p.id }), 'newQuery')]),
          ...(p.source === 'saved' ? [action('edit', 'Edit Connection', () => this.actions.editConnection(p), 'edit')] : [action('save', 'Save Connection (to edit it)', () => this.actions.saveDetected(p), 'save')]),
        ],
        onClick: () => this.toggle(key),
        onContext: () => this.profileMenu(p),
      })
    );
    if (!open) return;
    if (p.type === 'redis') return this.renderRedis(p, rows);
    const dbs = this.load(`${key}:dbs`, () => this.service.databases(p.id));
    if (dbs.state === 'loading') return rows.push(this.message(1, 'Connecting...'));
    if (dbs.state === 'error') return rows.push(this.message(1, dbs.error, 'error'));
    // One database: its tables right away. Several: let the user pick.
    if (dbs.items.length === 1) this.renderTables(p, dbs.items[0], 1, rows);
    else for (const db of dbs.items) this.renderDatabase(p, db, rows);
    return undefined;
  }

  // --- Redis: databases with their key counts, keys grouped by ':' --------------------------

  renderRedis(p, rows) {
    const space = this.load(`p:${p.id}:dbs`, () => this.service.redisKeyspace(p.id));
    if (space.state === 'loading') return rows.push(this.message(1, 'Connecting...'));
    if (space.state === 'error') return rows.push(this.message(1, space.error, 'error'));
    const preferred = Number(String(p.database || '0').replace(/^db/i, '')) || 0;
    const dbs = space.items.databases.filter((d) => d.keys || d.index === preferred);
    if (dbs.length === 1) return this.renderRedisKeys(p, dbs[0].name, 1, rows);
    for (const d of dbs) {
      const key = `d:${p.id}:${d.name}`;
      const open = this.expanded.has(key);
      rows.push(
        this.row({
          key,
          depth: 1,
          icon: 'database',
          label: d.name,
          description: `${d.keys} key${d.keys === 1 ? '' : 's'}`,
          twistie: open,
          className: 'database',
          actions: [action('add', 'New Key...', () => this.actions.newRedisKey(p, d.name), 'newKey'), action('terminal', 'Open Console', () => this.actions.newQuery({ connection: p.id, database: d.name }), 'console')],
          onClick: () => this.toggle(key),
        })
      );
      if (open) this.renderRedisKeys(p, d.name, 2, rows);
    }
    return undefined;
  }

  redisList(p, db) {
    const id = `${p.id}:${db}`;
    if (!this.redisKeys) this.redisKeys = new Map();
    if (!this.redisKeys.has(id)) {
      const list = { pattern: '', keys: [], cursor: '0', done: false, state: 'loading', error: null };
      this.redisKeys.set(id, list);
      this.scanMore(p, db, list);
    }
    return this.redisKeys.get(id);
  }

  async scanMore(p, db, list) {
    try {
      const res = await this.service.redisScan(p.id, db, { pattern: list.pattern ? (/[*?[]/.test(list.pattern) ? list.pattern : `*${list.pattern}*`) : '*', cursor: list.cursor, count: KEY_PAGE });
      const seen = new Set(list.keys.map((k) => k.key));
      list.keys.push(...res.keys.filter((k) => !seen.has(k.key)));
      list.keys.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      list.cursor = res.cursor;
      list.done = res.done;
      list.state = 'ready';
    } catch (err) {
      list.state = 'error';
      list.error = err.message || String(err);
    }
    this.render();
  }

  /** Forget the keys of a database (or of every database of a connection) and read them again. */
  reloadRedis(profileId, db) {
    for (const id of [...(this.redisKeys?.keys() || [])]) if (db ? id === `${profileId}:${db}` : id.startsWith(`${profileId}:`)) this.redisKeys.delete(id);
    this.children.delete(`p:${profileId}:dbs`);
    this.service.cache.delete(`${profileId}\0\0keyspace`);
    this.render();
  }

  renderRedisKeys(p, db, depth, rows) {
    const list = this.redisList(p, db);
    // The filter: a glob, or text that keys contain.
    const filterRow = document.createElement('div');
    filterRow.className = 'db-filter-row';
    filterRow.style.paddingLeft = `${8 + depth * 12}px`;
    const input = document.createElement('input');
    input.className = 'db-filter';
    input.placeholder = 'Filter keys (text, or a glob like user:*)';
    input.value = list.pattern;
    input.dataset.connection = p.id;
    input.dataset.database = db;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Enter') return;
      list.pattern = input.value.trim();
      list.keys = [];
      list.cursor = '0';
      list.done = false;
      list.state = 'loading';
      this.refocus = `${p.id}:${db}`;
      this.scanMore(p, db, list);
    });
    filterRow.append(input);
    rows.push(filterRow);
    if (list.state === 'loading' && !list.keys.length) return rows.push(this.message(depth, 'Reading keys...'));
    if (list.state === 'error') return rows.push(this.message(depth, list.error, 'error'));
    if (!list.keys.length) return rows.push(this.message(depth, list.pattern ? 'No keys match.' : 'No keys yet.'));

    // Group by namespace (the parts before ':'); small sets start open.
    const tree = { children: new Map(), keys: [], count: 0 };
    for (const item of list.keys) {
      const parts = item.key.split(':');
      let node = tree;
      node.count++;
      for (let i = 0; i < parts.length - 1 && parts.length > 1; i++) {
        const prefix = parts.slice(0, i + 1).join(':');
        if (!node.children.has(parts[i])) node.children.set(parts[i], { name: parts[i], prefix, children: new Map(), keys: [], count: 0 });
        node = node.children.get(parts[i]);
        node.count++;
      }
      node.keys.push(item);
    }
    const openByDefault = list.keys.length <= 40 || !!list.pattern;
    const walk = (node, level) => {
      for (const ns of [...node.children.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const key = `ns:${p.id}:${db}:${ns.prefix}`;
        const open = this.expanded.has(key) || (openByDefault && !this.collapsedNs?.has(key));
        rows.push(
          this.row({
            key,
            depth: level,
            icon: open ? 'folder-opened' : 'folder',
            label: ns.name,
            description: `${ns.count}`,
            twistie: open,
            className: 'redis-namespace',
            title: `${ns.prefix}:* · ${ns.count} key${ns.count === 1 ? '' : 's'}`,
            actions: [action('add', `New Key in ${ns.prefix}:`, () => this.actions.newRedisKey(p, db, `${ns.prefix}:`), 'newKey')],
            onClick: () => {
              if (!this.collapsedNs) this.collapsedNs = new Set();
              if (open) {
                this.expanded.delete(key);
                this.collapsedNs.add(key);
              } else {
                this.expanded.add(key);
                this.collapsedNs.delete(key);
              }
              this.render();
            },
          })
        );
        if (open) walk(ns, level + 1);
      }
      for (const item of node.keys) {
        const row = this.row({
          key: `k:${p.id}:${db}:${item.key}`,
          depth: level,
          icon: 'key',
          label: item.key.includes(':') && level > depth ? item.key.split(':').pop() : item.key,
          description: item.ttl != null ? `⏱ ${formatTtl(item.ttl)}` : '',
          title: `${item.key} · ${TYPE_LABELS[item.type] || item.type}${item.ttl != null ? ` · expires in ${formatTtl(item.ttl)}` : ''}`,
          className: 'redis-key',
          actions: [action('trash', 'Delete Key...', () => this.actions.deleteRedisKey(p, db, item.key), 'deleteKey')],
          onClick: () => this.actions.openRedisKey(p, db, item.key),
          onContext: () => this.redisKeyMenu(p, db, item.key),
        });
        row.dataset.redisKey = item.key;
        const badge = document.createElement('span');
        badge.className = `redis-type type-${item.type}`;
        badge.textContent = TYPE_SHORT[item.type] || String(item.type).slice(0, 4).toUpperCase();
        row.querySelector('.db-node-icon')?.replaceWith(badge);
        rows.push(row);
      }
    };
    walk(tree, depth);
    if (!list.done) {
      const more = this.message(depth, list.state === 'loading' ? 'Reading more keys...' : `Load more keys (${list.keys.length} so far)`, 'more');
      more.addEventListener('click', () => {
        list.state = 'loading';
        this.render();
        this.scanMore(p, db, list);
      });
      rows.push(more);
    }
    if (this.refocus === `${p.id}:${db}`) {
      this.refocus = null;
      requestAnimationFrame(() => {
        const field = this.tree.querySelector(`.db-filter[data-connection="${CSS.escape(p.id)}"][data-database="${CSS.escape(db)}"]`);
        field?.focus();
        field?.setSelectionRange(field.value.length, field.value.length);
      });
    }
    return undefined;
  }

  async redisKeyMenu(p, db, key) {
    const choice = await api.menu.context([
      { id: 'open', label: 'Open' },
      { id: 'copy', label: 'Copy Name' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Key...' },
    ]);
    if (choice === 'open') this.actions.openRedisKey(p, db, key);
    else if (choice === 'copy') this.actions.copy(key);
    else if (choice === 'delete') this.actions.deleteRedisKey(p, db, key);
  }

  renderDatabase(p, db, rows) {
    const key = `d:${p.id}:${db}`;
    const open = this.expanded.has(key);
    rows.push(
      this.row({
        key,
        depth: 1,
        icon: 'database',
        label: db,
        description: db === p.database ? 'default' : '',
        twistie: open,
        className: 'database',
        actions: [action('new-file', 'New Query', () => this.actions.newQuery({ connection: p.id, database: db }), 'newQuery')],
        onClick: () => this.toggle(key),
        onContext: () => this.databaseMenu(p, db),
      })
    );
    if (open) this.renderTables(p, db, 2, rows);
  }

  renderTables(p, db, depth, rows) {
    const tables = this.load(`tables:${p.id}:${db}`, () => this.service.tables(p.id, db));
    if (tables.state === 'loading') return rows.push(this.message(depth, 'Loading tables...'));
    if (tables.state === 'error') return rows.push(this.message(depth, tables.error, 'error'));
    if (!tables.items.length) return rows.push(this.message(depth, 'No tables.'));
    for (const t of tables.items) this.renderTable(p, db, t, depth, rows);
    return undefined;
  }

  renderTable(p, db, t, depth, rows) {
    const key = `t:${p.id}:${db}:${tableLabel(t)}`;
    const open = this.expanded.has(key);
    rows.push(
      this.row({
        key,
        depth,
        icon: t.type === 'view' ? 'eye' : 'table',
        label: tableLabel(t),
        twistie: open,
        className: 'table',
        title: `${t.type === 'view' ? 'View' : 'Table'} ${tableLabel(t)} · double-click for its rows`,
        actions: [
          action('table', 'Select Top 1000', () => this.actions.selectTop(p, db, t), 'select'),
          action('edit', 'Edit Data', () => this.actions.editData(p, db, t), 'editData'),
          action('symbol-structure', 'Show Schema', () => this.actions.showSchema(p, db, t), 'schema'),
        ],
        onClick: () => this.toggle(key),
        onDblClick: () => this.actions.selectTop(p, db, t),
        onContext: () => this.tableMenu(p, db, t),
      })
    );
    if (!open) return;
    const cols = this.load(`cols:${key}`, () => this.service.describe(p.id, db, t));
    if (cols.state === 'loading') return rows.push(this.message(depth + 1, 'Loading columns...'));
    if (cols.state === 'error') return rows.push(this.message(depth + 1, cols.error, 'error'));
    for (const c of cols.items.columns) {
      const isKey = cols.items.primaryKey.includes(c.name);
      const fk = cols.items.foreignKeys.find((f) => f.column === c.name);
      rows.push(
        this.row({
          key: `c:${key}:${c.name}`,
          depth: depth + 1,
          icon: isKey ? 'key' : fk ? 'references' : 'symbol-field',
          label: c.name,
          description: `${c.type}${c.nullable ? '' : ', not null'}${fk ? ` → ${fk.references}` : ''}`,
          title: `${c.name} · ${c.type}${c.nullable ? '' : ', not null'}${c.default != null ? `\ndefault ${c.default}` : ''}${isKey ? '\nprimary key' : ''}${fk ? `\nreferences ${fk.references}` : ''}`,
          className: 'column',
        })
      );
    }
  }

  // --- context menus ------------------------------------------------------------------------

  async profileMenu(p) {
    const choice = await api.menu.context([
      ...(p.type === 'redis' ? [{ id: 'newKey', label: 'New Key...' }, { id: 'query', label: 'Open Console' }] : [{ id: 'query', label: 'New Query' }]),
      { id: 'refresh', label: 'Refresh' },
      { type: 'separator' },
      ...(p.source === 'saved' ? [{ id: 'edit', label: 'Edit Connection...' }, { id: 'remove', label: 'Remove Connection' }] : [{ id: 'save', label: 'Save Connection...' }]),
      { id: 'disconnect', label: 'Disconnect' },
    ]);
    if (choice === 'query') this.actions.newQuery({ connection: p.id });
    else if (choice === 'newKey') this.actions.newRedisKey(p);
    else if (choice === 'refresh') {
      if (p.type === 'redis') this.reloadRedis(p.id);
      this.service.invalidate(p.id);
    }
    else if (choice === 'edit') this.actions.editConnection(p);
    else if (choice === 'save') this.actions.saveDetected(p);
    else if (choice === 'remove') this.actions.removeConnection(p);
    else if (choice === 'disconnect') {
      await api.db.disconnect(p.id);
      this.expanded.delete(`p:${p.id}`);
      this.render();
    }
  }

  async databaseMenu(p, db) {
    const choice = await api.menu.context([{ id: 'query', label: 'New Query' }, { id: 'refresh', label: 'Refresh' }]);
    if (choice === 'query') this.actions.newQuery({ connection: p.id, database: db });
    else if (choice === 'refresh') this.service.invalidate(p.id, db);
  }

  async tableMenu(p, db, t) {
    const choice = await api.menu.context([
      { id: 'select', label: 'Select Top 1000' },
      { id: 'edit', label: 'Edit Data' },
      { id: 'schema', label: 'Show Schema' },
      { type: 'separator' },
      { id: 'query', label: 'New Query' },
      { id: 'copy', label: 'Copy Name' },
    ]);
    if (choice === 'select') this.actions.selectTop(p, db, t);
    else if (choice === 'edit') this.actions.editData(p, db, t);
    else if (choice === 'schema') this.actions.showSchema(p, db, t);
    else if (choice === 'query') this.actions.newQuery({ connection: p.id, database: db, sql: `SELECT * FROM ${tableLabel(t)}` });
    else if (choice === 'copy') this.actions.copy(tableLabel(t));
  }
}
