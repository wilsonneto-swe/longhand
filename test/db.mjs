// Databases end to end: the connections of the open folder (the PostgreSQL and SQL Server
// services of its docker-compose file, its SQLite files) and those added with the form (saved
// encrypted in Longhand's own folder), the Database view, "Select Top 1000" query tabs with the
// results below the editor, the magnifiers (a row, a JSON value as a foldable tree), Edit Data,
// table schemas, and the agent tools. PostgreSQL and SQL Server run from
// test/fixtures/db/docker-compose.yml when Docker is available (LONGHAND_TEST_DOCKER=0 skips
// them); SQLite always runs. Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { launch, mod, has, appDir } from './lib.mjs';

// The test's connections must not go to the user's keychain.
process.env.LONGHAND_PLAIN_KEY = '1';

// --- PostgreSQL and SQL Server in Docker ------------------------------------------------------
const fixtures = path.join(appDir, 'test', 'fixtures', 'db');
const compose = (...args) => spawnSync('docker', ['compose', ...args], { cwd: fixtures, encoding: 'utf8' });
let docker = process.env.LONGHAND_TEST_DOCKER !== '0' && has('docker', ['info']);
let startedContainers = false;
if (docker) {
  const running = compose('ps', '--status', 'running', '-q').stdout.trim().split('\n').filter(Boolean).length;
  if (running < 3) {
    console.log('Starting PostgreSQL and SQL Server (docker compose in test/fixtures/db)...');
    const up = compose('up', '-d', '--wait', '--wait-timeout', '300');
    if (up.status === 0) startedContainers = true;
    else {
      console.log(`  (PostgreSQL and SQL Server skipped: ${(up.stderr || up.stdout).trim().split('\n').pop()})`);
      docker = false;
    }
  }
}
const NO_DOCKER = 'skipped: Docker is not available';

// --- SQLite files ---------------------------------------------------------------------------
function sqliteFile(sql) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-sqlite-'));
  const file = path.join(dir, 'seed.db');
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
  const bytes = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
}
const appDb = sqliteFile(`
  CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, profile TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX users_name ON users (name);
  INSERT INTO users (name, profile) VALUES ('Ada', '{"langs":["en","pt"],"admin":true,"address":{"city":"Lisbon","zip":"1000"}}'), ('Bo', NULL);`);
const secondDb = sqliteFile('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);');

const lh = await launch({
  files: {
    'docker-compose.yml': fs.readFileSync(path.join(fixtures, 'docker-compose.yml'), 'utf8'),
    '.env': fs.readFileSync(path.join(fixtures, '.env'), 'utf8'),
    'app.db': appDb,
    'data/second.sqlite': secondDb, // not at the root: added with the form
  },
});
const { page, call, step, waitFor, workspace, userData } = lh;

// --- helpers -----------------------------------------------------------------------------------
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const treeNode = (kind, label) => page.locator(`#db-view .db-node.${kind}`).filter({ has: page.locator('.tree-label', { hasText: new RegExp(`^${escapeRegExp(label)}$`) }) });
const nodes = () => page.$$eval('#db-view .db-node .tree-label', (els) => els.map((e) => e.textContent));
const nodeAction = async (kind, label, action) => {
  await treeNode(kind, label).hover();
  await treeNode(kind, label).locator(`[data-action="${action}"]`).click();
};
const activeTab = () => page.textContent('.tab.active .tab-label');
const editorText = () => page.$$eval('.cm-content .cm-line', (lines) => lines.map((l) => l.textContent).join('\n'));
const resultTabs = () => page.$$eval('#db-results .db-results-tabs .http-tab', (els) => els.map((e) => `${e.textContent}${e.classList.contains('active') ? '*' : ''}`));
const gridRows = (scope = '#db-results') =>
  page.$$eval(`${scope} .db-table tbody tr`, (trs) => trs.map((tr) => [...tr.querySelectorAll('td:not(.db-rownum)')].map((td) => td.textContent)));
