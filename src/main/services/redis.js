// Redis (and compatible servers: Valkey, KeyDB) for the Database view: a driver that fits the
// connection cache of db.js (profiles, encrypted storage, test, disconnect are shared), and the
// operations of the UI and of agents: the databases and their key counts, keys (SCAN, by
// pattern and type), a key's value by data type (string, JSON, hash, list, set, sorted set,
// stream), edits, and running commands as redis-cli does.
const { ipcMain } = require('electron');
const crypto = require('crypto');

const MAX_STRING = 1024 * 1024; // larger strings are read in part
const DEFAULT_LIMIT = 500;
const SENTINEL = '__longhand_deleted__';
const REFUSED = new Set(['SUBSCRIBE', 'PSUBSCRIBE', 'SSUBSCRIBE', 'MONITOR', 'SYNC', 'PSYNC', 'QUIT', 'RESET']);
const TYPE_NAMES = { string: 'string', hash: 'hash', list: 'list', set: 'set', zset: 'zset', stream: 'stream', 'ReJSON-RL': 'json' };

/** A reply made safe for the window and for agents: Buffers as text, errors as { error }. */
function plain(value) {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (Array.isArray(value)) return value.map(plain);
  if (value instanceof Error) return { error: value.message };
  if (typeof value === 'object') {
    if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), plain(v)]));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

/** Split a command line as redis-cli does: quotes ("..." with escapes, '...'), spaces between. */
function splitArgs(line) {
  const args = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++;
    if (i >= line.length) break;
    let arg = '';
    if (line[i] === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          const next = line[i + 1];
          if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(line.slice(i + 2, i + 4))) {
            arg += String.fromCharCode(parseInt(line.slice(i + 2, i + 4), 16));
            i += 4;
            continue;
          }
          arg += { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' }[next] ?? next;
          i += 2;
        } else arg += line[i++];
      }
      if (line[i] !== '"') throw new Error(`Unbalanced quotes in: ${line}`);
      i++;
    } else if (line[i] === "'") {
      i++;
      while (i < line.length && line[i] !== "'") {
        if (line[i] === '\\' && line[i + 1] === "'") {
          arg += "'";
          i += 2;
        } else arg += line[i++];
      }
      if (line[i] !== "'") throw new Error(`Unbalanced quotes in: ${line}`);
      i++;
    } else {
      while (i < line.length && !/\s/.test(line[i])) arg += line[i++];
    }
    args.push(arg);
  }
  return args;
}

/** The commands of a text: one per line; empty lines and comments (#, //) are skipped. */
function parseCommands(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('//'))
    .map((line) => ({ line, args: splitArgs(line) }))
    .filter((c) => c.args.length);
}

const dbIndex = (database, fallback = 0) => {
  const n = Number(String(database ?? '').replace(/^db/i, ''));
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};

class RedisDriver {
  constructor(profile, database) {
    this.profile = profile;
    this.index = dbIndex(database ?? profile.database, 0);
    this.database = `db${this.index}`;
  }

  async open() {
    const Redis = require('ioredis');
    const p = this.profile;
    this.client = new Redis({
      host: p.host || '127.0.0.1',
      port: Number(p.port) || 6379,
      username: p.user || undefined,
      password: p.password || undefined,
      db: this.index,
      tls: p.tls ? { rejectUnauthorized: !p.allowSelfSigned } : undefined,
      connectionName: 'longhand',
      lazyConnect: true,
      connectTimeout: 6000,
      commandTimeout: 30000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null, // a lost connection is reopened by the next request
      enableReadyCheck: true,
    });
    this.client.on('error', () => {}); // reported by the request that fails
    await this.client.connect();
  }

  async close() {
    this.client?.disconnect();
  }

  call(...args) {
    return this.client.call(...args.map(String));
  }

