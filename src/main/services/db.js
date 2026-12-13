// Databases (main process): connection profiles and the drivers for PostgreSQL (pg),
// SQL Server (mssql / tedious) and SQLite (node:sqlite, built into Node).
//
// Profiles come from two places:
//  - saved by the user: encrypted on disk in Longhand's own folder (userData), never in the
//    project: AES-256-GCM, with a random key that the OS keychain protects (safeStorage);
//  - detected in the open folder: the database services of its docker-compose file
//    (Postgres, SQL Server: host port, user, password from their environment) and the SQLite
//    files at its root.
const { app, ipcMain, safeStorage, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const YAML = require('yaml');

const DEFAULT_MAX_ROWS = 1000;
const ENGINES = { postgres: 'PostgreSQL', mssql: 'SQL Server', sqlite: 'SQLite', redis: 'Redis' };
const { RedisDriver, registerRedisHandlers } = require('./redis');

// --- encrypted storage ----------------------------------------------------------------------

const storeFile = () => path.join(app.getPath('userData'), 'databases.enc');
const keyFile = () => path.join(app.getPath('userData'), 'databases.key');
let cachedKey = null;

// Electron 45 deprecates the synchronous safeStorage calls in favour of async ones.
const keychain = {
  available: async () => (safeStorage.isAsyncEncryptionAvailable ? safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable()),
  encrypt: async (text) => (safeStorage.encryptStringAsync ? safeStorage.encryptStringAsync(text) : safeStorage.encryptString(text)),
  decrypt: async (buffer) => {
    if (!safeStorage.decryptStringAsync) return safeStorage.decryptString(buffer);
    const result = await safeStorage.decryptStringAsync(buffer);
    return typeof result === 'string' ? result : result.result;
  },
};

/** The data key: random, kept encrypted by the OS keychain (or, without one, owner-only). */
async function dataKey() {
  if (cachedKey) return cachedKey;
  const file = keyFile();
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file);
    const kind = raw.subarray(0, 4).toString('ascii');
    if (kind === 'OSK1') cachedKey = Buffer.from(await keychain.decrypt(raw.subarray(4)), 'base64');
    else if (kind === 'PLK1') cachedKey = raw.subarray(4);
    else throw new Error('The database key file is damaged.');
    return cachedKey;
  }
  const useKeychain = !process.env.LONGHAND_PLAIN_KEY && (await keychain.available());
  const key = crypto.randomBytes(32);
  const body = useKeychain ? Buffer.concat([Buffer.from('OSK1'), await keychain.encrypt(key.toString('base64'))]) : Buffer.concat([Buffer.from('PLK1'), key]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o600 });
  cachedKey = key;
  return cachedKey;
}

/**
 * The saved connections. strict (before a write): a store that exists but cannot be read
 * (a damaged file, the keychain refusing access) is an error, so a save never overwrites it.
 */
async function readSaved({ strict = false } = {}) {
  try {
    const raw = fs.readFileSync(storeFile());
    if (raw.subarray(0, 5).toString('ascii') !== 'LHDB1') return [];
    const iv = raw.subarray(5, 17);
    const tag = raw.subarray(17, 33);
    const decipher = crypto.createDecipheriv('aes-256-gcm', await dataKey(), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(raw.subarray(33)), decipher.final()]).toString('utf8');
    return JSON.parse(json);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    if (strict) throw new Error(`Could not read the saved connections (${err.message}); nothing was changed.`);
    console.warn('[db] could not read saved connections:', err.message);
    return [];
  }
}

async function writeSaved(list) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', await dataKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(list), 'utf8'), cipher.final()]);
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  fs.writeFileSync(storeFile(), Buffer.concat([Buffer.from('LHDB1'), iv, cipher.getAuthTag(), body]), { mode: 0o600 });
}

// --- detection in the open folder -------------------------------------------------------------

function parseDotenv(text) {
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    vars[m[1]] = value;
  }
  return vars;
}

/** docker compose variable interpolation: ${VAR}, ${VAR:-default}, ${VAR-default}, $VAR. */
function interpolate(value, vars) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\$\{([A-Za-z_]\w*)(?:(:?-)([^}]*))?\}/g, (_m, name, op, fallback) => {
      const v = vars[name];
      if (op === ':-') return v ? v : fallback;
      if (op === '-') return v !== undefined ? v : fallback;
      return v ?? '';
    })
    .replace(/\$([A-Za-z_]\w*)/g, (_m, name) => vars[name] ?? '')
    .replace(/\$\$/g, '$');
}