const messages = () => page.$$eval('#db-results .db-message', (els) => els.map((e) => e.textContent));
const box = (selector) => page.$eval(selector, (e) => e.getBoundingClientRect().toJSON());
const visibleKeys = () => page.$$eval('.db-modal .json-key', (els) => els.filter((e) => e.checkVisibility()).map((e) => e.textContent));
const closeModal = async () => {
  await page.keyboard.press('Escape');
  await waitFor(async () => !(await page.isVisible('.db-modal')), 'dialog closed');
};
const editStatus = () => page.textContent('.db-edit-status');
const editCell = async (selector, text) => {
  await page.dblclick(selector);
  await page.waitForSelector(`${selector} .db-cell-input`);
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};
const sqliteRows = (sql) => {
  const db = new DatabaseSync(path.join(workspace, 'app.db'), { readOnly: true });
  try {
    return db.prepare(sql).all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
};
const listFiles = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
const store = () => fs.readFileSync(path.join(userData, 'databases.enc'));

console.log('Longhand databases');

await step('finds the databases of the folder: docker-compose services and SQLite files', async () => {
  const { connections } = await call('db_connections');
  const byName = Object.fromEntries(connections.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(byName), ['postgres', 'sqlserver', 'redis', 'app.db']);
  assert.deepEqual([byName.redis.engine, byName.redis.port], ['Redis', 16380]);
  assert.deepEqual(
    [byName.postgres.engine, byName.postgres.host, byName.postgres.port, byName.postgres.user, byName.postgres.database],
    ['PostgreSQL', '127.0.0.1', 15433, 'longhand', 'appdb']
  );
  assert.deepEqual([byName.sqlserver.engine, byName.sqlserver.port, byName.sqlserver.user], ['SQL Server', 11434, 'sa']);
  assert.match(byName.sqlserver.source, /docker-compose \(docker-compose\.yml · sqlserver\)/);
  assert.deepEqual([byName['app.db'].engine, byName['app.db'].file], ['SQLite', path.join(workspace, 'app.db')]);
  const text = JSON.stringify(connections);
  assert.ok(!text.includes('longhand-pg') && !text.includes('Longhand-Strong') && !text.includes('longhand-redis'), 'passwords are not given out');
  await page.click('#activity-db');
  await waitFor(async () => (await nodes()).length === 4, 'the connections in the Database view');
  assert.deepEqual(await nodes(), ['postgres', 'sqlserver', 'redis', 'app.db']);
});

await step('SQLite: one database, so its tables show right away; a table opens to its columns', async () => {
  await treeNode('profile', 'app.db').click();
  await waitFor(async () => (await nodes()).includes('users'), 'the users table');
  assert.deepEqual(await nodes(), ['postgres', 'sqlserver', 'redis', 'app.db', 'users']);
  await treeNode('table', 'users').click();
  await waitFor(async () => (await nodes()).includes('profile'), 'its columns');
  const columns = await page.$$eval('#db-view .db-node.column', (els) => els.map((e) => `${e.querySelector('.tree-label').textContent} ${e.querySelector('.db-node-description').textContent}`));
  assert.deepEqual(columns, ['id INTEGER, not null', 'name TEXT, not null', 'profile TEXT', 'created TEXT']);
  assert.equal(await page.locator('#db-view .db-node.column').first().locator('.codicon-key').count(), 1, 'the primary key');
  await treeNode('table', 'users').click();
});

await step('double-click a table: "Select Top 1000" in a query tab, with the rows below the editor', async () => {
  await treeNode('table', 'users').dblclick();
  await waitFor(async () => (await gridRows()).length === 2, 'two rows');
  assert.equal(await activeTab(), 'SQLQuery1.sql');
  assert.equal(await editorText(), 'SELECT * FROM "users" LIMIT 1000;');
  const rows = await gridRows();
  assert.deepEqual(rows.map((r) => r.slice(0, 3)), [
    ['1', 'Ada', '{"langs":["en","pt"],"admin":true,"address":{"city":"Lisbon","zip":"1000"}}'],
    ['2', 'Bo', 'NULL'],
  ]);
  assert.deepEqual(await resultTabs(), ['Result 1*', 'Messages']);
  assert.match(await page.textContent('#db-results .db-results-summary'), /^2 rows · \d+ ms$/);
  // Below the editor.
  const [editorBox, resultsBox] = [await box('#editor-container'), await box('#db-results')];
  assert.ok(resultsBox.y >= editorBox.y + editorBox.height - 1 && Math.abs(resultsBox.x - editorBox.x) < 2, `${JSON.stringify(editorBox)} ${JSON.stringify(resultsBox)}`);
  // Its connection: next to the run button and in the status bar.
  assert.equal(await page.textContent('#db-connection-button'), 'app.db · main');
  assert.match(await page.textContent('#statusbar-right'), /SQL.*app\.db · main/);
});

await step('the magnifier opens a row; a JSON value opens as a tree that folds', async () => {
  await page.click('#db-results tbody tr:nth-child(1) .db-rownum .db-cell-button');
  await waitFor(() => page.isVisible('.db-modal'), 'the row');
  assert.equal(await page.textContent('.db-modal-title'), 'Row 1');
  assert.deepEqual(await page.$$eval('.db-modal .db-row-field', (els) => els.map((e) => e.dataset.column)), ['id', 'name', 'profile', 'created']);
  assert.equal(await page.locator('.db-row-field[data-column="profile"] .json-tree').count(), 1, 'the JSON column as a tree');
  await closeModal();
  await page.click('#db-results tbody tr:nth-child(1) td.json .db-cell-button');
  await waitFor(() => page.isVisible('.db-modal .json-tree'), 'the JSON');
  assert.equal(await page.textContent('.db-modal-title'), 'profile · row 1');
  assert.deepEqual(await visibleKeys(), ['"langs"', '0', '1', '"admin"', '"address"', '"city"', '"zip"']);
  await page.locator('.db-modal .json-head').filter({ has: page.locator('.json-key', { hasText: '"address"' }) }).click();
  assert.deepEqual(await visibleKeys(), ['"langs"', '0', '1', '"admin"', '"address"'], 'address folded');
  await page.click('.db-modal .http-button:has-text("Collapse All")');
  assert.deepEqual(await visibleKeys(), ['"langs"', '"admin"', '"address"']);
  await page.click('.db-modal .http-button:has-text("Expand All")');
  assert.equal((await visibleKeys()).length, 7);
  await closeModal();
});

await step(`${mod}+Enter runs the query, or the selection: result sets and messages`, async () => {
  await call('db_show', { connection: 'app.db', sql: 'SELECT count(*) AS n FROM users;\nUPDATE users SET name = name WHERE id = 1;\nSELECT name FROM users ORDER BY id;' });
  await waitFor(async () => (await activeTab()) === 'SQLQuery2.sql', 'the query tab');
  assert.equal(await page.isVisible('#db-results'), false, 'not run yet');
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+Enter`);
  await waitFor(async () => (await resultTabs()).length === 3, 'two result sets and the messages');
  assert.deepEqual(await resultTabs(), ['Result 1*', 'Result 2', 'Messages']);
  assert.deepEqual(await gridRows(), [['2']]);
  await page.click('#db-results .http-tab[data-result="messages"]');
  const lines = await messages();
  assert.deepEqual(lines.slice(0, 3), ['SELECT · 1 row', 'UPDATE · 1 row affected', 'SELECT · 2 rows']);
  assert.match(lines[3], /^Done in \d+ ms\.$/);
  // Only the selection runs.
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+Home`);
  await page.keyboard.press('Shift+End');
  await page.keyboard.press(`${mod}+Enter`);
  await waitFor(async () => (await resultTabs()).length === 2, 'one result set');
  assert.deepEqual(await resultTabs(), ['Result 1*', 'Messages']);
});