  /** db0..dbN: the number of databases, and the keys of those that have any. */
  async keyspace() {
    const info = String(await this.call('INFO', 'keyspace'));
    const counts = new Map();
    for (const m of info.matchAll(/^db(\d+):keys=(\d+),expires=(\d+)/gm)) counts.set(Number(m[1]), { keys: Number(m[2]), expires: Number(m[3]) });
    let total = 16;
    try {
      const cfg = await this.call('CONFIG', 'GET', 'databases');
      total = Number(cfg?.[1]) || total;
    } catch {
      /* CONFIG may be disabled (managed servers) */
    }
    const list = [];
    for (let i = 0; i < total; i++) list.push({ index: i, name: `db${i}`, keys: counts.get(i)?.keys || 0, expires: counts.get(i)?.expires || 0 });
    return list;
  }

  /** For the shared API: the databases worth showing (those with keys, and db0). */
  async databases() {
    const all = await this.keyspace();
    const shown = all.filter((d) => d.keys || d.index === 0 || d.index === dbIndex(this.profile.database, -1));
    return shown.map((d) => d.name);
  }

  async server() {
    const info = String(await this.call('INFO', 'server'));
    const field = (name) => new RegExp(`^${name}:(.*)$`, 'm').exec(info)?.[1]?.trim() || null;
    return { version: field('valkey_version') || field('redis_version'), mode: field('redis_mode'), server: field('server_name') || (field('valkey_version') ? 'valkey' : 'redis') };
  }

  /** Keys matching `pattern` (and `type`), SCAN-ing from `cursor` until `count` are found or the end. */
  async scan({ pattern = '*', cursor = '0', count = DEFAULT_LIMIT, type } = {}) {
    const keys = [];
    let next = String(cursor || '0');
    const want = Math.min(Math.max(Number(count) || DEFAULT_LIMIT, 1), 5000);
    let rounds = 0;
    do {
      const args = ['SCAN', next, 'MATCH', pattern || '*', 'COUNT', Math.max(want, 200)];
      if (type) args.push('TYPE', type === 'json' ? 'ReJSON-RL' : type);
      const [cur, found] = await this.call(...args);
      next = String(cur);
      keys.push(...found);
      rounds++;
    } while (next !== '0' && keys.length < want && rounds < 200);
    const unique = [...new Set(keys)].slice(0, want);
    const pipe = this.client.pipeline();
    for (const key of unique) pipe.type(key).pttl(key);
    const res = unique.length ? await pipe.exec() : [];
    const items = unique.map((key, i) => {
      const type = res[i * 2]?.[1];
      const pttl = Number(res[i * 2 + 1]?.[1]);
      return { key, type: TYPE_NAMES[type] || type || 'none', ttl: pttl >= 0 ? Math.ceil(pttl / 1000) : null };
    });
    items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { keys: items, cursor: next, done: next === '0' };
  }

