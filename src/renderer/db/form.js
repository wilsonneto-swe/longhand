// The connection form, an editor tab: pick the engine, paste a connection string (it fills
// the fields) or type them, test, save. Saved connections are encrypted in Longhand's own
// folder (src/main/services/db.js), never in the project.
const api = window.longhand;

const DEFAULT_PORTS = { postgres: 5432, mssql: 1433, redis: 6379 };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** postgres://user:pass@host:5432/db?sslmode=require, Server=host,1433;Database=...;..., or a file path. */
export function parseConnectionString(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/^postgres(ql)?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return {
        type: 'postgres',
        host: decodeURIComponent(u.hostname),
        port: u.port ? Number(u.port) : 5432,
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: decodeURIComponent(u.pathname.replace(/^\//, '')),
        ssl: /require|verify/i.test(u.searchParams.get('sslmode') || '') || u.searchParams.get('ssl') === 'true',
      };
    } catch {
      return null;
    }
  }
  if (/^rediss?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return {
        type: 'redis',
        host: decodeURIComponent(u.hostname),
        port: u.port ? Number(u.port) : 6379,
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: u.pathname.replace(/^\//, '') || '0',
        tls: /^rediss:/i.test(s),
      };
    } catch {
      return null;
    }
  }
  if (/^(sqlserver|mssql):\/\//i.test(s)) {
    try {
      const u = new URL(s.replace(/^(sqlserver|mssql):/i, 'http:'));
      return { type: 'mssql', host: u.hostname, port: u.port ? Number(u.port) : 1433, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.replace(/^\//, '')) };
    } catch {
      return null;
    }
  }
  if (/(^|;)\s*(server|data source)\s*=/i.test(s)) {
    const parts = {};
    for (const piece of s.split(';')) {
      const i = piece.indexOf('=');
      if (i > 0) parts[piece.slice(0, i).trim().toLowerCase()] = piece.slice(i + 1).trim();
    }
    const server = (parts.server || parts['data source'] || '').replace(/^tcp:/i, '');
    const [host, port] = server.split(',');
    return {
      type: 'mssql',
      host: host || '',
      port: Number(port) || 1433,
      user: parts['user id'] || parts.uid || parts.user || '',
      password: parts.password || parts.pwd || '',
      database: parts.database || parts['initial catalog'] || '',
      encrypt: /^(true|yes|mandatory|strict)$/i.test(parts.encrypt || ''),
      trustServerCertificate: !/^(false|no)$/i.test(parts.trustservercertificate || 'true'),
    };
  }
  if (/^sqlite:/i.test(s) || /\.(db|sqlite3?|db3)$/i.test(s)) return { type: 'sqlite', file: s.replace(/^sqlite:(\/\/)?/i, '') };
  return null;
}

export class ConnectionForm {
  /** host: { editor, service, flash(text) } */
  constructor(host) {
    this.host = host;
  }

  /** Open the form, for a new connection or to edit one (a detected one is saved as new). */
  async open(profile = null) {
    const full = profile ? await api.db.profile(profile.id) : null;
    const state = {
      id: full?.source === 'saved' ? full.id : undefined,
      // Saving a detected connection keeps where it came from: it then shows once, as saved.
      origin: full && full.source !== 'saved' ? full.id : full?.origin,
      type: full?.type || 'postgres',
      name: full?.name || '',
      host: full?.host || 'localhost',
      port: full?.port || '',
      user: full?.user || '',
      password: full?.password || '',
      database: full?.database || '',
      ssl: !!full?.ssl,
      encrypt: !!full?.encrypt,
      trustServerCertificate: full ? full.trustServerCertificate !== false : true,
      tls: !!full?.tls,
      file: full?.file || '',
    };
    const dom = el('div', 'db-page db-form');
    const key = `db-form:${state.id || profile?.id || 'new'}`;
    const render = () => this.render(dom, state, key);
    render();
    this.host.editor.openView({ key, name: state.id ? `Edit ${state.name}` : profile ? `Save ${profile.name}` : 'New Connection', icon: 'database', dom, focus: true });
    requestAnimationFrame(() => dom.querySelector('input[name="connectionString"]')?.focus());
  }

  render(dom, state, key) {
    dom.replaceChildren();
    dom.append(el('div', 'db-page-title', state.id ? 'Edit Connection' : 'New Connection'));
    dom.append(el('div', 'db-page-subtitle', 'Saved encrypted in Longhand’s own folder, not in the project.'));
    const engines = el('div', 'db-engines');
    for (const [type, label] of [
      ['postgres', 'PostgreSQL'],
      ['mssql', 'SQL Server'],
      ['sqlite', 'SQLite'],
      ['redis', 'Redis'],
    ]) {
      const b = el('button', `db-engine ${state.type === type ? 'active' : ''}`, label);
      b.dataset.engine = type;
      b.addEventListener('click', () => {
        state.type = type;
        if (type !== 'sqlite' && (!state.port || Object.values(DEFAULT_PORTS).includes(Number(state.port)))) state.port = DEFAULT_PORTS[type];
        this.render(dom, state, key);
      });
      engines.append(b);
    }
    dom.append(engines);
    const field = (label, name, { type = 'text', placeholder = '', hint } = {}) => {
      const wrap = el('label', 'db-field');
      wrap.append(el('span', 'db-field-label', label));
      const input = el('input');
      input.type = type;
      input.name = name;
      input.placeholder = placeholder;
      input.spellcheck = false;
      input.value = state[name] ?? '';
      input.addEventListener('input', () => (state[name] = input.value));
      wrap.append(input);
      if (hint) wrap.append(el('span', 'db-field-hint', hint));
      return { wrap, input };
    };
    const check = (label, name) => {
      const wrap = el('label', 'db-check');
      const input = el('input');
      input.type = 'checkbox';
      input.name = name;
      input.checked = !!state[name];
      input.addEventListener('change', () => (state[name] = input.checked));
      wrap.append(input, el('span', null, label));
      return wrap;
    };
    const examples = { sqlite: '/path/to/database.db', mssql: 'Server=localhost,1433;Database=app;User Id=sa;Password=...', redis: 'redis://:password@localhost:6379/0', postgres: 'postgres://user:password@localhost:5432/app' };
    const cs = field('Connection string', 'connectionString', { placeholder: examples[state.type], hint: 'Optional: paste one to fill in the fields.' });
    cs.input.value = '';
    const applyConnectionString = () => {
      const parsed = parseConnectionString(cs.input.value);
      if (!parsed || !cs.input.isConnected) return;
      Object.assign(state, parsed);
      if (!state.name) state.name = parsed.type === 'sqlite' ? parsed.file.split(/[\\/]/).pop() : `${parsed.database || parsed.host}`;
      this.render(dom, state, key);
    };
    cs.input.addEventListener('change', applyConnectionString);
    cs.input.addEventListener('paste', () => setTimeout(applyConnectionString));
    dom.append(cs.wrap, field('Name', 'name', { placeholder: 'A name for this connection' }).wrap);
    if (state.type === 'sqlite') {
      const file = field('File', 'file', { placeholder: '/path/to/database.db' });
      const browse = el('button', 'http-button', 'Browse...');
      browse.addEventListener('click', async (e) => {
        e.preventDefault();
        const picked = await api.db.pickFile();
        if (picked) {
          state.file = picked;
          if (!state.name) state.name = picked.split(/[\\/]/).pop();
          this.render(dom, state, key);
        }
      });
      file.wrap.append(browse);
      dom.append(file.wrap);
    } else {
      const grid = el('div', 'db-field-row');
      grid.append(field('Host', 'host', { placeholder: 'localhost' }).wrap, field('Port', 'port', { placeholder: String(DEFAULT_PORTS[state.type]) }).wrap);
      dom.append(grid);
      const auth = el('div', 'db-field-row');
      auth.append(field('User', 'user', { placeholder: { mssql: 'sa', redis: 'Optional (ACL user)' }[state.type] || 'postgres' }).wrap, field('Password', 'password', { type: 'password' }).wrap);
      dom.append(auth, field('Database', 'database', { placeholder: state.type === 'redis' ? '0 (the database number)' : 'Optional: all databases are listed' }).wrap);
      if (state.type === 'postgres') dom.append(check('Use SSL', 'ssl'));
      else if (state.type === 'redis') dom.append(check('Use TLS', 'tls'));
      else dom.append(check('Encrypt', 'encrypt'), check('Trust server certificate', 'trustServerCertificate'));
    }
    const result = el('div', 'db-form-result');
    const actions = el('div', 'db-page-actions');
    const test = el('button', 'http-button', 'Test Connection');
    test.addEventListener('click', async () => {
      result.className = 'db-form-result';
      result.textContent = 'Connecting...';
      try {
        const res = await api.db.test(this.payload(state));
        result.classList.add('ok');
        result.textContent = `Connected · ${res.databases.length} database${res.databases.length === 1 ? '' : 's'}: ${res.databases.slice(0, 8).join(', ')}${res.databases.length > 8 ? '…' : ''}`;
      } catch (err) {
        result.classList.add('error');
        result.textContent = cleanError(err);
      }
    });
    const save = el('button', 'button db-save', 'Save');
    save.addEventListener('click', async () => {
      try {
        const saved = await api.db.save(this.payload(state));
        await this.host.service.reload();
        this.host.flash(`Saved the connection "${saved.name}"`);
        const tab = this.host.editor.tabs.find((t) => t.key === key);
        if (tab) this.host.editor.remove(tab);
      } catch (err) {
        result.className = 'db-form-result error';
        result.textContent = cleanError(err);
      }
    });
    actions.append(save, test);
    dom.append(actions, result);
  }

  payload(state) {
    const base = { id: state.id, ...(state.origin ? { origin: state.origin } : {}), type: state.type, name: state.name.trim() };
    if (state.type === 'sqlite') return { ...base, file: state.file.trim() };
    return { ...base, host: state.host.trim(), port: Number(state.port) || DEFAULT_PORTS[state.type], user: state.user.trim(), password: state.password, database: String(state.database).trim(), ssl: state.ssl, encrypt: state.encrypt, trustServerCertificate: state.trustServerCertificate, tls: state.tls };
  }
}

/** Errors from IPC come prefixed with "Error invoking remote method ...": keep the message. */
export const cleanError = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