await step('F5 runs the query of a SQL tab; errors show in Messages', async () => {
  await call('db_show', { connection: 'app.db', sql: 'SELECT * FROM nope' });
  await waitFor(async () => (await activeTab()) === 'SQLQuery3.sql', 'the query tab');
  await page.click('.cm-content');
  await page.keyboard.press('F5');
  await waitFor(() => page.isVisible('#db-results .db-message.error'), 'the error');
  assert.match(await page.textContent('#db-results .db-message.error'), /no such table: nope/);
  assert.deepEqual(await resultTabs(), ['Messages*']);
  assert.equal(await page.getAttribute('#db-results .http-tab[data-result="messages"]', 'class'), 'http-tab active failed');
});

await step('SQL completion knows the tables of the connection', async () => {
  await call('db_show', { connection: 'app.db', sql: 'SELECT * FROM ' });
  await waitFor(async () => (await activeTab()) === 'SQLQuery4.sql', 'the query tab');
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type('us');
  assert.ok((await lh.completions()).includes('users'));
  await page.keyboard.press('Escape');
});

await step('Edit Data: change a cell, add a row, save; then delete it', async () => {
  await nodeAction('table', 'users', 'editData');
  await waitFor(async () => (await gridRows('.db-edit')).length === 2, 'the rows');
  assert.equal(await activeTab(), 'users (edit)');
  assert.equal(await editStatus(), '2 rows');
  await editCell('.db-edit tbody tr:nth-child(2) td[data-col="1"]', 'Bob');
  await waitFor(async () => (await editStatus()) === '1 pending change', 'one change');
  assert.match(await page.getAttribute('.db-edit tbody tr:nth-child(2) td[data-col="1"]', 'class'), /\bedited\b/);
  await page.click('.db-edit .http-button:has-text("Add Row")');
  assert.deepEqual((await gridRows('.db-edit'))[2], ['(auto)', '(default)', '(default)', '(default)'], 'the key comes from the database');
  await editCell('.db-edit tbody tr.inserted td[data-col="1"]', 'Cy');
  await editCell('.db-edit tbody tr.inserted td[data-col="2"]', '{"vip":true}');
  await waitFor(async () => (await editStatus()) === '2 pending changes', 'two changes');
  await page.click('.db-edit .http-button:has-text("Save Changes")');
  await waitFor(async () => (await editStatus()) === '3 rows', 'saved and read again');
  assert.deepEqual(sqliteRows('SELECT id, name, profile FROM users ORDER BY id'), [
    { id: 1, name: 'Ada', profile: '{"langs":["en","pt"],"admin":true,"address":{"city":"Lisbon","zip":"1000"}}' },
    { id: 2, name: 'Bob', profile: null },
    { id: 3, name: 'Cy', profile: '{"vip":true}' },
  ]);
  await page.click('.db-edit tbody tr:nth-child(3) td[data-col="1"]');
  await page.click('.db-edit .http-button:has-text("Delete Row")');
  await waitFor(async () => (await editStatus()) === '1 pending change', 'the delete');
  assert.equal(await page.getAttribute('.db-edit tbody tr:nth-child(3)', 'class'), 'deleted');
  await page.click('.db-edit .http-button:has-text("Save Changes")');
  await waitFor(async () => (await editStatus()) === '2 rows', 'deleted');
  assert.deepEqual(sqliteRows('SELECT name FROM users ORDER BY id'), [{ name: 'Ada' }, { name: 'Bob' }]);
});