function serviceEnv(service, dir, vars) {
  const env = {};
  for (const file of [].concat(service.env_file || [])) {
    const p = typeof file === 'string' ? file : file?.path;
    try {
      Object.assign(env, parseDotenv(fs.readFileSync(path.resolve(dir, p), 'utf8')));
    } catch {
      /* missing env file */
    }
  }
  const environment = service.environment;
  if (Array.isArray(environment)) {
    for (const item of environment) {
      const [k, ...rest] = String(item).split('=');
      env[k] = rest.length ? rest.join('=') : vars[k] ?? '';
    }
  } else if (environment && typeof environment === 'object') {
    for (const [k, v] of Object.entries(environment)) env[k] = v == null ? vars[k] ?? '' : String(v);
  }
  for (const [k, v] of Object.entries(env)) env[k] = interpolate(v, vars);
  return env;
}

/** The host address of a container port: { host, port } (null when it is not published). */
function publishedPort(service, containerPort, vars) {
  for (const entry of [].concat(service.ports || [])) {
    if (entry && typeof entry === 'object') {
      if (Number(entry.target) === containerPort && entry.published) return { host: entry.host_ip && entry.host_ip !== '0.0.0.0' ? entry.host_ip : '127.0.0.1', port: Number(interpolate(String(entry.published), vars)) };
      continue;
    }
    const spec = interpolate(String(entry), vars).replace(/\/(tcp|udp)$/, '');
    const parts = spec.split(':');
    const target = Number(parts[parts.length - 1]);
    if (target !== containerPort || parts.length < 2) continue;
    const published = parts[parts.length - 2];
    const hostIp = parts.length > 2 ? parts.slice(0, -2).join(':') : '';
    if (/^\d+$/.test(published)) return { host: hostIp && hostIp !== '0.0.0.0' ? hostIp : '127.0.0.1', port: Number(published) };
  }
  return null;
}

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const SQLITE_EXT = /\.(db|sqlite|sqlite3|db3)$/i;

function detect(root) {
  if (!root) return [];
  const found = [];
  let vars = { ...process.env };
  try {
    vars = { ...vars, ...parseDotenv(fs.readFileSync(path.join(root, '.env'), 'utf8')) };
  } catch {
    /* no .env */
  }
  for (const name of COMPOSE_FILES) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    let doc;
    try {
      doc = YAML.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.warn(`[db] could not read ${name}: ${err.message}`);
      continue;
    }
    for (const [serviceName, service] of Object.entries(doc?.services || {})) {
      const image = String(interpolate(service?.image || '', vars)).toLowerCase();
      const env = serviceEnv(service || {}, root, vars);
      const id = `compose:${crypto.createHash('sha1').update(`${file}:${serviceName}`).digest('hex').slice(0, 12)}`;
      if (/(^|\/)(postgres|postgis|postgresql|timescaledb)[^/]*(:|$)/.test(image) || /postgres/.test(image)) {
        const address = publishedPort(service, 5432, vars);
        const user = env.POSTGRES_USER || env.POSTGRESQL_USERNAME || env.POSTGRESQL_USER || 'postgres';
        found.push({
          id,
          name: serviceName,
          type: 'postgres',
          host: address?.host || '127.0.0.1',
          port: address?.port || 5432,
          user,
          password: env.POSTGRES_PASSWORD || env.POSTGRESQL_PASSWORD || '',
          database: env.POSTGRES_DB || env.POSTGRESQL_DATABASE || user,
          source: 'compose',
          detail: `${name} · ${serviceName}${address ? '' : ' · port 5432 not published'}`,
        });
      } else if (/(^|\/)(redis|valkey|keydb)([-:@/]|$)|redis-stack|redislabs/.test(image)) {
        // Redis, Valkey, KeyDB: the password from --requirepass in the command, or the environment.
        const address = publishedPort(service, 6379, vars);
        const command = (Array.isArray(service?.command) ? service.command : [service?.command || '']).map((part) => String(interpolate(String(part), vars))).join(' ');
        const requirepass = /--requirepass\s+(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(command);
        found.push({
          id,
          name: serviceName,
          type: 'redis',
          host: address?.host || '127.0.0.1',
          port: address?.port || 6379,
          user: env.REDIS_USERNAME || '',
          password: requirepass ? requirepass[1] ?? requirepass[2] ?? requirepass[3] : env.REDIS_PASSWORD || env.VALKEY_PASSWORD || '',
          database: '0',
          source: 'compose',
          detail: `${name} · ${serviceName}${address ? '' : ' · port 6379 not published'}`,
        });
      } else if (/mssql|azure-sql-edge|sqlserver/.test(image)) {
        const address = publishedPort(service, 1433, vars);
        found.push({
          id,
          name: serviceName,
          type: 'mssql',
          host: address?.host || '127.0.0.1',
          port: address?.port || 1433,
          user: 'sa',
          password: env.MSSQL_SA_PASSWORD || env.SA_PASSWORD || '',
          database: env.MSSQL_DB || '',
          trustServerCertificate: true,
          source: 'compose',
          detail: `${name} · ${serviceName}${address ? '' : ' · port 1433 not published'}`,
        });
      }
    }
    break; // like docker compose, the first file found wins
  }
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    /* unreadable */
  }
  for (const entry of entries) {
    if (!entry.isFile() || !SQLITE_EXT.test(entry.name)) continue;
    const file = path.join(root, entry.name);
    try {
      const fd = fs.openSync(file, 'r');
      const header = Buffer.alloc(16);
      fs.readSync(fd, header, 0, 16, 0);
      fs.closeSync(fd);
      if (header.toString('latin1') !== 'SQLite format 3\u0000') continue;
    } catch {
      continue;
    }
    found.push({ id: `sqlite:${file}`, name: entry.name, type: 'sqlite', file, source: 'sqlite-file', detail: 'SQLite file in the folder' });
  }
  return found;
}

