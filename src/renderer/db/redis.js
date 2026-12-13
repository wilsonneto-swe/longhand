// Redis keys in the editor area: a tab per key that shows and edits its value by data type
// (string, JSON, hash, list, set, sorted set, stream), its TTL, renaming and deleting it; and
// the form that adds a key. The magnifiers open a value, formatted (JSON as a foldable tree).
import { modal, closeModal, showJson, showRow, asJson, jsonTree } from './json.js';

export const TYPE_LABELS = { string: 'String', json: 'JSON', hash: 'Hash', list: 'List', set: 'Set', zset: 'Sorted Set', stream: 'Stream' };
export const TYPE_SHORT = { string: 'STR', json: 'JSON', hash: 'HASH', list: 'LIST', set: 'SET', zset: 'ZSET', stream: 'STRM' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, title, onClick, icon, className = 'http-button') {
  const b = el('button', className);
  if (icon) b.append(el('span', `codicon codicon-${icon}`));
  if (label) b.append(document.createTextNode(label));
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function iconAction(icon, title, run, name) {
  const b = el('button', `action codicon codicon-${icon}`);
  b.title = title;
  if (name) b.dataset.action = name;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    run();
  });
  return b;
}

/** The coloured badge of a key's type. */
export function typeBadge(type) {
  const badge = el('span', `redis-type type-${type}`, TYPE_SHORT[type] || String(type).slice(0, 4).toUpperCase());
  badge.title = TYPE_LABELS[type] || type;
  return badge;
}

export function formatTtl(seconds) {
  if (seconds == null) return 'No expiry';
  if (seconds < 60) return `${seconds}s`;
  const parts = [];
  for (const [unit, size] of [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ]) {
    if (seconds >= size) {
      parts.push(`${Math.floor(seconds / size)}${unit}`);
      seconds %= size;
    }
    if (parts.length === 2) break;
  }
  return parts.join(' ');
}