await step('the schema of a table: columns, keys and indexes', async () => {
  await nodeAction('table', 'users', 'schema');
  await waitFor(() => page.isVisible('.db-schema'), 'the schema');
  assert.equal(await activeTab(), 'users (schema)');
  const rows = await page.$$eval('.db-schema tr[data-column]', (trs) => trs.map((tr) => [...tr.children].slice(1).map((td) => td.textContent)));
  assert.deepEqual(rows, [
    ['id', 'INTEGER', 'no', '', 'PK · identity'],
    ['name', 'TEXT', 'no', '', ''],
    ['profile', 'TEXT', 'yes', '', ''],
    ['created', 'TEXT', 'yes', 'CURRENT_TIMESTAMP', ''],
  ]);
  assert.match(await page.textContent('.db-indexes'), /users_name/);
});

await step('adds a connection with the form: saved encrypted in Longhand’s folder, nothing in the project', async () => {
  const before = listFiles(workspace);
  await page.click('#db-view .db-header [data-action="add"]');
  await waitFor(() => page.isVisible('.db-form'), 'the form');
  assert.equal(await activeTab(), 'New Connection');
  await page.click('.db-engine[data-engine="sqlite"]');
  await page.fill('.db-form input[name="name"]', 'Second');
  await page.fill('.db-form input[name="file"]', path.join(workspace, 'data', 'second.sqlite'));
  await page.click('.db-form .http-button:has-text("Test Connection")');
  await waitFor(async () => /Connected/.test(await page.textContent('.db-form-result')), 'tested');
  assert.equal(await page.textContent('.db-form-result'), 'Connected · 1 database: main');
  await page.click('.db-form .db-save');
  await waitFor(async () => (await nodes()).includes('Second'), 'in the Database view');
  assert.equal(await page.isVisible('.db-form'), false, 'the form closes');
  assert.deepEqual(await nodes(), ['Second', 'postgres', 'sqlserver', 'redis', 'app.db', 'users']);
  const saved = store();
  assert.equal(saved.subarray(0, 5).toString(), 'LHDB1');
  assert.ok(!saved.includes('Second') && !saved.includes('second.sqlite'), 'encrypted');
  assert.equal(fs.readFileSync(path.join(userData, 'databases.key')).subarray(0, 4).toString(), 'PLK1', 'the test key (the app uses the keychain)');
  assert.deepEqual(listFiles(workspace), before, 'nothing written in the project');
  // Its tables, straight away (one database).
  await treeNode('profile', 'Second').click();
  await waitFor(async () => (await nodes()).includes('notes'), 'its tables');
});