// --- profiles ------------------------------------------------------------------------------------

let folderRoot = null;
const profiles = async () => {
  const saved = (await readSaved()).map((p) => ({ ...p, source: 'saved' }));
  // A detected connection the user saved (to rename or change it) shows once: as saved.
  const detected = detect(folderRoot).filter((d) => !saved.some((s) => s.id === d.id || s.origin === d.id));
  return [...saved, ...detected];
};

async function findProfile(ref) {
  const all = await profiles();
  const profile = all.find((p) => p.id === ref) || all.find((p) => p.name === ref) || all.find((p) => p.name?.toLowerCase() === String(ref || '').toLowerCase());
  if (!profile) throw new Error(`No database connection "${ref}". Connections: ${all.map((p) => p.name).join(', ') || 'none'}.`);
  return profile;
}

/** A profile without its password (for the UI and agents). */
const publicProfile = (p) => {
  const { password, ...rest } = p;
  return { ...rest, engine: ENGINES[p.type], hasPassword: !!password };
};

function validate(p) {
  if (!ENGINES[p.type]) throw new Error('Choose PostgreSQL, SQL Server, SQLite or Redis.');
  if (p.type === 'sqlite') {
    if (!p.file) throw new Error('Choose the SQLite file.');
  } else if (!p.host) throw new Error('Enter the server host.');
}

// --- values -------------------------------------------------------------------------------------

/** A database value, made safe to send to the window (and to agents as JSON). */
function cell(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const buf = Buffer.from(value);
    return `0x${buf.subarray(0, 2048).toString('hex')}${buf.length > 2048 ? '…' : ''}`;
  }
  if (typeof value === 'object') {
    try {
      return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    } catch {
      return String(value);
    }
  }
  return value;
}

// --- drivers --------------------------------------------------------------------------------------

const quote = {
  postgres: (name) => `"${String(name).replace(/"/g, '""')}"`,
  sqlite: (name) => `"${String(name).replace(/"/g, '""')}"`,
  mssql: (name) => `[${String(name).replace(/]/g, ']]')}]`,
};
const qualified = (type, table) => (table.schema && type !== 'sqlite' ? `${quote[type](table.schema)}.${quote[type](table.name)}` : quote[type](table.name));
const orderClause = (type, columns) => (columns?.length ? ` ORDER BY ${columns.map((c) => quote[type](c)).join(', ')}` : '');

