// Databases in the workbench: the connection profiles (saved ones and those detected in the
// open folder) and cached lists of databases, tables and table schemas. Queries and edits go
// to the main process (src/main/services/db.js).
const api = window.longhand;

export const ENGINE_LABELS = { postgres: 'PostgreSQL', mssql: 'SQL Server', sqlite: 'SQLite', redis: 'Redis' };
export const DEFAULT_SCHEMA = { postgres: 'public', mssql: 'dbo', sqlite: null, redis: null };

/** "schema.table" or "table" -> { schema, name }. */
export function parseTable(ref) {
  if (ref && typeof ref === 'object') return { schema: ref.schema ?? null, name: ref.name };
  const text = String(ref || '').trim();
  const m = /^(?:\[?"?([^\]".]+)"?\]?\.)?\[?"?([^\]"]+)"?\]?$/.exec(text);
  return m ? { schema: m[1] || null, name: m[2] } : { schema: null, name: text };
}

export const tableLabel = (table) => (table.schema ? `${table.schema}.${table.name}` : table.name);

export class DbService {
  constructor() {
    this.profiles = [];
    this.cache = new Map(); // key -> Promise
    this.listeners = new Map();
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
    return () => this.listeners.get(event)?.delete(listener);
  }

  emit(event, value) {
    this.listeners.get(event)?.forEach((l) => l(value));
  }

  /** The open folder changed: detect its databases again. */
  async load(root) {
    this.profiles = await api.db.setRoot(root || null);
    this.cache.clear();
    this.emit('profiles', this.profiles);
    return this.profiles;
  }

  async reload() {
    this.profiles = await api.db.profiles();
    this.emit('profiles', this.profiles);
    return this.profiles;
  }

  /** A profile by id or name. */
  profile(ref) {
    const text = String(ref ?? '');
    return this.profiles.find((p) => p.id === text) || this.profiles.find((p) => p.name === text) || this.profiles.find((p) => p.name.toLowerCase() === text.toLowerCase()) || null;
  }

  require(ref) {
    const p = this.profile(ref);
    if (!p) throw new Error(`No database connection "${ref}". Connections: ${this.profiles.map((x) => x.name).join(', ') || 'none'}.`);
    return p;
  }

  cached(key, load) {
    if (!this.cache.has(key)) {
      const promise = load();
      this.cache.set(key, promise);
      promise.catch(() => this.cache.delete(key));
    }
    return this.cache.get(key);
  }

  /** Forget the cached lists of a connection (or of one of its databases); the view reloads them. */
  invalidate(profileId, database) {
    const prefix = database === undefined ? `${profileId}\0` : `${profileId}\0${database}\0`;
    for (const key of [...this.cache.keys()]) if (key.startsWith(prefix)) this.cache.delete(key);
    this.emit('invalidate', { profileId, database });
  }

  databases(profileId) {
    return this.cached(`${profileId}\0\0databases`, () => api.db.databases({ connection: profileId }));
  }

  tables(profileId, database) {
    return this.cached(`${profileId}\0${database}\0tables`, () => api.db.tables({ connection: profileId, database }));
  }

  describe(profileId, database, table) {
    return this.cached(`${profileId}\0${database}\0describe\0${tableLabel(table)}`, () => api.db.describe({ connection: profileId, database, table }));
  }

  /** The database a profile opens on: its only one, or the one it names. */
  async defaultDatabase(profileId) {
    const p = this.require(profileId);
    const dbs = await this.databases(p.id);
    if (dbs.length === 1) return dbs[0];
    if (p.database && dbs.includes(p.database)) return p.database;
    return dbs[0];
  }

  /** A table by "schema.name" or "name" in a database. */
  async findTable(profileId, database, ref) {
    const wanted = parseTable(ref);
    const tables = await this.tables(profileId, database);
    const match =
      tables.find((t) => t.name === wanted.name && (!wanted.schema || t.schema === wanted.schema)) ||
      tables.find((t) => t.name.toLowerCase() === wanted.name.toLowerCase() && (!wanted.schema || String(t.schema).toLowerCase() === wanted.schema.toLowerCase()));
    if (!match) throw new Error(`No table "${tableLabel(wanted)}" in ${database}. Tables: ${tables.slice(0, 40).map(tableLabel).join(', ')}${tables.length > 40 ? '…' : ''}.`);
    return { schema: match.schema, name: match.name, type: match.type };
  }

  /** Table and column names, for SQL completion. */
  async completionSchema(profileId, database) {
    const tables = await this.tables(profileId, database).catch(() => []);
    const schema = {};
    for (const t of tables.slice(0, 400)) schema[t.schema ? `${t.schema}.${t.name}` : t.name] = [];
    return schema;
  }

  async query(profileId, database, sql, maxRows) {
    try {
      return await api.db.query({ connection: profileId, database, sql, maxRows });
    } finally {
      // A query may have created, dropped or renamed tables (or databases): list them again.
      if (/\b(create|drop|alter|rename)\b/i.test(sql)) this.invalidate(profileId);
    }
  }

  async edit(profileId, database, table, changes) {
    const result = await api.db.edit({ connection: profileId, database, table, changes });
    return result;
  }

  /** The "Select Top" query of a table (ordered by orderBy columns, e.g. its primary key). */
  // --- Redis ---------------------------------------------------------------------------------

  /** The databases (db0..dbN) with their key counts, and the server. */
  redisKeyspace(profileId) {
    return this.cached(`${profileId}\0\0keyspace`, () => api.db.redis.keyspace({ connection: profileId }));
  }

  redisScan(profileId, database, options) {
    return api.db.redis.scan({ connection: profileId, database, ...options });
  }

  redisRead(profileId, database, key, options = {}) {
    return api.db.redis.read({ connection: profileId, database, key, ...options });
  }

  async redisWrite(profileId, database, key, op, args = {}) {
    const result = await api.db.redis.write({ connection: profileId, database, key, op, ...args });
    this.emit('redis:changed', { profileId, database, key, op });
    return result;
  }

  async redisCommand(profileId, database, text) {
    const result = await api.db.redis.command({ connection: profileId, database, text });
    // Commands may have added or removed keys: the view reads them again.
    this.invalidate(profileId);
    this.emit('redis:changed', { profileId, database: result.database });
    return result;
  }

  selectTop(profileId, table, rows = 1000, orderBy = null) {
    return api.db.selectTop({ connection: profileId, table, rows, orderBy });
  }
}