await step('PostgreSQL (docker-compose): several databases to pick from, then their tables', async () => {
  if (!docker) return NO_DOCKER;
  // Seeded through the agent tool, as an agent would.
  await call('db_query', {
    connection: 'postgres',
    sql: `DROP TABLE IF EXISTS orders, customers CASCADE;
CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, email text UNIQUE);
CREATE TABLE orders (id serial PRIMARY KEY, customer_id int REFERENCES customers (id), total numeric(10, 2), data jsonb, created timestamptz NOT NULL DEFAULT now());
INSERT INTO customers (name, email) VALUES ('Ada', 'ada@example.com'), ('Bo', 'bo@example.com');
INSERT INTO orders (customer_id, total, data) VALUES (1, 42.50, '{"gift": false, "items": [{"sku": "A1", "qty": 2}]}'), (2, 8.25, NULL);`,
  });
  await treeNode('profile', 'postgres').click();
  await waitFor(async () => (await nodes()).includes('appdb'), 'the databases');
  assert.deepEqual(await page.$$eval('#db-view .db-node.database', (els) => els.map((e) => e.textContent)), ['appdbdefault', 'postgres']);
  await treeNode('database', 'appdb').click();
  await waitFor(async () => (await nodes()).includes('public.orders'), 'the tables');
  assert.ok((await nodes()).includes('public.customers'));
  await treeNode('table', 'public.orders').click();
  await waitFor(async () => (await nodes()).includes('customer_id'), 'the columns');
  assert.match(await treeNode('column', 'customer_id').textContent(), /integer → public\.customers\(id\)/);
});

await step('PostgreSQL: jsonb opens as JSON; Edit Data saves', async () => {
  if (!docker) return NO_DOCKER;
  await nodeAction('table', 'public.orders', 'select');
  await waitFor(async () => (await gridRows()).length === 2, 'the rows');
  assert.equal(await editorText(), 'SELECT * FROM "public"."orders" LIMIT 1000;');
  assert.equal(await page.textContent('#db-connection-button'), 'postgres · appdb');
  await page.click('#db-results tbody tr:nth-child(1) td.json .db-cell-button');
  await waitFor(() => page.isVisible('.db-modal .json-tree'), 'the JSON');
  assert.deepEqual(await visibleKeys(), ['"gift"', '"items"', '0']);
  await closeModal();
  await nodeAction('table', 'public.orders', 'editData');
  await waitFor(async () => (await gridRows('.db-edit')).length === 2, 'the rows');
  await editCell('.db-edit tbody tr:nth-child(2) td[data-col="2"]', '9.75');
  await page.click('.db-edit .http-button:has-text("Save Changes")');
  await waitFor(async () => (await editStatus()) === '2 rows', 'saved');
  const { results } = await call('db_query', { connection: 'postgres', sql: 'SELECT total FROM orders WHERE id = 2' });
  assert.equal(results[0].rows[0].total, '9.75');
});