/** Split a script into statements (quotes, comments and [brackets] respected). */
function splitStatements(sqlText) {
  const statements = [];
  let current = '';
  let i = 0;
  const s = sqlText;
  while (i < s.length) {
    const ch = s[i];
    const two = s.slice(i, i + 2);
    if (two === '--') {
      const end = s.indexOf('\n', i);
      current += end < 0 ? s.slice(i) : s.slice(i, end + 1);
      i = end < 0 ? s.length : end + 1;
    } else if (two === '/*') {
      const end = s.indexOf('*/', i + 2);
      current += end < 0 ? s.slice(i) : s.slice(i, end + 2);
      i = end < 0 ? s.length : end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === close) {
          if (s[j + 1] === close && close !== ']') {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      current += s.slice(i, j + 1);
      i = j + 1;
    } else if (ch === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      i++;
    } else {
      current += ch;
      i++;
    }
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

/** SQL Server batches: split at lines that only say GO. */
const splitBatches = (text) => text.split(/^\s*GO\s*$/im).map((b) => b.trim()).filter(Boolean);
const commandOf = (statement) => (/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*(\w+)/.exec(statement)?.[1] || '').toUpperCase();

class PostgresDriver {
  constructor(profile, database) {
    this.profile = profile;
    this.database = database || profile.database || 'postgres';
    this.typeNames = null;
  }
  async open() {
    const { Client, types } = require('pg');
    // Dates and times come back as written in the database (no time zone shifts).
    const raw = new Set([1082, 1083, 1114, 1184, 1266]);
    this.client = new Client({
      host: this.profile.host,
      port: Number(this.profile.port) || 5432,
      user: this.profile.user,
      password: this.profile.password,
      database: this.database,
      ssl: this.profile.ssl ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 10000,
      application_name: 'Longhand',
      types: { getTypeParser: (oid, format) => (raw.has(oid) ? (v) => v : types.getTypeParser(oid, format)) },
    });
    await this.client.connect();
  }
  async typeName(oid) {
    if (!this.typeNames) {
      this.typeNames = new Map();
      const res = await this.client.query('SELECT oid, typname FROM pg_type');
      for (const row of res.rows) this.typeNames.set(Number(row.oid), row.typname);
    }
    return this.typeNames.get(oid) || String(oid);
  }
  async execute(text, maxRows) {
    const started = Date.now();
    const res = await this.client.query({ text, rowMode: 'array' });
    const list = Array.isArray(res) ? res : [res];
    const out = [];
    for (const r of list) {
      const columns = [];
      for (const f of r.fields || []) columns.push({ name: f.name, type: await this.typeName(f.dataTypeID) });
      const rows = r.rows || [];
      out.push(columns.length ? { columns, rows: rows.slice(0, maxRows).map((row) => row.map(cell)), rowCount: rows.length, truncated: rows.length > maxRows, command: r.command } : { columns: [], rows: [], affected: r.rowCount ?? null, command: r.command });
    }
    return { results: out, durationMs: Date.now() - started };
  }
  async params(text, values) {
    let n = 0;
    return this.client.query({ text: text.replace(/\?/g, () => `$${++n}`), values, rowMode: 'array' });
  }
  async databases() {
    const res = await this.client.query('SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname');
    return res.rows.map((r) => r.datname);
  }
  async tables() {
    const res = await this.client.query(
      `SELECT table_schema AS schema, table_name AS name, CASE table_type WHEN 'VIEW' THEN 'view' ELSE 'table' END AS type
       FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg_toast%'
       ORDER BY table_schema = 'public' DESC, table_schema, table_name`
    );
    return res.rows;
  }
  async describe(table) {
    const args = [table.schema || 'public', table.name];
    const columns = await this.client.query(
      `SELECT c.column_name AS name, c.data_type, c.udt_name, c.character_maximum_length AS length, c.numeric_precision, c.numeric_scale,
              c.is_nullable = 'YES' AS nullable, c.column_default AS "default", c.is_identity = 'YES' OR c.column_default LIKE 'nextval(%' AS identity
       FROM information_schema.columns c WHERE c.table_schema = $1 AND c.table_name = $2 ORDER BY c.ordinal_position`,
      args
    );
    const pk = await this.client.query(
      `SELECT kcu.column_name FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema AND kcu.table_name = tc.table_name
       WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2 ORDER BY kcu.ordinal_position`,
      args
    );
    const fks = await this.client.query(
      `SELECT kcu.column_name AS "column", ccu.table_schema AS ref_schema, ccu.table_name AS ref_table, ccu.column_name AS ref_column
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
       JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1 AND tc.table_name = $2`,
      args
    );
    const indexes = await this.client.query('SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname', args);
    return {
      columns: columns.rows.map((c) => ({
        name: c.name,
        type: c.data_type === 'USER-DEFINED' || c.data_type === 'ARRAY' ? c.udt_name : c.length ? `${c.data_type}(${c.length})` : c.data_type === 'numeric' && c.numeric_precision ? `numeric(${c.numeric_precision},${c.numeric_scale})` : c.data_type,
        nullable: c.nullable,
        default: c.default,
        identity: !!c.identity,
      })),
      primaryKey: pk.rows.map((r) => r.column_name),
      foreignKeys: fks.rows.map((r) => ({ column: r.column, references: `${r.ref_schema}.${r.ref_table}(${r.ref_column})` })),
      indexes: indexes.rows,
    };
  }
  selectTop(table, n, orderBy) {
    return `SELECT * FROM ${qualified('postgres', table)}${orderClause('postgres', orderBy)} LIMIT ${n};`;
  }
  async transaction(fn) {
    await this.client.query('BEGIN');
    try {
      const out = await fn();
      await this.client.query('COMMIT');
      return out;
    } catch (err) {
      await this.client.query('ROLLBACK').catch(() => {});
      throw err;
    }
  }
  async close() {
    await this.client?.end().catch(() => {});
  }
}

class MssqlDriver {
  constructor(profile, database) {
    this.profile = profile;
    this.database = database || profile.database || 'master';
  }
  async open() {
    const sql = require('mssql');
    this.sql = sql;
    this.pool = new sql.ConnectionPool({
      server: this.profile.host,
      port: Number(this.profile.port) || 1433,
      user: this.profile.user,
      password: this.profile.password,
      database: this.database,
      connectionTimeout: 15000,
      requestTimeout: 120000,
      pool: { max: 1, min: 0 },
      options: { encrypt: !!this.profile.encrypt, trustServerCertificate: this.profile.trustServerCertificate !== false, enableArithAbort: true, useUTC: true },
    });
    await this.pool.connect();
  }
  request() {
    const r = this.transactionObject ? new this.sql.Request(this.transactionObject) : this.pool.request();
    return r;
  }
  async execute(text, maxRows) {
    const started = Date.now();
    const out = [];
    for (const batch of splitBatches(text)) {
      const request = this.request();
      request.arrayRowMode = true;
      const res = await request.query(batch);
      const sets = res.recordsets || [];
      sets.forEach((rows, i) => {
        const columns = (res.columns?.[i] || []).map((c) => ({ name: c.name, type: c.type?.declaration || String(c.type?.name || '') }));
        out.push({ columns, rows: rows.slice(0, maxRows).map((row) => row.map(cell)), rowCount: rows.length, truncated: rows.length > maxRows, command: 'SELECT' });
      });
      if (!sets.length) out.push({ columns: [], rows: [], affected: (res.rowsAffected || []).reduce((a, b) => a + b, 0), command: commandOf(batch) });
    }
    return { results: out, durationMs: Date.now() - started };
  }
  async params(text, values) {
    const request = this.request();
    request.arrayRowMode = true;
    let n = 0;
    const named = text.replace(/\?/g, () => `@p${++n}`);
    values.forEach((v, i) => request.input(`p${i + 1}`, v));
    const res = await request.query(named);
    return { rows: res.recordsets?.[0] || [], fields: res.columns?.[0] || [], rowCount: (res.rowsAffected || [])[0] };
  }
  async databases() {
    const res = await this.pool.request().query('SELECT name, database_id FROM sys.databases WHERE state = 0 ORDER BY name');
    const user = res.recordset.filter((r) => r.database_id > 4).map((r) => r.name);
    return user.length ? user : res.recordset.map((r) => r.name);
  }
  async tables() {
    const res = await this.pool.request().query(`SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS name, CASE TABLE_TYPE WHEN 'VIEW' THEN 'view' ELSE 'table' END AS type FROM INFORMATION_SCHEMA.TABLES ORDER BY CASE TABLE_SCHEMA WHEN 'dbo' THEN 0 ELSE 1 END, TABLE_SCHEMA, TABLE_NAME`);
    return res.recordset;
  }
  async describe(table) {
    const schema = table.schema || 'dbo';
    const req = () => this.pool.request().input('schema', schema).input('table', table.name);
    const columns = await req().query(
      `SELECT c.COLUMN_NAME AS name, c.DATA_TYPE AS data_type, c.CHARACTER_MAXIMUM_LENGTH AS length, c.NUMERIC_PRECISION AS [precision], c.NUMERIC_SCALE AS scale,
              CASE c.IS_NULLABLE WHEN 'YES' THEN 1 ELSE 0 END AS nullable, c.COLUMN_DEFAULT AS [default],
              COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsIdentity') AS [identity]
       FROM INFORMATION_SCHEMA.COLUMNS c WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table ORDER BY c.ORDINAL_POSITION`
    );
    const pk = await req().query(
      `SELECT kcu.COLUMN_NAME AS name FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
       JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
       WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND tc.TABLE_SCHEMA = @schema AND tc.TABLE_NAME = @table ORDER BY kcu.ORDINAL_POSITION`
    );
    const fks = await req().query(
      `SELECT pc.name AS [column], OBJECT_SCHEMA_NAME(fkc.referenced_object_id) AS ref_schema, OBJECT_NAME(fkc.referenced_object_id) AS ref_table, rc.name AS ref_column
       FROM sys.foreign_key_columns fkc
       JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
       JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
       WHERE fkc.parent_object_id = OBJECT_ID(QUOTENAME(@schema) + '.' + QUOTENAME(@table))`
    );
    const indexes = await req().query(
      `SELECT i.name, i.type_desc COLLATE DATABASE_DEFAULT + CASE WHEN i.is_unique = 1 THEN ' UNIQUE' ELSE '' END + ' (' + STRING_AGG(c.name COLLATE DATABASE_DEFAULT, ', ') WITHIN GROUP (ORDER BY ic.key_ordinal) + ')' AS definition
       FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       WHERE i.object_id = OBJECT_ID(QUOTENAME(@schema) + '.' + QUOTENAME(@table)) AND i.name IS NOT NULL GROUP BY i.name, i.type_desc, i.is_unique ORDER BY i.name`
    );
    return {
      columns: columns.recordset.map((c) => ({
        name: c.name,
        type: c.length === -1 ? `${c.data_type}(max)` : c.length ? `${c.data_type}(${c.length})` : /decimal|numeric/.test(c.data_type) ? `${c.data_type}(${c.precision},${c.scale})` : c.data_type,
        nullable: !!c.nullable,
        default: c.default,
        identity: !!c.identity,
      })),
      primaryKey: pk.recordset.map((r) => r.name),
      foreignKeys: fks.recordset.map((r) => ({ column: r.column, references: `${r.ref_schema}.${r.ref_table}(${r.ref_column})` })),
      indexes: indexes.recordset,
    };
  }
  selectTop(table, n, orderBy) {
    return `SELECT TOP (${n}) * FROM ${qualified('mssql', table)}${orderClause('mssql', orderBy)};`;
  }
  async transaction(fn) {
    const tx = new this.sql.Transaction(this.pool);
    await tx.begin();
    this.transactionObject = tx;
    try {
      const out = await fn();
      await tx.commit();
      return out;
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    } finally {
      this.transactionObject = null;
    }
  }
  async close() {
    await this.pool?.close().catch(() => {});
  }
}

class SqliteDriver {
  constructor(profile) {
    this.profile = profile;
    this.database = 'main';
  }
  async open() {
    const { DatabaseSync } = require('node:sqlite');
    if (!fs.existsSync(this.profile.file)) throw new Error(`${this.profile.file} does not exist.`);
    this.db = new DatabaseSync(this.profile.file);
  }
  async execute(text, maxRows) {
    const started = Date.now();
    const out = [];
    for (const statement of splitStatements(text)) {
      const stmt = this.db.prepare(statement);
      stmt.setReadBigInts(true);
      const columns = stmt.columns();
      if (columns.length) {
        stmt.setReturnArrays(true);
        const rows = [];
        let count = 0;
        for (const row of stmt.iterate()) {
          if (count++ < maxRows) rows.push(row.map(cell));
        }
        out.push({ columns: columns.map((c) => ({ name: c.name, type: c.type || '' })), rows, rowCount: count, truncated: count > maxRows, command: commandOf(statement) });
      } else {
        const r = stmt.run();
        out.push({ columns: [], rows: [], affected: Number(r.changes), command: commandOf(statement) });
      }
    }
    return { results: out, durationMs: Date.now() - started };
  }
  async params(text, values) {
    const stmt = this.db.prepare(text);
    stmt.setReadBigInts(true);
    if (stmt.columns().length) {
      stmt.setReturnArrays(true);
      return { rows: stmt.all(...values), fields: stmt.columns() };
    }
    const r = stmt.run(...values);
    return { rows: [], rowCount: Number(r.changes) };
  }
  async databases() {
    return ['main'];
  }
  async tables() {
    const stmt = this.db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name");
    return stmt.all().map((r) => ({ schema: null, name: r.name, type: r.type }));
  }
  async describe(table) {
    const q = (sqlText) => this.db.prepare(sqlText).all();
    const name = table.name.replace(/'/g, "''");
    const columns = q(`PRAGMA table_info('${name}')`);
    const fks = q(`PRAGMA foreign_key_list('${name}')`);
    const indexes = q(`PRAGMA index_list('${name}')`).map((i) => ({
      name: i.name,
      definition: `${i.unique ? 'UNIQUE ' : ''}(${q(`PRAGMA index_info('${String(i.name).replace(/'/g, "''")}')`).map((c) => c.name).join(', ')})`,
    }));
    return {
      columns: columns.map((c) => ({ name: c.name, type: c.type, nullable: !c.notnull && !c.pk, default: c.dflt_value, identity: c.pk === 1 && /^integer$/i.test(c.type) })),
      primaryKey: columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name),
      foreignKeys: fks.map((f) => ({ column: f.from, references: `${f.table}(${f.to})` })),
      indexes,
    };
  }
  selectTop(table, n, orderBy) {
    return `SELECT * FROM ${qualified('sqlite', table)}${orderClause('sqlite', orderBy)} LIMIT ${n};`;
  }
  async transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const out = await fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* nothing to roll back */
      }
      throw err;
    }
  }
  async close() {
    try {
      this.db?.close();
    } catch {
      /* already closed */
    }
  }
}

