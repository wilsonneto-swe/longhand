// Redis end to end, against the Redis of test/fixtures/db/docker-compose.yml (started with
// Docker when it is available; LONGHAND_TEST_DOCKER=0 skips this suite): found in the folder,
// keys grouped by namespace with their types, a viewer and editor for each data type (string,
// JSON text, hash, list, set, sorted set, stream), TTLs, renaming, deleting, new keys, the
// command console, and the tools for agents. Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { launch, mod, has, appDir } from './lib.mjs';

process.env.LONGHAND_PLAIN_KEY = '1';
const require = createRequire(import.meta.url);
const fixtures = path.join(appDir, 'test', 'fixtures', 'db');
const compose = (...args) => spawnSync('docker', ['compose', ...args], { cwd: fixtures, encoding: 'utf8' });

console.log('Longhand Redis');
if (process.env.LONGHAND_TEST_DOCKER === '0' || !has('docker', ['info'])) {
  console.log('  (skipped: Docker is not available)\n\n0 checks passed.');
  process.exit(0);
}
let started = false;
if (!compose('ps', '--status', 'running', '-q', 'redis').stdout.trim()) {
  const up = compose('up', '-d', '--wait', '--wait-timeout', '120', 'redis');
  if (up.status !== 0) {
    console.log(`  (skipped: Redis did not start: ${(up.stderr || up.stdout).trim().split('\n').pop()})\n\n0 checks passed.`);
    process.exit(0);
  }
  started = true;
}

// Check what Longhand did, straight in Redis.
const Redis = require('ioredis');
const redis = new Redis({ host: '127.0.0.1', port: 16380, password: 'longhand-redis', lazyConnect: true });
await redis.connect();
await redis.flushall();

const lh = await launch({
  files: {
    'docker-compose.yml': fs.readFileSync(path.join(fixtures, 'docker-compose.yml'), 'utf8'),
    '.env': fs.readFileSync(path.join(fixtures, '.env'), 'utf8'),
  },
});
const { app, page, call, step, waitFor } = lh;
const nodes = () => page.$$eval('#db-view .db-node', (els) => els.map((e) => e.querySelector('.tree-label').textContent));
const keyRow = (key) => page.locator(`#db-view .db-node.redis-key[data-redis-key="${key}"]`);
const rows = () => page.$$eval('.redis-page .redis-table tbody tr:not(.inserted)', (trs) => trs.map((tr) => [...tr.querySelectorAll('td:not(.db-rownum):not(.redis-row-actions)')].map((td) => td.textContent)));
const activeTab = () => page.textContent('.tab.active .tab-label');
const answerDialogs = (response) => app.evaluate(({ dialog }, r) => (dialog.showMessageBox = async () => ({ response: r, checkboxChecked: false })), response);
const editCell = async (row, col, text) => {
  await page.dblclick(`.redis-page .redis-table tbody tr[data-row="${row}"] td[data-col="${col}"]`);
  await page.waitForFunction(() => document.activeElement?.matches('.redis-page .redis-table td.editing .db-cell-input'));
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};
const removeRow = async (row) => {
  await answerDialogs(0);
  await page.hover(`.redis-page .redis-table tbody tr[data-row="${row}"]`);
  await page.click(`.redis-page .redis-table tbody tr[data-row="${row}"] [data-action="remove"]`);
};
const addRow = async (values, { shift = false } = {}) => {
  await page.click('.redis-page .http-button:has-text("Add")');
  for (const [field, value] of Object.entries(values)) await page.fill(`.redis-page tr.inserted input[data-field="${field}"]`, value);
  await page.press('.redis-page tr.inserted input', shift ? 'Shift+Enter' : 'Enter');
};

await step('finds the Redis of the docker-compose file (no password given out)', async () => {
  const { connections } = await call('db_connections');
  const r = connections.find((c) => c.name === 'redis');
  assert.deepEqual([r.engine, r.host, r.port, r.source], ['Redis', '127.0.0.1', 16380, 'docker-compose (docker-compose.yml · redis)']);
  assert.ok(!JSON.stringify(connections).includes('longhand-redis'), 'no password');
});