await step('PostgreSQL with the form: a pasted connection string fills it; the password is encrypted', async () => {
  if (!docker) return NO_DOCKER;
  await page.click('#db-view .db-header [data-action="add"]');
  await waitFor(() => page.isVisible('.db-form'), 'the form');
  await page.fill('.db-form input[name="connectionString"]', 'postgres://longhand:longhand-pg@127.0.0.1:15433/appdb');
  await page.press('.db-form input[name="connectionString"]', 'Tab');
  await waitFor(async () => (await page.inputValue('.db-form input[name="host"]')) === '127.0.0.1', 'the fields');
  const fields = {};
  for (const name of ['port', 'user', 'password', 'database', 'name']) fields[name] = await page.inputValue(`.db-form input[name="${name}"]`);
  assert.deepEqual(fields, { port: '15433', user: 'longhand', password: 'longhand-pg', database: 'appdb', name: 'appdb' });
  await page.fill('.db-form input[name="name"]', 'Orders DB');
  await page.click('.db-form .http-button:has-text("Test Connection")');
  await waitFor(async () => /Connected/.test(await page.textContent('.db-form-result')), 'tested');
  assert.equal(await page.textContent('.db-form-result'), 'Connected · 2 databases: appdb, postgres');
  await page.click('.db-form .db-save');
  await waitFor(async () => (await nodes()).includes('Orders DB'), 'saved');
  assert.ok(!store().includes('longhand-pg'), 'the password is encrypted');
  const { connections } = await call('db_connections');
  assert.deepEqual(connections.find((c) => c.name === 'Orders DB'), { name: 'Orders DB', id: connections.find((c) => c.name === 'Orders DB').id, engine: 'PostgreSQL', source: 'saved by the user', host: '127.0.0.1', port: 15433, user: 'longhand', database: 'appdb' });
});

await step('SQL Server (docker-compose): GO batches, identity columns, Edit Data', async () => {
  if (!docker) return NO_DOCKER;
  await call('db_query', { connection: 'sqlserver', database: 'master', sql: "IF DB_ID('shop') IS NULL CREATE DATABASE shop" });
  await call('db_query', {
    connection: 'sqlserver',
    database: 'shop',
    sql: `IF OBJECT_ID('dbo.products') IS NOT NULL DROP TABLE dbo.products;
CREATE TABLE dbo.products (id int IDENTITY(1, 1) PRIMARY KEY, name nvarchar(100) NOT NULL, price decimal(10, 2) NULL, attrs nvarchar(max) NULL);
INSERT INTO dbo.products (name, price, attrs) VALUES (N'Lamp', 19.90, N'{"color":"red","tags":["home","light"]}'), (N'Desk', 120.00, NULL);`,
  });
  const { databases } = await call('db_databases', { connection: 'sqlserver' });
  assert.ok(databases.includes('shop'), databases.join(', '));
  await treeNode('profile', 'sqlserver').click();
  // One user database: its tables right away (with more, pick shop).
  if (databases.length > 1) {
    await waitFor(async () => (await nodes()).includes('shop'), 'the databases');
    await treeNode('database', 'shop').click();
  }
  await waitFor(async () => (await nodes()).includes('dbo.products'), 'the tables');
  const res = await call('db_query', { connection: 'sqlserver', database: 'shop', sql: 'SELECT COUNT(*) AS n FROM dbo.products\nGO\nSELECT name, attrs FROM dbo.products ORDER BY id' });
  assert.deepEqual(res.results.map((r) => r.rows), [[{ n: 2 }], [{ name: 'Lamp', attrs: '{"color":"red","tags":["home","light"]}' }, { name: 'Desk', attrs: null }]]);
  await nodeAction('table', 'dbo.products', 'editData');
  await waitFor(async () => (await gridRows('.db-edit')).length === 2, 'the rows');
  await page.click('.db-edit .http-button:has-text("Add Row")');
  assert.equal((await gridRows('.db-edit'))[2][0], '(auto)', 'the identity column');
  await editCell('.db-edit tbody tr.inserted td[data-col="1"]', 'Chair');
  await editCell('.db-edit tbody tr.inserted td[data-col="2"]', '45.5');
  await page.click('.db-edit .http-button:has-text("Save Changes")');
  await waitFor(async () => (await editStatus()) === '3 rows', 'saved');
  const after = await call('db_query', { connection: 'sqlserver', database: 'shop', sql: 'SELECT TOP 1 id, name, price FROM dbo.products ORDER BY id DESC' });
  assert.deepEqual(after.results[0].rows, [{ id: 3, name: 'Chair', price: 45.5 }]);
});