  /** A key's value, by type. `limit` and `offset` page through long collections. */
  async read({ key, offset = 0, limit = DEFAULT_LIMIT, match } = {}) {
    const rawType = String(await this.call('TYPE', key));
    if (rawType === 'none') throw new Error(`The key "${key}" does not exist.`);
    const type = TYPE_NAMES[rawType] || rawType;
    const pttl = Number(await this.call('PTTL', key));
    const out = { key, type, ttl: pttl >= 0 ? Math.ceil(pttl / 1000) : null };
    const from = Math.max(Number(offset) || 0, 0);
    const n = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), 10000);
    const scanAll = async (command, extra = []) => {
      // HSCAN / SSCAN / ZSCAN until n items (after skipping `from`), as flat pairs or members.
      const items = [];
      let cursor = '0';
      let rounds = 0;
      do {
        const [cur, chunk] = await this.call(command, key, cursor, ...(match ? ['MATCH', match] : []), 'COUNT', 500, ...extra);
        cursor = String(cur);
        items.push(...chunk);
        rounds++;
      } while (cursor !== '0' && items.length < (from + n) * 2 && rounds < 500);
      return { items, done: cursor === '0' };
    };
    switch (type) {
      case 'string': {
        const size = Number(await this.call('STRLEN', key));
        out.size = size;
        out.value = size > MAX_STRING ? String(await this.call('GETRANGE', key, 0, MAX_STRING - 1)) : await this.call('GET', key);
        if (size > MAX_STRING) out.truncated = true;
        break;
      }
      case 'json': {
        out.value = JSON.parse(String(await this.call('JSON.GET', key)));
        break;
      }
      case 'hash': {
        out.size = Number(await this.call('HLEN', key));
        const { items } = await scanAll('HSCAN');
        const entries = [];
        for (let i = 0; i < items.length; i += 2) entries.push({ field: items[i], value: items[i + 1] });
        entries.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
        out.entries = entries.slice(from, from + n);
        break;
      }
      case 'list': {
        out.size = Number(await this.call('LLEN', key));
        const values = await this.call('LRANGE', key, from, from + n - 1);
        out.entries = values.map((value, i) => ({ index: from + i, value }));
        break;
      }
      case 'set': {
        out.size = Number(await this.call('SCARD', key));
        const { items } = await scanAll('SSCAN');
        out.entries = [...new Set(items)].sort().slice(from, from + n).map((member) => ({ member }));
        break;
      }
      case 'zset': {
        out.size = Number(await this.call('ZCARD', key));
        const flat = await this.call('ZRANGE', key, from, from + n - 1, 'WITHSCORES');
        const entries = [];
        for (let i = 0; i < flat.length; i += 2) entries.push({ member: flat[i], score: Number(flat[i + 1]) });
        out.entries = entries;
        break;
      }
      case 'stream': {
        out.size = Number(await this.call('XLEN', key));
        const list = await this.call('XREVRANGE', key, '+', '-', 'COUNT', from + n);
        out.entries = list.slice(from).map(([id, pairs]) => {
          const fields = {};
          for (let i = 0; i < pairs.length; i += 2) fields[pairs[i]] = pairs[i + 1];
          return { id, fields };
        });
        break;
      }
      default:
        out.unsupported = true;
        out.note = `Longhand shows ${type} keys through commands (the console), not in a viewer.`;
    }
    if (out.entries) {
      out.offset = from;
      out.more = from + out.entries.length < (out.size ?? 0);
    }
    return plain(out);
  }

  /** One change to a key. See the operations below. */
  async write({ key, op, ...a }) {
    const c = (...args) => this.call(...args);
    const exists = async () => Number(await c('EXISTS', key)) > 0;
    switch (op) {
      case 'create': {
        if (await exists()) throw new Error(`The key "${key}" already exists.`);
        const { type, value } = a;
        if (type === 'string') await c('SET', key, value ?? '');
        else if (type === 'json') await c('JSON.SET', key, '$', typeof value === 'string' ? value : JSON.stringify(value ?? {}));
        else if (type === 'hash') await c('HSET', key, ...a.entries.flatMap((e) => [e.field, e.value]));
        else if (type === 'list') await c('RPUSH', key, ...a.values);
        else if (type === 'set') await c('SADD', key, ...a.values);
        else if (type === 'zset') await c('ZADD', key, ...a.entries.flatMap((e) => [Number(e.score), e.member]));
        else if (type === 'stream') await c('XADD', key, '*', ...Object.entries(a.fields || {}).flat());
        else throw new Error(`Unknown type ${type}.`);
        if (a.ttl) await c('EXPIRE', key, Number(a.ttl));
        return { created: key };
      }
      case 'set':
        return { ok: await c('SET', key, a.value ?? '', 'KEEPTTL') };
      case 'json.set':
        JSON.parse(a.value); // a clear error before Redis's
        return { ok: await c('JSON.SET', key, a.path || '$', a.value) };
      case 'hset':
        if (a.oldField != null && a.oldField !== a.field) await c('HDEL', key, a.oldField);
        return { ok: await c('HSET', key, a.field, a.value ?? '') };
      case 'hdel':
        return { removed: await c('HDEL', key, a.field) };
      case 'lset':
        return { ok: await c('LSET', key, Number(a.index), a.value ?? '') };
      case 'lpush':
      case 'rpush':
        return { length: await c(op.toUpperCase(), key, a.value ?? '') };
      case 'lremAt': {
        // Remove the element at an index: mark it, then remove the mark.
        const mark = `${SENTINEL}${crypto.randomUUID()}`;
        await c('LSET', key, Number(a.index), mark);
        return { removed: await c('LREM', key, 1, mark) };
      }
      case 'sadd':
        if (a.oldMember != null && a.oldMember !== a.member) await c('SREM', key, a.oldMember);
        return { added: await c('SADD', key, a.member) };
      case 'srem':
        return { removed: await c('SREM', key, a.member) };
      case 'zadd':
        if (a.oldMember != null && a.oldMember !== a.member) await c('ZREM', key, a.oldMember);
        return { added: await c('ZADD', key, Number(a.score), a.member) };
      case 'zrem':
        return { removed: await c('ZREM', key, a.member) };
      case 'xadd':
        return { id: await c('XADD', key, '*', ...Object.entries(a.fields || {}).flat()) };
      case 'xdel':
        return { removed: await c('XDEL', key, a.id) };
      case 'expire':
        return { ok: Number(a.ttl) > 0 ? await c('EXPIRE', key, Number(a.ttl)) : await c('PERSIST', key) };
      case 'rename': {
        if (!a.newKey) throw new Error('Give the new name.');
        const done = Number(await c('RENAMENX', key, a.newKey));
        if (!done) throw new Error(`The key "${a.newKey}" already exists.`);
        return { renamed: a.newKey };
      }
      case 'del':
        return { removed: await c('DEL', key) };
      default:
        throw new Error(`Unknown operation ${op}.`);
    }
  }
}