const DRIVERS = { postgres: PostgresDriver, mssql: MssqlDriver, sqlite: SqliteDriver, redis: RedisDriver };

/** SQL operations on a Redis connection: point to the Redis ones. */
function sqlOnly(p) {
  if (p.type === 'redis') throw new Error(`${p.name} is a Redis connection: it has keys, not tables. Use its keys, or run Redis commands.`);
  return p;
}
const open = new Map(); // `${profile.id}\0${database}` -> Promise<driver>

/** A connected driver for a profile and database (kept open; reconnects when it broke). */
async function connection(profile, database) {
  const key = `${profile.id}\0${database || ''}`;
  if (!open.has(key)) {
    const driver = new DRIVERS[profile.type](profile, database);
    const ready = driver.open().then(
      () => driver,
      (err) => {
        open.delete(key);
        throw friendly(err, profile);
      }
    );
    open.set(key, ready);
  }
  return open.get(key);
}

async function forget(profileId) {
  for (const [key, ready] of [...open]) {
    if (!key.startsWith(`${profileId}\0`)) continue;
    open.delete(key);
    ready.then((d) => d.close()).catch(() => {});
  }
}

function friendly(err, profile) {
  const message = err?.message || String(err);
  if (/ECONNREFUSED/.test(message)) return new Error(`Could not reach ${ENGINES[profile.type]} at ${profile.host}:${profile.port} (connection refused). Is it running?`);
  return err instanceof Error ? err : new Error(message);
}