await step('agents list connections, databases, tables and schemas', async () => {
  assert.deepEqual(await call('db_tables', { connection: 'app.db' }), { connection: 'app.db', database: 'main', tables: ['users'] });
  const users = await call('db_describe', { connection: 'app.db', table: 'users' });
  assert.deepEqual(users.columns.map((c) => `${c.name} ${c.type}${c.nullable ? '' : ' not null'}`), ['id INTEGER not null', 'name TEXT not null', 'profile TEXT', 'created TEXT']);
  assert.deepEqual(users.primaryKey, ['id']);
  assert.deepEqual(users.indexes.map((i) => i.name), ['users_name']);
  await assert.rejects(call('db_describe', { connection: 'app.db', table: 'nope' }), /No table "nope" in main\. Tables: users\./);
  await assert.rejects(call('db_tables', { connection: 'nope' }), /No database connection "nope"\. Connections: Second, .*app\.db/);
  if (docker) {
    assert.deepEqual(await call('db_databases', { connection: 'postgres' }), { connection: 'postgres', engine: 'PostgreSQL', databases: ['appdb', 'postgres'], default: 'appdb' });
    const orders = await call('db_describe', { connection: 'postgres', table: 'orders' });
    assert.equal(orders.table, 'public.orders');
    assert.deepEqual(orders.foreignKeys.map((f) => `${f.column} → ${f.references}`), ['customer_id → public.customers(id)']);
  }
});

await step('agents run SQL: rows as objects, or on screen for the user', async () => {
  const res = await call('db_query', { connection: 'app.db', sql: 'SELECT id, name FROM users ORDER BY id; SELECT 1 AS id, 2 AS id' });
  assert.deepEqual(res.results[0].rows, [{ id: 1, name: 'Ada' }, { id: 2, name: 'Bob' }]);
  assert.deepEqual(res.results[1].rows, [{ id: 1, id_2: 2 }], 'repeated column names');
  const limited = await call('db_query', { connection: 'app.db', sql: 'SELECT * FROM users', max_rows: 1 });
  assert.deepEqual([limited.results[0].rows.length, limited.results[0].rowCount, limited.results[0].truncated], [1, 2, true]);
  const changed = await call('db_query', { connection: 'app.db', sql: "UPDATE users SET name = 'Ada' WHERE id = 1" });
  assert.deepEqual(changed.results, [{ command: 'UPDATE', affected: 1 }]);
  const shown = await call('db_query', { connection: 'app.db', sql: 'SELECT name FROM users ORDER BY id', show: true });
  assert.match(shown.shownIn, /^SQLQuery\d+\.sql$/);
  await waitFor(async () => (await activeTab()) === shown.shownIn, 'the query tab in front');
  assert.deepEqual(await gridRows(), [['Ada'], ['Bob']]);
  await assert.rejects(call('db_query', { connection: 'app.db', sql: 'SELECT * FROM nope', show: true }), /no such table: nope \(shown to the user in SQLQuery\d+\.sql\)/);
});