await step('agents add keys of every type with commands; replies come back as redis-cli gives them', async () => {
  const res = await call('redis_command', {
    connection: 'redis',
    commands: [
      'SET greeting "hello world"',
      `SET user:1:profile '{"name":"Ada","langs":["en","pt"],"admin":true}'`,
      'HSET user:1 name Ada email ada@example.com visits 3',
      'HSET user:2 name Grace',
      'RPUSH queue:emails welcome reset digest',
      'SADD tags redis sql http',
      'ZADD leaderboard 10 ada 25 grace 7 linus',
      'XADD events * type login user 1',
      'HGETALL user:2',
      'GET nothing',
      'NOSUCHCOMMAND',
    ].join('\n'),
  });
  assert.deepEqual(
    res.results.map((r) => ('reply' in r ? r.reply : r.error)),
    ['OK', 'OK', 3, 1, 3, 3, 3, res.results[7].reply, ['name', 'Grace'], null, res.results[10].error]
  );
  assert.match(res.results[7].reply, /^\d+-\d+$/, 'the stream id');
  assert.match(res.results[10].error, /unknown command/i);
  assert.equal(await redis.hget('user:1', 'email'), 'ada@example.com');
});

await step('the Database view: keys grouped by namespace, with their types and TTLs; a filter', async () => {
  await redis.expire('greeting', 3600);
  await page.click('#activity-db');
  await page.click('#db-view .db-node.profile:has-text("redis")');
  await waitFor(async () => (await nodes()).includes('leaderboard'), 'the keys');
  assert.deepEqual(await nodes(), ['postgres', 'sqlserver', 'redis', 'queue', 'emails', 'user', '1', 'profile', '1', '2', 'events', 'greeting', 'leaderboard', 'tags']);
  assert.equal(await keyRow('leaderboard').locator('.redis-type').textContent(), 'ZSET');
  assert.equal(await keyRow('user:1').locator('.redis-type').textContent(), 'HASH');
  assert.match(await keyRow('greeting').locator('.db-node-description').textContent(), /⏱ (59m|1h)/);
  await page.fill('#db-view .db-filter', 'user:*');
  await page.press('#db-view .db-filter', 'Enter');
  await waitFor(async () => !(await nodes()).includes('leaderboard'), 'filtered');
  assert.deepEqual((await nodes()).slice(3), ['user', '1', 'profile', '1', '2']);
  await page.fill('#db-view .db-filter', '');
  await page.press('#db-view .db-filter', 'Enter');
  await waitFor(async () => (await nodes()).includes('leaderboard'), 'all keys again');
});

await step('a hash: its fields in a table; edit a value, add a field, remove one', async () => {
  await keyRow('user:1').click();
  await waitFor(async () => (await activeTab()) === 'user:1' && (await rows()).length === 3, 'the hash');
  assert.deepEqual(await rows(), [
    ['email', 'ada@example.com'],
    ['name', 'Ada'],
    ['visits', '3'],
  ]);
  assert.match(await page.textContent('.redis-meta'), /No expiry.*3 fields/);
  await editCell(1, 1, 'Ada Lovelace');
  await waitFor(async () => (await redis.hget('user:1', 'name')) === 'Ada Lovelace', 'HSET');
  await addRow({ field: 'city', value: 'London' });
  await waitFor(async () => (await redis.hget('user:1', 'city')) === 'London', 'the new field');
  await waitFor(async () => (await rows()).length === 4, 'four fields');
  await removeRow(3); // visits
  await waitFor(async () => !(await redis.hexists('user:1', 'visits')), 'HDEL');
});

await step('a list: push at the end or the start, change an item, remove one', async () => {
  await keyRow('queue:emails').click();
  await waitFor(async () => (await rows()).length === 3, 'the list');
  assert.deepEqual(await rows(), [
    ['0', 'welcome'],
    ['1', 'reset'],
    ['2', 'digest'],
  ]);
  await addRow({ value: 'promo' });
  await addRow({ value: 'urgent' }, { shift: true });
  await waitFor(async () => (await redis.lrange('queue:emails', 0, -1)).join() === 'urgent,welcome,reset,digest,promo', 'pushed');
  await waitFor(async () => (await rows()).length === 5, 'five items');
  await editCell(2, 1, 'reset-password');
  await waitFor(async () => (await redis.lindex('queue:emails', 2)) === 'reset-password', 'LSET');
  await removeRow(0);
  await waitFor(async () => (await redis.lrange('queue:emails', 0, -1)).join() === 'welcome,reset-password,digest,promo', 'removed by index');
});