/** Run with a connection; a broken connection is dropped and retried once. */
async function withConnection(profile, database, fn) {
  let driver = await connection(profile, database);
  try {
    return await fn(driver);
  } catch (err) {
    if (/Connection terminated|not open|ECONNRESET|closed state|Connection is closed/i.test(err?.message || '')) {
      await forget(profile.id);
      driver = await connection(profile, database);
      return fn(driver);
    }
    throw err;
  }
}

// --- editing rows (Edit Data) -------------------------------------------------------------------

/**
 * Apply edits to a table in one transaction: updates and deletes find rows by their primary
 * key (`key`: { column: value }); inserts give column values. Values "NULL" are not special
 * here: the window sends null.
 */
async function applyEdits(profile, database, table, { updates = [], inserts = [], deletes = [] }) {
  const type = profile.type;
  const q = quote[type];
  const target = qualified(type, table);
  const where = (key) => Object.keys(key).map((c) => `${q(c)} = ?`).join(' AND ');
  const value = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
  return withConnection(profile, database, (driver) =>
    driver.transaction(async () => {
      let changed = 0;
      for (const u of updates) {
        const columns = Object.keys(u.values || {});
        if (!columns.length) continue;
        const res = await driver.params(`UPDATE ${target} SET ${columns.map((c) => `${q(c)} = ?`).join(', ')} WHERE ${where(u.key)}`, [...columns.map((c) => value(u.values[c])), ...Object.values(u.key).map(value)]);
        changed += Number(res.rowCount ?? 0);
      }
      for (const values of inserts) {
        const columns = Object.keys(values);
        const text = columns.length ? `INSERT INTO ${target} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})` : type === 'mssql' ? `INSERT INTO ${target} DEFAULT VALUES` : `INSERT INTO ${target} DEFAULT VALUES`;
        const res = await driver.params(text, columns.map((c) => value(values[c])));
        changed += Number(res.rowCount ?? 1);
      }
      for (const key of deletes) {
        const res = await driver.params(`DELETE FROM ${target} WHERE ${where(key)}`, Object.values(key).map(value));
        changed += Number(res.rowCount ?? 0);
      }
      return { changed };
    })
  );
}