await step('agents read the query results the user sees', async () => {
  // The user writes and runs a query; the agent reads what is on screen.
  await call('db_show', { connection: 'app.db', sql: 'SELECT name, profile FROM users ORDER BY id' });
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+Enter`);
  await waitFor(async () => (await gridRows()).length === 2, 'the results');
  const seen = await call('db_results', {});
  assert.equal(seen.visible, true);
  assert.equal(seen.text, 'SELECT name, profile FROM users ORDER BY id');
  assert.deepEqual([seen.connection, seen.database], ['app.db', 'main']);
  assert.deepEqual(seen.results[0].rows.map((r) => r.name), ['Ada', 'Bob']);
  const first = await call('db_results', { tab: 'SQLQuery1.sql' });
  assert.deepEqual(first.results[0].rows.map((r) => r.name), ['Ada', 'Bo'], 'as the user saw them then');
  assert.equal(first.visible, false);
  const state = await call('get_state');
  assert.deepEqual([state.database.query, state.database.connection, state.database.lastRun], [seen.tab, 'app.db', '2 rows']);
});

await step('agents show data: a table, a row, a JSON value, a column, the schema, Edit Data, a query', async () => {
  await page.click('#activity-explorer');
  const data = await call('db_show', { connection: 'app.db', table: 'users', row: 0, column: 'profile' });
  assert.deepEqual([data.shown, data.rows, data.pointedAt], ['data', 2, { row: 0, column: 'profile', shownAs: 'json' }]);
  await waitFor(() => page.isVisible('.db-modal .json-tree'), 'the JSON');
  assert.equal(await page.textContent('.db-modal-title'), 'profile · row 1');
  assert.equal(await page.isVisible('#db-view'), true, 'the Database view');
  await closeModal();
  await call('db_show', { connection: 'app.db', table: 'users', row: 1, column: 'name' });
  await waitFor(() => page.isVisible('.db-modal .db-row-field.focused'), 'the row');
  assert.equal(await page.textContent('.db-modal-title'), 'Row 2');
  assert.equal(await page.getAttribute('.db-modal .db-row-field.focused', 'data-column'), 'name');
  await closeModal();
  const column = await call('db_show', { connection: 'app.db', table: 'users', column: 'created' });
  assert.deepEqual(column.pointedAt, { column: 'created', shownAs: 'column' });
  assert.equal(await page.textContent('#db-results th.highlight'), 'created');
  const schema = await call('db_show', { connection: 'app.db', table: 'users', view: 'schema', column: 'profile' });
  assert.deepEqual([schema.shown, schema.column], ['schema', 'profile']);
  assert.equal(await page.getAttribute('.db-schema tr.highlight', 'data-column'), 'profile');
  const edit = await call('db_show', { connection: 'app.db', table: 'users', view: 'edit', row: 0 });
  assert.deepEqual([edit.shown, edit.editable, edit.pointedAt.shownAs], ['edit', true, 'row']);
  assert.equal(await activeTab(), 'users (edit)');
  await waitFor(() => page.isVisible('.db-modal'), 'the row');
  await closeModal();
  await call('db_show', { connection: 'app.db', table: 'users', row: 0, column: 'profile' });
  await waitFor(() => page.isVisible('.db-modal'), 'the JSON');
  const query = await call('db_show', { connection: 'app.db', sql: 'SELECT 42 AS answer' });
  assert.equal(query.ran, false);
  assert.equal(await page.isVisible('.db-modal'), false, 'a dialog closes with the tab it belongs to');
  await waitFor(async () => (await activeTab()) === query.tab, 'the query');
  assert.equal(await editorText(), 'SELECT 42 AS answer');
  assert.equal(await page.isVisible('#db-results'), false, 'left for the user to run');
  await assert.rejects(call('db_show', { connection: 'app.db', table: 'users', column: 'nope' }), /No column "nope"\. Columns: id, name, profile, created\./);
});

await step('File → New SQL Query opens on the connection of the last query', async () => {
  // As the menu item does (the native menu sends the command to the window).
  await lh.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('command', 'db.newQuery'));
  await waitFor(async () => /^SQLQuery\d+\.sql$/.test(await activeTab()) && (await editorText()) === '', 'a new query tab');
  await waitFor(async () => (await page.textContent('#db-connection-button')) === 'app.db · main', 'bound to app.db');
  assert.match(await page.textContent('#statusbar-right'), /app\.db · main/);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await step('saved connections come back after a restart', async () => {
  await lh.close();
  const again = await launch({ workspace, userData });
  try {
    const { connections } = await again.call('db_connections');
    const saved = connections.filter((c) => c.source === 'saved by the user').map((c) => c.name);
    assert.deepEqual(saved, docker ? ['Second', 'Orders DB'] : ['Second']);
  } finally {
    await again.close();
    again.cleanup();
  }
});

fs.rmSync(lh.claudeDir, { recursive: true, force: true });
if (startedContainers) compose('down', '-v');
console.log(`\n${lh.passed} checks passed.`);