/** Run the commands of `text`, in order; SELECT switches the database for the ones after it. */
async function runCommands({ withConnection, profile, database, text }) {
  const commands = parseCommands(text);
  if (!commands.length) throw new Error('No commands: write one per line, e.g. GET user:1');
  let db = `db${dbIndex(database ?? profile.database, 0)}`;
  const results = [];
  const started = Date.now();
  for (const { line, args } of commands) {
    const name = args[0].toUpperCase();
    const t0 = Date.now();
    if (REFUSED.has(name)) {
      results.push({ command: line, error: `${name} keeps the connection for itself: use redis-cli in the terminal for it.`, ms: 0 });
      continue;
    }
    if (name === 'SELECT' && args.length === 2 && /^\d+$/.test(args[1])) {
      db = `db${Number(args[1])}`;
      results.push({ command: line, reply: 'OK', ms: 0, database: db });
      continue;
    }
    try {
      const reply = await withConnection(profile, db, (d) => d.call(...args));
      results.push({ command: line, reply: plain(reply), ms: Date.now() - t0, database: db });
    } catch (err) {
      results.push({ command: line, error: String(err.message || err).replace(/^ReplyError: /, ''), ms: Date.now() - t0, database: db });
    }
  }
  return { results, database: db, durationMs: Date.now() - started };
}

function registerRedisHandlers({ findProfile, withConnection }) {
  const redisProfile = async (ref) => {
    const p = await findProfile(ref);
    if (p.type !== 'redis') throw new Error(`${p.name} is not a Redis connection.`);
    return p;
  };
  ipcMain.handle('redis:keyspace', async (_e, { connection }) => {
    const p = await redisProfile(connection);
    return withConnection(p, undefined, async (d) => ({ databases: await d.keyspace(), server: await d.server() }));
  });
  ipcMain.handle('redis:scan', async (_e, { connection, database, ...options }) => withConnection(await redisProfile(connection), database, (d) => d.scan(options)));
  ipcMain.handle('redis:read', async (_e, { connection, database, ...options }) => withConnection(await redisProfile(connection), database, (d) => d.read(options)));
  ipcMain.handle('redis:write', async (_e, { connection, database, ...options }) => withConnection(await redisProfile(connection), database, (d) => d.write(options)));
  ipcMain.handle('redis:command', async (_e, { connection, database, text }) => runCommands({ withConnection, profile: await redisProfile(connection), database, text }));
}

module.exports = { RedisDriver, registerRedisHandlers, parseCommands, splitArgs };