// --- IPC ------------------------------------------------------------------------------------------

function registerDbService() {
  ipcMain.handle('db:setRoot', async (_e, root) => {
    folderRoot = root || null;
    return (await profiles()).map(publicProfile);
  });
  ipcMain.handle('db:profiles', async () => (await profiles()).map(publicProfile));
  ipcMain.handle('db:profile', async (_e, ref) => {
    const p = await findProfile(ref);
    return { ...publicProfile(p), password: p.password || '' };
  });
  ipcMain.handle('db:save', async (_e, profile) => {
    validate(profile);
    const saved = await readSaved({ strict: true });
    const existing = saved.find((p) => p.id === profile.id);
    const detectedId = /^(compose|sqlite):/.test(String(profile.id || '')) ? String(profile.id) : null;
    const id = profile.id && !detectedId ? profile.id : crypto.randomUUID();
    const origin = detectedId || profile.origin || existing?.origin;
    const clean = {
      id: existing ? existing.id : id,
      ...(origin ? { origin } : {}),
      name: profile.name || (profile.type === 'sqlite' ? path.basename(profile.file) : `${profile.host}:${profile.port || ''}`),
      type: profile.type,
      ...(profile.type === 'sqlite'
        ? { file: profile.file }
        : {
            host: profile.host,
            port: Number(profile.port) || { mssql: 1433, redis: 6379 }[profile.type] || 5432,
            user: profile.user || '',
            password: profile.password ?? existing?.password ?? '',
            database: profile.database || '',
            ...(profile.type === 'postgres'
              ? { ssl: !!profile.ssl }
              : profile.type === 'redis'
                ? { tls: !!profile.tls }
                : { encrypt: !!profile.encrypt, trustServerCertificate: profile.trustServerCertificate !== false }),
          }),
    };
    const next = existing ? saved.map((p) => (p.id === clean.id ? clean : p)) : [...saved, clean];
    await writeSaved(next);
    await forget(clean.id);
    return publicProfile({ ...clean, source: 'saved' });
  });
  ipcMain.handle('db:remove', async (_e, id) => {
    await writeSaved((await readSaved({ strict: true })).filter((p) => p.id !== id));
    await forget(id);
    return true;
  });
  ipcMain.handle('db:test', async (_e, profile) => {
    validate(profile);
    const stored = profile.id && !profile.password && profile.hasPassword ? await findProfile(profile.id) : null;
    const full = stored ? { ...stored, ...profile, password: stored.password } : profile;
    const driver = new DRIVERS[full.type]({ ...full, id: `test:${Date.now()}` }, full.database || undefined);
    try {
      await driver.open();
      const dbs = await driver.databases();
      return { ok: true, databases: dbs };
    } catch (err) {
      throw friendly(err, full);
    } finally {
      await driver.close();
    }
  });
  ipcMain.handle('db:disconnect', (_e, id) => forget(id));
  ipcMain.handle('db:databases', async (_e, { connection: ref }) => {
    const p = await findProfile(ref);
    return withConnection(p, undefined, (d) => d.databases());
  });
  ipcMain.handle('db:tables', async (_e, { connection: ref, database }) => {
    const p = sqlOnly(await findProfile(ref));
    return withConnection(p, database, (d) => d.tables());
  });
  ipcMain.handle('db:describe', async (_e, { connection: ref, database, table }) => {
    const p = sqlOnly(await findProfile(ref));
    return withConnection(p, database, (d) => d.describe(table));
  });
  ipcMain.handle('db:selectTop', async (_e, { connection: ref, table, rows, orderBy }) => {
    const p = sqlOnly(await findProfile(ref));
    return new DRIVERS[p.type](p).selectTop(table, Math.max(1, Math.min(Number(rows) || DEFAULT_MAX_ROWS, 100000)), Array.isArray(orderBy) ? orderBy.map(String) : null);
  });
  ipcMain.handle('db:query', async (_e, { connection: ref, database, sql, maxRows }) => {
    const p = sqlOnly(await findProfile(ref));
    if (typeof sql !== 'string' || !sql.trim()) throw new Error('The query is empty.');
    return withConnection(p, database, (d) => d.execute(sql, Math.max(1, Math.min(Number(maxRows) || DEFAULT_MAX_ROWS, 100000))));
  });
  ipcMain.handle('db:edit', async (_e, { connection: ref, database, table, changes }) => applyEdits(sqlOnly(await findProfile(ref)), database, table, changes || {}));
  registerRedisHandlers({ findProfile, withConnection });
  ipcMain.handle('db:pickFile', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, { title: 'SQLite database', properties: ['openFile'], filters: [{ name: 'SQLite', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] }, { name: 'All Files', extensions: ['*'] }] });
    return result.canceled ? null : result.filePaths[0];
  });
  app.on('will-quit', () => {
    for (const ready of open.values()) ready.then((d) => d.close()).catch(() => {});
  });
}

module.exports = { registerDbService, detect, splitStatements, interpolate };