await step('a set and a sorted set: add, rename and remove members; change a score', async () => {
  await keyRow('tags').click();
  await waitFor(async () => (await rows()).length === 3, 'the set');
  await addRow({ member: 'redis-streams' });
  await waitFor(async () => await redis.sismember('tags', 'redis-streams'), 'SADD');
  await waitFor(async () => (await rows()).length === 4, 'four members');
  await removeRow((await rows()).findIndex((r) => r[0] === 'sql'));
  await waitFor(async () => !(await redis.sismember('tags', 'sql')), 'SREM');
  await keyRow('leaderboard').click();
  await waitFor(async () => (await rows()).length === 3, 'the sorted set');
  assert.deepEqual(await rows(), [
    ['linus', '7'],
    ['ada', '10'],
    ['grace', '25'],
  ]);
  await editCell(1, 1, '40');
  await waitFor(async () => Number(await redis.zscore('leaderboard', 'ada')) === 40, 'ZADD');
  await waitFor(async () => (await rows())[2][0] === 'ada', 'sorted again');
});

await step('a stream: its entries, adding one', async () => {
  await keyRow('events').click();
  await waitFor(async () => (await rows()).length === 1, 'the stream');
  assert.match((await rows())[0][1], /"type":"login"/);
  await addRow({ fields: '{"type": "logout", "user": "1"}' });
  await waitFor(async () => (await redis.xlen('events')) === 2, 'XADD');
});

await step('a string holding JSON opens as a tree; edit it with ⌘↵', async () => {
  await keyRow('user:1:profile').click();
  await waitFor(async () => (await page.$$('.redis-page .json-tree')).length === 1, 'the tree');
  assert.match(await page.textContent('.redis-page .json-tree'), /"langs"/);
  await page.click('.redis-page .http-button:has-text("Edit")');
  await page.waitForSelector('.redis-page textarea.redis-editor');
  await page.fill('.redis-page textarea.redis-editor', '{"name": "Ada", "admin": false}');
  await page.press('.redis-page textarea.redis-editor', `${mod}+Enter`);
  await waitFor(async () => (await redis.get('user:1:profile')) === '{"name":"Ada","admin":false}', 'SET');
});

await step('TTL, rename and delete, from the key’s page', async () => {
  await keyRow('greeting').click();
  await waitFor(async () => /Expires in/.test(await page.textContent('.redis-ttl').catch(() => '')), 'the TTL');
  await page.click('.redis-ttl');
  await page.waitForSelector('.quick-input-box');
  await page.fill('.quick-input-box', '0');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await redis.ttl('greeting')) === -1, 'PERSIST');
  await waitFor(async () => /No expiry/.test(await page.textContent('.redis-ttl')), 'no expiry');
  await page.click('.redis-page [data-action="rename"]');
  await page.waitForSelector('.quick-input-box');
  await page.fill('.quick-input-box', 'greeting:en');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await redis.exists('greeting:en')) === 1 && (await activeTab()) === 'greeting:en', 'RENAMENX');
  await answerDialogs(0);
  await page.click('.redis-page [data-action="delete"]');
  await waitFor(async () => (await redis.exists('greeting:en')) === 0, 'DEL');
  await waitFor(async () => !(await nodes()).includes('en'), 'gone from the tree');
});

await step('adds a key with the form', async () => {
  await page.hover('#db-view .db-node.profile:has-text("redis")');
  await page.click('#db-view .db-node.profile:has-text("redis") [data-action="newKey"]');
  await page.waitForSelector('.db-modal .redis-form');
  await page.click('.db-modal .db-engine[data-type="hash"]');
  await page.fill('.db-modal input[name="key"]', 'session:42');
  await page.fill('.db-modal textarea[name="entries"]', 'user=1\nexpires=never');
  await page.fill('.db-modal input[name="ttl"]', '600');
  await page.click('.db-modal .http-button:has-text("Create")');
  await waitFor(async () => (await activeTab()) === 'session:42', 'the new key, opened');
  assert.deepEqual(await redis.hgetall('session:42'), { user: '1', expires: 'never' });
  assert.ok((await redis.ttl('session:42')) > 590);
  await waitFor(async () => (await nodes()).includes('session'), 'in the tree');
});