const preview = (value, max = 160) => {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const NOUNS = { hash: ['field', 'fields'], list: ['item', 'items'], set: ['member', 'members'], zset: ['member', 'members'], stream: ['entry', 'entries'] };

// The columns of each collection type: [name, entry → value, editable].
const COLUMNS = {
  hash: [
    ['Field', (e) => e.field, 'field'],
    ['Value', (e) => e.value, 'value'],
  ],
  list: [
    ['Index', (e) => e.index, null],
    ['Value', (e) => e.value, 'value'],
  ],
  set: [['Member', (e) => e.member, 'member']],
  zset: [
    ['Member', (e) => e.member, 'member'],
    ['Score', (e) => e.score, 'score'],
  ],
  stream: [
    ['ID', (e) => e.id, null],
    ['Fields', (e) => e.fields, null],
  ],
};

export class RedisPages {
  /** host: { editor, service, flash(text), copy(text), confirm(text, detail, button) → bool, prompt({title, prompt, value}) → string, changed() } */
  constructor(host) {
    this.host = host;
    this.pages = new Map(); // tab key → page
  }

  keyOf(profile, database, key) {
    return `redis-key:${profile.id}:${database}:${key}`;
  }

  /** Open a key in a tab (or show its tab). */
  async openKey(profile, database, key, { focus = true } = {}) {
    const tabKey = this.keyOf(profile, database, key);
    let page = this.pages.get(tabKey);
    if (!page || !this.host.editor.tabs.some((t) => t.key === tabKey)) {
      page = { profile, database, key, dom: el('div', 'db-page redis-page'), data: null, editing: null, filter: '' };
      this.pages.set(tabKey, page);
    }
    this.host.editor.openView({ key: tabKey, name: key, description: `${profile.name} · ${database}`, icon: 'key', dom: page.dom, meta: { redis: { connection: profile.id, database, key } }, focus });
    await this.load(page);
    return page;
  }

  async load(page, { more = false } = {}) {
    const { profile, database, key } = page;
    try {
      const offset = more ? page.data.entries.length : 0;
      const data = await this.host.service.redisRead(profile.id, database, key, { offset, limit: 500, ...(page.filter && page.data?.type === 'hash' ? { match: page.filter } : {}) });
      if (more) data.entries = [...page.data.entries, ...data.entries];
      page.data = data;
      page.error = null;
    } catch (err) {
      page.error = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
    this.render(page);
    return page.data;
  }

  render(page) {
    const { profile, database, key, data } = page;
    const dom = page.dom;
    dom.replaceChildren();
    const head = el('div', 'redis-head');
    const title = el('div', 'redis-title');
    if (data) title.append(typeBadge(data.type));
    title.append(el('span', 'redis-key-name', key));
    const acts = el('div', 'redis-actions');
    acts.append(
      iconAction('refresh', 'Refresh', () => this.load(page), 'refresh'),
      iconAction('copy', 'Copy the Key Name', () => this.host.copy(key), 'copyName'),
      iconAction('edit', 'Rename...', () => this.rename(page), 'rename'),
      iconAction('trash', 'Delete Key...', () => this.remove(page), 'delete')
    );
    head.append(title, acts);
    dom.append(head);
    if (page.error) {
      dom.append(el('div', 'redis-error', page.error));
      return;
    }
    if (!data) {
      dom.append(el('div', 'redis-loading', 'Loading...'));
      return;
    }
    const meta = el('div', 'redis-meta');
    const ttl = el('button', `redis-ttl${data.ttl == null ? '' : ' expiring'}`);
    ttl.append(el('span', 'codicon codicon-watch'), document.createTextNode(data.ttl == null ? 'No expiry' : `Expires in ${formatTtl(data.ttl)}`));
    ttl.title = 'Set or remove the expiry (TTL)';
    ttl.addEventListener('click', () => this.setTtl(page));
    meta.append(ttl);
    const nouns = NOUNS[data.type];
    const size = data.type === 'string' ? `${data.size} byte${data.size === 1 ? '' : 's'}` : nouns && data.size != null ? `${data.size} ${nouns[data.size === 1 ? 0 : 1]}` : '';
    if (size) meta.append(el('span', 'redis-meta-item', size));
    meta.append(el('span', 'redis-meta-item', `${profile.name} · ${database}`));
    dom.append(meta);

    if (data.unsupported) {
      dom.append(el('div', 'redis-note', data.note));
      return;
    }
    if (data.type === 'string' || data.type === 'json') this.renderScalar(page);
    else this.renderCollection(page);
    // The field being edited takes the focus now, not a frame later: keys typed right away land in it.
    const field = dom.querySelector('[data-autofocus]');
    if (field) {
      field.focus();
      if (field.dataset.autofocus === 'select') field.select();
    }
  }

  // --- strings and JSON documents ----------------------------------------------------------

  renderScalar(page) {
    const { data } = page;
    const json = data.type === 'json' ? data.value : asJson(data.value);
    const toolbar = el('div', 'db-page-actions');
    const body = el('div', 'redis-value');
    if (page.editing === 'value') {
      const area = el('textarea', 'redis-editor');
      area.value = data.type === 'json' ? JSON.stringify(data.value, null, 2) : json !== undefined ? JSON.stringify(json, null, 2) : String(data.value ?? '');
      area.spellcheck = false;
      const save = async () => {
        try {
          if (data.type === 'json') await this.write(page, 'json.set', { value: area.value });
          else await this.write(page, 'set', { value: json !== undefined && /^\s*[[{]/.test(area.value) ? JSON.stringify(JSON.parse(area.value)) : area.value });
          page.editing = null;
          await this.load(page);
        } catch (err) {
          this.fail(page, err);
        }
      };
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          save();
        } else if (e.key === 'Escape') {
          page.editing = null;
          this.render(page);
        }
      });
      toolbar.append(button('Save', 'Write the value (⌘↵)', save, 'save', 'button redis-save'), button('Cancel', 'Leave it as it is (Esc)', () => ((page.editing = null), this.render(page)), 'close'));
      area.dataset.autofocus = 'focus';
      body.append(area);
      page.dom.append(toolbar, body);
      return;
    }
    toolbar.append(button('Edit', 'Change the value', () => ((page.editing = 'value'), this.render(page)), 'edit'));
    if (json !== undefined) {
      const tree = jsonTree(json, { openDepth: 3 });
      toolbar.append(
        button('Expand All', 'Open every level', () => tree.expandAll(), 'expand-all'),
        button('Collapse All', 'Fold every level', () => tree.collapseAll(), 'collapse-all'),
        button('Copy', 'Copy the JSON', () => this.host.copy(JSON.stringify(json, null, 2)), 'copy')
      );
      body.append(tree);
    } else {
      toolbar.append(button('Copy', 'Copy the value', () => this.host.copy(String(data.value ?? '')), 'copy'));
      body.append(el('pre', 'redis-string', String(data.value ?? '')));
    }
    if (data.truncated) body.append(el('div', 'redis-note', `Showing the first ${data.value.length} of ${data.size} bytes.`));
    page.dom.append(toolbar, body);
  }

  // --- hashes, lists, sets, sorted sets, streams -------------------------------------------

  renderCollection(page) {
    const { data } = page;
    const toolbar = el('div', 'db-page-actions');
    const addLabel = { hash: 'Add Field', list: 'Add Item', set: 'Add Member', zset: 'Add Member', stream: 'Add Entry' }[data.type];
    toolbar.append(button(addLabel, `${addLabel} to ${page.key}`, () => ((page.editing = 'new'), this.render(page)), 'add'));
    if (data.type === 'hash') {
      const filter = el('input', 'redis-filter');
      filter.placeholder = 'Filter fields (glob, e.g. name*)';
      filter.value = page.filter;
      filter.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          page.filter = filter.value.trim();
          this.load(page);
        }
      });
      toolbar.append(filter);
    }
    const shown = data.entries.length;
    toolbar.append(el('span', 'db-edit-status', `${shown}${data.size > shown ? ` of ${data.size}` : ''} shown`));
    page.dom.append(toolbar);

    const table = el('table', 'db-table redis-table');
    const columns = COLUMNS[data.type];
    const head = el('tr');
    head.append(el('th', 'db-rownum', ''));
    for (const [name] of columns) head.append(el('th', null, name));
    head.append(el('th', 'redis-row-actions-head', ''));
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    if (page.editing === 'new') tbody.append(this.newRow(page, columns));
    data.entries.forEach((entry, i) => tbody.append(this.entryRow(page, entry, i, columns)));
    table.append(thead, tbody);
    const grid = el('div', 'db-grid redis-grid');
    grid.append(table);
    page.dom.append(grid);
    if (data.more) {
      const more = button('Load More', 'Read the next entries', () => this.load(page, { more: true }), 'chevron-down');
      more.classList.add('redis-more');
      page.dom.append(more);
    }
    if (!data.entries.length && page.editing !== 'new') page.dom.append(el('div', 'redis-note', page.filter ? 'No fields match.' : 'Empty.'));
  }

  entryRow(page, entry, i, columns) {
    const { data } = page;
    const tr = el('tr');
    tr.dataset.row = String(i);
    const num = el('td', 'db-rownum');
    num.append(el('span', 'db-rownum-text', String((data.offset || 0) + i + 1)));
    const magnifier = el('button', 'db-cell-button codicon codicon-search');
    magnifier.title = 'Show this entry';
    magnifier.addEventListener('click', () => this.showEntry(page, i));
    num.append(magnifier);
    tr.append(num);
    columns.forEach(([name, get, editable], col) => {
      const value = get(entry);
      const td = el('td');
      td.dataset.col = String(col);
      td.dataset.column = name.toLowerCase();
      if (page.editing === `${i}:${col}`) {
        td.classList.add('editing');
        const input = el(String(value ?? '').length > 60 || /\n/.test(String(value ?? '')) ? 'textarea' : 'input', 'db-cell-input');
        input.value = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
        const finish = async (commit) => {
          if (!commit || input.value === String(value ?? '')) {
            page.editing = null;
            return this.render(page);
          }
          try {
            await this.saveCell(page, entry, editable, input.value);
            page.editing = null;
            await this.load(page);
          } catch (err) {
            this.fail(page, err);
          }
        };
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') finish(false);
        });
        input.addEventListener('blur', () => page.editing === `${i}:${col}` && finish(true));
        input.dataset.autofocus = 'select';
        td.append(input);
      } else {
        const json = typeof value === 'object' && value !== null ? value : asJson(value);
        if (json !== undefined) {
          td.classList.add('json');
          const b = el('button', 'db-cell-button codicon codicon-json');
          b.title = 'Show this JSON';
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            showJson({ title: `${page.key} · ${name.toLowerCase()} ${i + 1}`, subtitle: `${page.profile.name} · ${page.database}`, value: json, copy: (t) => this.host.copy(t) });
          });
          td.append(b);
        }
        td.append(document.createTextNode(preview(value)));
        if (typeof value === 'number') td.classList.add('number');
        if (editable) td.addEventListener('dblclick', () => ((page.editing = `${i}:${col}`), this.render(page)));
      }
      tr.append(td);
    });
    const acts = el('td', 'redis-row-actions');
    acts.append(iconAction('trash', 'Remove', () => this.removeEntry(page, entry), 'remove'));
    tr.append(acts);
    return tr;
  }

  newRow(page, columns) {
    const { data } = page;
    const tr = el('tr', 'inserted');
    tr.append(el('td', 'db-rownum', '+'));
    const inputs = {};
    const fields = {
      hash: [
        ['field', 'Field'],
        ['value', 'Value'],
      ],
      list: [['value', 'Value (added at the end; ⇧ for the start)']],
      set: [['member', 'Member']],
      zset: [
        ['member', 'Member'],
        ['score', 'Score'],
      ],
      stream: [['fields', '{"field": "value", ...}']],
    }[data.type];
    const cells = data.type === 'list' ? [null, fields[0]] : data.type === 'stream' ? [null, fields[0]] : fields;
    for (const spec of cells) {
      const td = el('td', 'editing');
      if (spec) {
        const input = el('input', 'db-cell-input');
        input.placeholder = spec[1];
        input.dataset.field = spec[0];
        inputs[spec[0]] = input;
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            save(e.shiftKey);
          } else if (e.key === 'Escape') {
            page.editing = null;
            this.render(page);
          }
        });
        td.append(input);
      }
      tr.append(td);
    }
    while (tr.children.length < columns.length + 1) tr.append(el('td'));
    const acts = el('td', 'redis-row-actions visible');
    const save = async (atStart = false) => {
      const v = (name) => inputs[name]?.value ?? '';
      try {
        if (data.type === 'hash') await this.write(page, 'hset', { field: v('field'), value: v('value') });
        else if (data.type === 'list') await this.write(page, atStart ? 'lpush' : 'rpush', { value: v('value') });
        else if (data.type === 'set') await this.write(page, 'sadd', { member: v('member') });
        else if (data.type === 'zset') await this.write(page, 'zadd', { member: v('member'), score: Number(v('score')) || 0 });
        else if (data.type === 'stream') await this.write(page, 'xadd', { fields: JSON.parse(v('fields') || '{}') });
        page.editing = null;
        await this.load(page);
      } catch (err) {
        this.fail(page, err);
      }
    };
    acts.append(iconAction('check', 'Add (Enter)', () => save(false), 'save'), iconAction('close', 'Cancel (Esc)', () => ((page.editing = null), this.render(page)), 'cancel'));
    tr.append(acts);
    const first = Object.values(inputs)[0];
    if (first) first.dataset.autofocus = 'focus';
    return tr;
  }

  async saveCell(page, entry, editable, text) {
    const t = page.data.type;
    if (t === 'hash') return editable === 'field' ? this.write(page, 'hset', { field: text, oldField: entry.field, value: entry.value }) : this.write(page, 'hset', { field: entry.field, value: text });
    if (t === 'list') return this.write(page, 'lset', { index: entry.index, value: text });
    if (t === 'set') return this.write(page, 'sadd', { member: text, oldMember: entry.member });
    if (t === 'zset') return editable === 'score' ? this.write(page, 'zadd', { member: entry.member, score: Number(text) }) : this.write(page, 'zadd', { member: text, oldMember: entry.member, score: entry.score });
    return null;
  }

  async removeEntry(page, entry) {
    const t = page.data.type;
    const what = t === 'hash' ? `the field "${entry.field}"` : t === 'list' ? `item ${entry.index}` : t === 'stream' ? `entry ${entry.id}` : `"${entry.member}"`;
    if (!(await this.host.confirm(`Remove ${what} from ${page.key}?`, 'This changes the database at once.', 'Remove'))) return;
    try {
      if (t === 'hash') await this.write(page, 'hdel', { field: entry.field });
      else if (t === 'list') await this.write(page, 'lremAt', { index: entry.index });
      else if (t === 'set') await this.write(page, 'srem', { member: entry.member });
      else if (t === 'zset') await this.write(page, 'zrem', { member: entry.member });
      else if (t === 'stream') await this.write(page, 'xdel', { id: entry.id });
      await this.load(page);
    } catch (err) {
      this.fail(page, err);
    }
  }

  /** The magnifier of an entry: all of it, its JSON as a tree. */
  showEntry(page, i) {
    const { data } = page;
    const entry = data.entries[i];
    const columns = COLUMNS[data.type];
    const row = columns.map(([, get]) => get(entry));
    showRow({ title: `${page.key} · ${(data.offset || 0) + i + 1}`, subtitle: `${TYPE_LABELS[data.type]} · ${page.profile.name} · ${page.database}`, columns: columns.map(([name]) => ({ name: name.toLowerCase(), type: '' })), row, copy: (t) => this.host.copy(t) });
    return { entry };
  }

  // --- the key itself -----------------------------------------------------------------------

  async write(page, op, args) {
    return this.host.service.redisWrite(page.profile.id, page.database, page.key, op, args);
  }

  fail(page, err) {
    page.error = null;
    const text = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    this.host.flash(text);
    const note = el('div', 'redis-error', text);
    page.dom.querySelector('.redis-error')?.remove();
    page.dom.querySelector('.redis-meta')?.after(note);
  }

  async setTtl(page) {
    const current = page.data?.ttl;
    const value = await this.host.prompt({ title: `Expiry of ${page.key}`, prompt: 'Seconds until it expires (empty: never)', value: current == null ? '' : String(current) });
    if (value === null || value === undefined) return;
    const seconds = Number(String(value).trim() || 0);
    if (!Number.isFinite(seconds) || seconds < 0) return this.host.flash('Give a number of seconds');
    await this.write(page, 'expire', { ttl: Math.round(seconds) }).catch((err) => this.fail(page, err));
    await this.load(page);
  }

  async rename(page) {
    const value = await this.host.prompt({ title: `Rename ${page.key}`, prompt: 'The new name of the key', value: page.key });
    if (!value || value === page.key) return;
    try {
      await this.write(page, 'rename', { newKey: value });
      const tab = this.host.editor.tabs.find((t) => t.key === this.keyOf(page.profile, page.database, page.key));
      if (tab) this.host.editor.remove(tab);
      this.pages.delete(this.keyOf(page.profile, page.database, page.key));
      await this.openKey(page.profile, page.database, value);
    } catch (err) {
      this.fail(page, err);
    }
  }

  async remove(page) {
    if (!(await this.host.confirm(`Delete the key ${page.key}?`, `From ${page.profile.name} · ${page.database}. This can't be undone.`, 'Delete Key'))) return;
    try {
      await this.write(page, 'del', {});
      const tab = this.host.editor.tabs.find((t) => t.key === this.keyOf(page.profile, page.database, page.key));
      if (tab) this.host.editor.remove(tab);
      this.pages.delete(this.keyOf(page.profile, page.database, page.key));
      this.host.flash(`Deleted ${page.key}`);
    } catch (err) {
      this.fail(page, err);
    }
  }

  closed(tab) {
    if (tab?.key?.startsWith('redis-key:')) this.pages.delete(tab.key);
  }

  /** For agents: point at an entry (0-based) of an open key, opening its magnifier. */
  reveal(page, { row, field, member }) {
    const entries = page.data?.entries || [];
    let i = row;
    if (field != null) i = entries.findIndex((e) => e.field === field);
    else if (member != null) i = entries.findIndex((e) => e.member === member);
    if (i == null) return null;
    if (i < 0 || i >= entries.length) throw new Error(entries.length ? `No such entry in ${page.key} (0-${entries.length - 1}).` : `${page.key} has no entries.`);
    page.dom.querySelectorAll('tr.highlight').forEach((r) => r.classList.remove('highlight'));
    const tr = page.dom.querySelector(`tbody tr[data-row="${i}"]`);
    tr?.classList.add('highlight');
    tr?.scrollIntoView({ block: 'center' });
    this.showEntry(page, i);
    return { row: i, entry: entries[i] };
  }

  // --- adding a key -------------------------------------------------------------------------

  /** The form of a new key; resolves with the key's name once created. */
  newKey(profile, database, { prefix = '' } = {}) {
    return new Promise((resolve) => {
      const form = el('div', 'redis-form');
      const state = { type: 'string', key: prefix, ttl: '', value: '', entries: '' };
      const render = () => {
        form.replaceChildren();
        const types = el('div', 'db-engines');
        for (const type of Object.keys(TYPE_LABELS)) {
          const b = el('button', `db-engine ${state.type === type ? 'active' : ''}`, TYPE_LABELS[type]);
          b.dataset.type = type;
          b.addEventListener('click', () => {
            state.type = type;
            render();
          });
          types.append(b);
        }
        const field = (label, name, { textarea = false, placeholder = '', hint } = {}) => {
          const wrap = el('label', 'db-field');
          wrap.append(el('span', 'db-field-label', label));
          const input = el(textarea ? 'textarea' : 'input', textarea ? 'redis-editor small' : '');
          input.name = name;
          input.placeholder = placeholder;
          input.value = state[name];
          input.spellcheck = false;
          input.addEventListener('input', () => (state[name] = input.value));
          wrap.append(input);
          if (hint) wrap.append(el('span', 'db-field-hint', hint));
          return wrap;
        };
        const valueHelp = {
          string: ['Value', 'value', 'Text, or JSON'],
          json: ['JSON document', 'value', '{"name": "Ada"} (needs the JSON module on the server)'],
          hash: ['Fields', 'entries', 'One per line: field=value'],
          list: ['Items', 'entries', 'One per line, in order'],
          set: ['Members', 'entries', 'One per line'],
          zset: ['Members', 'entries', 'One per line: score member'],
          stream: ['First entry', 'value', '{"field": "value"}'],
        }[state.type];
        form.append(types, field('Key', 'key', { placeholder: 'user:1001' }), field(valueHelp[0], valueHelp[1], { textarea: true, placeholder: valueHelp[2] }), field('Expires in (seconds)', 'ttl', { placeholder: 'Empty: never' }));
        const error = el('div', 'db-form-result error');
        form.append(error);
        form.querySelector('input[name="key"]')?.focus();
        form._error = error;
      };
      render();
      const create = async () => {
        const key = state.key.trim();
        const lines = state.entries.split(/\r?\n/).filter((l) => l.trim());
        const args = { type: state.type, ...(Number(state.ttl) > 0 ? { ttl: Number(state.ttl) } : {}) };
        try {
          if (!key) throw new Error('Give the key a name.');
          if (state.type === 'string') args.value = state.value;
          else if (state.type === 'json') args.value = JSON.stringify(JSON.parse(state.value || '{}'));
          else if (state.type === 'stream') args.fields = JSON.parse(state.value || '{}');
          else if (state.type === 'hash')
            args.entries = lines.map((l) => {
              const i = l.indexOf('=');
              if (i < 1) throw new Error(`"${l}": write field=value.`);
              return { field: l.slice(0, i).trim(), value: l.slice(i + 1) };
            });
          else if (state.type === 'zset')
            args.entries = lines.map((l) => {
              const m = /^\s*(-?[\d.eE+]+|[+-]inf)\s+(.+)$/.exec(l);
              if (!m) throw new Error(`"${l}": write the score, a space, then the member.`);
              return { score: Number(m[1]), member: m[2] };
            });
          else args.values = lines;
          if (['hash', 'list', 'set', 'zset'].includes(state.type) && !lines.length) throw new Error('Add at least one line.');
          await this.host.service.redisWrite(profile.id, database, key, 'create', args);
          closeModal();
          resolve(key);
          await this.openKey(profile, database, key);
        } catch (err) {
          form._error.textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        }
      };
      modal({
        title: 'New Key',
        subtitle: `${profile.name} · ${database}`,
        body: form,
        actions: [
          { label: 'Create', icon: 'check', run: create },
          { label: 'Cancel', icon: 'close', run: () => (closeModal(), resolve(null)) },
        ],
      });
    });
  }
}