await step('the console: ⌘↵ runs the commands; SELECT moves it to another database', async () => {
  await page.hover('#db-view .db-node.profile:has-text("redis")');
  await page.click('#db-view .db-node.profile:has-text("redis") [data-action="console"]');
  await waitFor(async () => /^RedisConsole\d+\.redis$/.test(await activeTab()), 'a console');
  await page.click('.cm-content');
  await page.keyboard.insertText('ZRANGE leaderboard 0 -1 WITHSCORES\nSELECT 1\nSET only-in-db1 yes');
  await page.keyboard.press(`${mod}+Enter`);
  await waitFor(async () => (await page.$$('#db-results .redis-reply-block')).length === 3, 'three replies');
  const first = await page.$$eval('#db-results .redis-reply-block:first-child .redis-reply-line', (els) => els.map((e) => e.textContent));
  assert.deepEqual(first, ['1) "linus"', '2) "7"', '3) "grace"', '4) "25"', '5) "ada"', '6) "40"']);
  assert.match(await page.textContent('#db-connection-button'), /redis · db1/);
  await redis.select(1);
  assert.equal(await redis.get('only-in-db1'), 'yes');
  await redis.select(0);
});

await step('agents: list keys, read each type, show a key or an entry, read the console', async () => {
  const keys = await call('redis_keys', { connection: 'redis', pattern: 'user:*' });
  assert.deepEqual(keys.keys.map((k) => `${k.key}:${k.type}`), ['user:1:hash', 'user:1:profile:string', 'user:2:hash']);
  const zsets = await call('redis_keys', { connection: 'redis', type: 'zset' });
  assert.deepEqual(zsets.keys.map((k) => k.key), ['leaderboard']);
  const hash = await call('redis_read', { connection: 'redis', key: 'user:1' });
  assert.deepEqual([hash.type, hash.size, hash.entries.find((e) => e.field === 'city').value], ['hash', 3, 'London']);
  const list = await call('redis_read', { connection: 'redis', key: 'queue:emails', limit: 2 });
  assert.deepEqual([list.size, list.entries.map((e) => e.value), list.more], [4, ['welcome', 'reset-password'], true]);
  const dbs = await call('db_databases', { connection: 'redis' });
  assert.deepEqual(dbs.databases.map((d) => `${d.name}:${d.keys}`), ['db0:8', 'db1:1']);
  const shown = await call('db_show', { connection: 'redis', key: 'user:1', field: 'email' });
  assert.deepEqual([shown.shown, shown.type, shown.pointedAt.entry.value], ['key', 'hash', 'ada@example.com']);
  await waitFor(() => page.isVisible('.db-modal'), 'the entry');
  assert.equal(await page.isVisible('.redis-page tr.highlight'), true);
  await page.keyboard.press('Escape');
  const ran = await call('redis_command', { connection: 'redis', commands: 'SCARD tags\nTTL session:42', show: true });
  assert.match(ran.shownIn, /^RedisConsole\d+\.redis$/);
  assert.equal(ran.results[0].reply, 3);
  const seen = await call('db_results', {});
  assert.deepEqual(seen.results.map((r) => r.command), ['SCARD tags', 'TTL session:42']);
  await assert.rejects(call('db_query', { connection: 'redis', sql: 'SELECT 1' }), /Redis connection: it has keys, not tables/);
  await assert.rejects(call('redis_read', { connection: 'redis', key: 'nope' }), /does not exist/);
});

await step('a Redis connection with the form: a pasted URL fills it, and it connects', async () => {
  await page.click('#db-view .db-header [data-action="add"]');
  await page.waitForSelector('.db-form');
  await page.fill('.db-form input[name="connectionString"]', 'redis://:longhand-redis@127.0.0.1:16380/0');
  await page.press('.db-form input[name="connectionString"]', 'Tab');
  await waitFor(async () => (await page.inputValue('.db-form input[name="port"]')) === '16380', 'the fields');
  assert.equal(await page.getAttribute('.db-form .db-engine.active', 'data-engine'), 'redis');
  await page.click('.db-form .http-button:has-text("Test Connection")');
  await waitFor(async () => /Connected/.test(await page.textContent('.db-form-result')), 'connected');
  assert.match(await page.textContent('.db-form-result'), /Connected · 2 databases: db0, db1/);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
lh.cleanup();
await redis.flushall();
redis.disconnect();
if (started) compose('stop', 'redis');
console.log(`\n${lh.passed} checks passed.`);
