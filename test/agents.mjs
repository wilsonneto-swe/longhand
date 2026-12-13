// Agents end to end: the stdio MCP server and CLI (bin/longhand.mjs), the tools that read and
// edit through the editor, run commands in the terminal, comment and highlight, show diffs;
// and Claude Code's IDE connection (/ide): lock file, auth, openDiff, selection, @-mentions.
// Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, execSync } from 'node:child_process';
import WebSocket from 'ws';
import { launch, mod, appDir, sleep, resultsDir } from './lib.mjs';

// Claude Desktop's settings, as a user has them (another server, another setting): Connect an Agent adds Longhand.
const desktopDir = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-desktop-'));
const desktopConfig = path.join(desktopDir, 'claude_desktop_config.json');
fs.writeFileSync(desktopConfig, JSON.stringify({ mcpServers: { other: { command: 'other-server', args: [] } }, globalShortcut: 'Ctrl+Space' }, null, 2));
process.env.LONGHAND_CLAUDE_DESKTOP_CONFIG = desktopConfig;

const lh = await launch({ git: true, files: { 'notes.txt': 'first\n' } });
const { app, page, call, step, waitFor, open, file, workspace, userData, claudeDir } = lh;
const editorText = () => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((l) => l.textContent).join('\n'));
const cli = (...args) => spawnSync(process.execPath, [path.join(appDir, 'bin', 'longhand.mjs'), ...args], { cwd: workspace, encoding: 'utf8', env: { ...process.env, LONGHAND_USER_DATA: userData, LONGHAND_NO_LAUNCH: '1' } });
/** Click a native menu item by its label, as a person would. */
const menu = (label) =>
  app.evaluate(({ Menu, BrowserWindow }, wanted) => {
    const find = (items) => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const found = item.submenu && find(item.submenu.items);
        if (found) return found;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu().items);
    if (!item) throw new Error(`No menu item "${wanted}"`);
    item.click(undefined, BrowserWindow.getAllWindows()[0]);
  }, label);

console.log('Longhand and agents');

// --- the MCP server on stdio -------------------------------------------------------------

const mcp = spawn(process.execPath, [path.join(appDir, 'bin', 'longhand.mjs'), 'mcp'], { cwd: workspace, env: { ...process.env, LONGHAND_USER_DATA: userData, LONGHAND_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
const mcpPending = new Map();
readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
  const message = JSON.parse(line);
  mcpPending.get(message.id)?.(message);
  mcpPending.delete(message.id);
});
let mcpId = 1;
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = mcpId++;
    mcpPending.set(id, resolve);
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
const tool = async (name, args = {}) => {
  const response = await rpc('tools/call', { name, arguments: args });
  if (response.result.isError) throw new Error(response.result.content[0].text);
  return JSON.parse(response.result.content[0].text);
};

await step('the MCP server lists the tools and reaches the app', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'longhand');
  assert.match(init.result.instructions, /no AI of its own/);
  const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  for (const name of ['get_state', 'read_file', 'edit_file', 'run_in_terminal', 'read_terminal', 'annotate', 'highlight', 'show_diff', 'show_changes', 'get_diagnostics', 'run', 'debug_attach', 'debug_control', 'http_send', 'db_query', 'db_show', 'db_results']) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
  const state = await tool('get_state');
  assert.equal(state.folder, workspace);
  await waitFor(async () => /test-agent \(MCP\)/.test(await page.evaluate(() => document.querySelector('#statusbar-left .agent-status')?.title || '')), 'agent shown in the status bar');
});

await step('reads the folder tree and files (relative paths, unsaved edits included)', async () => {
  const tree = (await tool('list_files', { depth: 2 })).tree.split('\n');
  assert.ok(tree.includes('src/') && tree.includes('  utils/') && tree.includes('util.js'), tree.join('\n'));
  const read = await tool('read_file', { path: 'util.js', startLine: 4, endLine: 5 });
  assert.equal(read.content, '4\texport function isWord(value) {\n5\t  return typeof value === "string" && PATTERN.test(value);');
});

await step('edits through the editor: visible, unsaved, undoable; then saved', async () => {
  const result = await tool('edit_file', { path: 'util.js', edits: [{ old_text: '// Utility helpers', new_text: '// Utility helpers (agent)' }] });
  assert.equal(result.unsaved, true);
  await waitFor(async () => (await editorText()).startsWith('// Utility helpers (agent)'), 'edit shown in the editor');
  assert.ok(await page.$('.tab.active.dirty'), 'tab marked unsaved');
  assert.match(fs.readFileSync(file('util.js'), 'utf8'), /^\/\/ Utility helpers\n/, 'disk unchanged');
  assert.match((await tool('read_file', { path: 'util.js', startLine: 1, endLine: 1 })).content, /\(agent\)/, 'read_file sees the unsaved text');
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+z`);
  await waitFor(async () => (await editorText()).startsWith('// Utility helpers\n'), 'undone with Cmd/Ctrl+Z');
  await tool('edit_file', { path: 'util.js', edits: [{ old_text: '(a, b) => a + b', new_text: '(total, n) => total + n' }], save: true });
  assert.match(fs.readFileSync(file('util.js'), 'utf8'), /\(total, n\) => total \+ n/);
  await assert.rejects(tool('edit_file', { path: 'util.js', edits: [{ old_text: 'not there', new_text: 'x' }] }), /was not found/);
});

await step('creates, renames and trashes files', async () => {
  await tool('create_path', { path: 'docs/guide.md', content: '# Guide\n' });
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}docs"]`);
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'guide.md', 'new file opened');
  await tool('rename_path', { path: 'docs/guide.md', newPath: 'docs/manual.md' });
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'manual.md', 'tab follows the rename');
  await tool('delete_path', { path: 'docs/manual.md' });
  assert.equal(fs.existsSync(file('docs', 'manual.md')), false);
});

await step('runs commands in a terminal and reads it; types into a running program', async () => {
  const run = await tool('run_in_terminal', { command: 'echo agent-$((6*7))', wait_seconds: 10 });
  assert.equal(run.finished, true);
  assert.match(run.output, /agent-42/);
  const prompt = await tool('run_in_terminal', { command: 'read answer; echo got-$answer', wait_seconds: 1 });
  assert.equal(prompt.finished, false, 'still waiting for input');
  await tool('send_to_terminal', { text: 'yes', key: 'enter' });
  await waitFor(async () => /got-yes/.test((await tool('read_terminal', { lines: 5 })).output), 'program got the input');
  const list = await tool('list_terminals');
  assert.equal(list.length, 1);
  assert.equal(list[0].busy, false);
});

await step('comments and highlights lines; reads the user’s replies and comments back', async () => {
  await tool('annotate', { annotations: [{ path: 'util.js', line: 4, endLine: 6, kind: 'rationale', title: 'Why a regex', text: 'Keeps `isWord` cheap.' }] });
  await tool('highlight', { highlights: [{ path: 'util.js', line: 8, kind: 'warning', label: 'renamed' }] });
  await page.waitForSelector('.lh-card:has-text("Why a regex")');
  await page.waitForSelector('.lh-ann-label:has-text("renamed")');
  await page.click('.lh-card .lh-button:has-text("Reply")');
  await page.keyboard.type('Thanks, makes sense');
  await page.keyboard.press(`${mod}+Enter`);
  await page.waitForSelector('.lh-reply:has-text("Thanks, makes sense")');
  // The user's own comment on lines (Agent > Add Comment).
  await open('util.js', { line: 10 });
  await page.keyboard.press(`${mod}+Alt+Slash`);
  await page.waitForSelector('.lh-compose textarea');
  await page.keyboard.type('Should this log go?');
  await page.keyboard.press(`${mod}+Enter`);
  await page.waitForSelector('.lh-card.from-user');
  const comments = (await tool('get_comments')).comments;
  assert.deepEqual(comments.find((c) => c.title === 'Why a regex').replies, [{ author: 'user', text: 'Thanks, makes sense' }]);
  const mine = comments.find((c) => c.author === 'user');
  assert.equal(mine.text, 'Should this log go?');
  assert.match(mine.code, /^console\.log\(isWord/);
  await page.screenshot({ path: path.join(resultsDir, 'comments.png') });
  assert.equal((await tool('clear_annotations')).removed, 3);
  await waitFor(async () => !(await page.$('.lh-card')), 'cards removed');
});

// --- diffs -----------------------------------------------------------------------------------

await step('File > Compare with HEAD shows the file against the last commit', async () => {
  await open('util.js');
  await menu('Compare with HEAD');
  await waitFor(async () => (await page.textContent('.tab.active')).includes('HEAD ↔ Working Tree'), 'compare tab');
  await page.waitForSelector('.cm-deletedChunk');
  assert.match(await page.textContent('.cm-deletedChunk'), /\(a, b\) => a \+ b/);
  const result = await tool('show_diff', { path: 'util.js' });
  assert.deepEqual([result.additions, result.deletions], [1, 1]);
  assert.deepEqual(result.hunks, [{ oldStart: 8, oldLines: 1, newStart: 8, newLines: 1 }]);
  await page.screenshot({ path: path.join(resultsDir, 'compare.png') });
});

await step('Compare with Revision... picks a commit', async () => {
  fs.writeFileSync(file('notes.txt'), 'second\n');
  execSync('git -c user.name=test -c user.email=test@example.com commit -q -m second -- notes.txt', { cwd: workspace });
  await open('notes.txt');
  await menu('Compare with Revision...');
  await page.waitForSelector('.quick-input-item:has-text("init")');
  await page.keyboard.type('init');
  await page.keyboard.press('Enter');
  await waitFor(async () => /↔ Working Tree/.test(await page.textContent('.tab.active')), 'compared with the first commit');
  assert.match(await page.textContent('.cm-deletedChunk'), /first/);
});

await step('File > Show All Changes: what changed, as git diff prints it (untracked files too)', async () => {
  fs.writeFileSync(file('new.txt'), 'brand new\n');
  await menu('Show All Changes');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'Changes.diff', 'changes tab');
  const text = await editorText();
  assert.match(text, /diff --git a\/util\.js b\/util\.js/);
  assert.match(text, /^-export const sum = \(\.\.\.numbers\) => numbers\.reduce\(\(a, b\) => a \+ b, 0\);$/m);
  assert.match(text, /^\+\+\+ b\/new\.txt$/m);
  const changes = await tool('show_changes');
  assert.deepEqual(changes.files.map((f) => `${f.status} ${f.path}`).sort(), ['A new.txt', 'M util.js']);
});

// --- Claude Code's IDE connection (/ide) -----------------------------------------------------

const lockDir = path.join(claudeDir, 'ide');
let ws;
let port;
const notes = [];
const idePending = new Map();
let ideId = 1;
const ideRpc = (method, params) =>
  new Promise((resolve) => {
    const id = ideId++;
    idePending.set(id, resolve);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
const ideTool = async (name, args = {}) => (await ideRpc('tools/call', { name, arguments: args })).result.content.map((c) => c.text);

await step('/ide: writes a lock file and refuses connections without its token', async () => {
  const locks = fs.readdirSync(lockDir);
  assert.equal(locks.length, 1);
  port = Number(locks[0].replace('.lock', ''));
  const lock = JSON.parse(fs.readFileSync(path.join(lockDir, locks[0]), 'utf8'));
  assert.equal(lock.ideName, 'Longhand');
  assert.equal(lock.transport, 'ws');
  assert.deepEqual(lock.workspaceFolders, [workspace]);
  assert.match(lock.authToken, /^[0-9a-f]{32}$/);
  assert.equal((fs.statSync(path.join(lockDir, locks[0])).mode & 0o777).toString(8), '600');
  const refused = await new Promise((resolve) => {
    const bad = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-claude-code-ide-authorization': 'wrong' } });
    bad.on('error', (err) => resolve(err.message));
    bad.on('open', () => resolve('accepted'));
  });
  assert.match(refused, /401/);
  ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-claude-code-ide-authorization': lock.authToken } });
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (message.id && idePending.has(message.id)) {
      idePending.get(message.id)(message);
      idePending.delete(message.id);
    } else if (message.method) notes.push(message);
  });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
});

await step('/ide: Claude Code’s handshake and tools; shown in the status bar', async () => {
  const init = await ideRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } });
  assert.equal(init.result.serverInfo.name, 'longhand');
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'ide_connected', params: { pid: process.pid } }));
  const names = (await ideRpc('tools/list', {})).result.tools.map((t) => t.name);
  for (const name of ['openFile', 'openDiff', 'getCurrentSelection', 'getLatestSelection', 'getOpenEditors', 'getWorkspaceFolders', 'getDiagnostics', 'checkDocumentDirty', 'saveDocument', 'close_tab', 'closeAllDiffTabs', 'run_in_terminal', 'db_query', 'db_show']) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
  // Longhand's own tools answer over /ide too (this folder has no databases).
  assert.deepEqual(JSON.parse((await ideTool('db_connections'))[0]).connections, []);
  await waitFor(async () => (await page.textContent('#statusbar-left')).includes('Claude Code'), 'Claude Code in the status bar');
  const folders = JSON.parse((await ideTool('getWorkspaceFolders'))[0]);
  assert.deepEqual(folders.folders.map((f) => f.path), [workspace]);
});

await step('/ide: executeCode runs Longhand’s own tools (Claude Code passes the model only it and getDiagnostics)', async () => {
  const init = await ideRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } });
  assert.match(init.result.instructions, /mcp__ide__executeCode.*db_show/s, 'the model is told about it');
  const list = (await ideRpc('tools/list', {})).result.tools;
  assert.match(list.find((t) => t.name === 'executeCode').description, /Longhand's own tools.*db_show/s);
  const help = JSON.parse((await ideTool('executeCode', { code: '{"tool": "help"}' }))[0]);
  assert.ok(help.tools.some((t) => t.name === 'db_query' && /^Run SQL/.test(t.description)), JSON.stringify(help.tools.slice(0, 3)));
  const one = JSON.parse((await ideTool('executeCode', { code: JSON.stringify({ tool: 'help', arguments: { name: 'db_show' } }) }))[0]);
  assert.deepEqual(one.inputSchema.required, ['connection']);
  const state = JSON.parse((await ideTool('executeCode', { code: JSON.stringify({ tool: 'get_state' }) }))[0]);
  assert.equal(state.folder, workspace);
  // A list runs in order; an error stops it.
  const both = JSON.parse((await ideTool('executeCode', { code: JSON.stringify([{ tool: 'db_connections' }, { tool: 'open_file', arguments: { path: 'util.js' } }, { tool: 'nope' }, { tool: 'get_state' }]) }))[0]);
  assert.deepEqual(both.map((r) => Object.keys(r)[0]), ['connections', 'opened', 'tool']);
  assert.match(both[2].error, /Unknown tool "nope"/);
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'util.js', 'util.js opened');
  const object = JSON.parse((await ideTool('executeCode', { code: { tool: 'get_state' } }))[0]);
  assert.equal(object.folder, workspace, 'code given as an object works too');
  const python = await ideRpc('tools/call', { name: 'executeCode', arguments: { code: 'print(1 + 1)' } });
  assert.equal(python.result.isError, true);
  assert.match(python.result.content[0].text, /not Python: "code" is JSON/);
});

await step('/ide: openFile selects text; the selection is pushed to Claude Code', async () => {
  notes.length = 0;
  const opened = await ideTool('openFile', { filePath: file('app.ts'), startText: 'export class', endText: 'UserStore' });
  assert.match(opened[0], /^Opened file: /);
  await waitFor(() => notes.some((n) => n.method === 'selection_changed' && n.params.text === 'export class UserStore'), 'selection_changed');
  const selection = JSON.parse((await ideTool('getCurrentSelection'))[0]);
  assert.deepEqual(selection.selection, { start: { line: 8, character: 0 }, end: { line: 8, character: 22 }, isEmpty: false });
  assert.equal(selection.filePath, file('app.ts'));
  const editors = JSON.parse((await ideTool('getOpenEditors'))[0]).tabs;
  assert.ok(editors.some((t) => t.label === 'app.ts' && t.isActive && t.languageId === 'typescript'));
});

await step('/ide: Cmd/Ctrl+Alt+K sends the selected lines to Claude Code (@-mention)', async () => {
  notes.length = 0;
  await open('util.js', { line: 4, endLine: 6 });
  await page.keyboard.press(`${mod}+Alt+k`);
  await waitFor(() => notes.some((n) => n.method === 'at_mentioned'), 'at_mentioned');
  const mention = notes.find((n) => n.method === 'at_mentioned').params;
  assert.deepEqual(mention, { filePath: file('util.js'), lineStart: 3, lineEnd: 5 });
});

await step('/ide: diagnostics, unsaved state and saving', async () => {
  let diagnostics = [];
  await waitFor(async () => (diagnostics = JSON.parse((await ideTool('getDiagnostics', { uri: `file://${file('app.ts')}` }))[0])).length > 0, 'diagnostics', 60000);
  assert.equal(diagnostics[0].uri, `file://${file('app.ts')}`);
  assert.equal(diagnostics[0].diagnostics[0].severity, 'Error');
  await tool('edit_file', { path: 'notes.txt', edits: [{ old_text: 'second', new_text: 'third' }] });
  assert.equal(JSON.parse((await ideTool('checkDocumentDirty', { filePath: file('notes.txt') }))[0]).isDirty, true);
  assert.equal(JSON.parse((await ideTool('saveDocument', { filePath: file('notes.txt') }))[0]).saved, true);
  assert.equal(fs.readFileSync(file('notes.txt'), 'utf8'), 'third\n');
});

await step('/ide: openDiff waits for the user: Accept returns the final text, Reject says so', async () => {
  const proposed = fs.readFileSync(file('util.js'), 'utf8').replace('// Utility helpers', '// Utility helpers (Claude)');
  const accepted = ideTool('openDiff', { old_file_path: file('util.js'), new_file_path: file('util.js'), new_file_contents: proposed, tab_name: '✻ [Claude Code] util.js ⧉' });
  await page.waitForSelector('#editor-banner:has-text("Claude Code proposes changes to util.js")');
  await page.waitForSelector('.cm-deletedChunk');
  await page.screenshot({ path: path.join(resultsDir, 'ide-diff.png') });
  await page.click('#editor-banner .button:has-text("Accept")');
  assert.deepEqual(await accepted, ['FILE_SAVED', proposed]);
  assert.equal(await page.$('#editor-banner:not(.hidden)'), null, 'diff closed');

  const rejected = ideTool('openDiff', { old_file_path: file('util.js'), new_file_path: file('util.js'), new_file_contents: 'nope\n', tab_name: 'second' });
  await page.waitForSelector('#diff-reject:not(.hidden)');
  await page.click('#diff-reject');
  assert.deepEqual(await rejected, ['DIFF_REJECTED', 'second']);

  const closed = ideTool('openDiff', { old_file_path: file('util.js'), new_file_path: file('util.js'), new_file_contents: 'nope\n', tab_name: 'third' });
  await page.waitForSelector('.tab.suggestion');
  await page.click('.tab.suggestion .tab-close');
  assert.deepEqual(await closed, ['DIFF_REJECTED', 'third'], 'closing the tab rejects');
  assert.deepEqual(await ideTool('close_tab', { tab_name: 'third' }), ['TAB_CLOSED']);
  assert.deepEqual(await ideTool('closeAllDiffTabs'), ['CLOSED_0_DIFF_TABS']);
});

await step('terminals tell Claude Code where Longhand is (it connects by itself)', async () => {
  const run = await tool('run_in_terminal', { command: 'echo port=$CLAUDE_CODE_SSE_PORT ide=$ENABLE_IDE_INTEGRATION', newTerminal: true, wait_seconds: 10 });
  assert.match(run.output, new RegExp(`port=${port} ide=true`));
});

await step('the CLI talks to the app', async () => {
  const state = cli('state');
  assert.equal(state.status, 0, state.stderr);
  assert.equal(JSON.parse(state.stdout).folder, workspace);
  const opened = cli('open', 'hello.py:3');
  assert.equal(opened.status, 0, opened.stderr);
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'hello.py', 'opened by the CLI');
  const tools = cli('tools');
  assert.match(tools.stdout, /^run_in_terminal\s+Run a command in a terminal$/m);
});

await step('Connect an Agent: the Claude Code command; Claude Desktop gets Longhand (its settings kept), which reaches the app', async () => {
  await app.evaluate(({ dialog }) => (dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })));
  await page.click('#statusbar .agent-status, #statusbar .agent-connect');
  await waitFor(() => page.$('.agent-setup-card'), 'the guide');
  const command = await page.$eval('.agent-setup-card:nth-of-type(2) .agent-setup-code pre', (el) => el.textContent);
  assert.match(command, /^claude mcp add --scope user longhand -e ELECTRON_RUN_AS_NODE=1 -- ".+" ".+longhand\.mjs" mcp$/);
  await page.click('.agent-setup-card:nth-of-type(3) .agent-setup-actions .button');
  await waitFor(() => /"longhand"/.test(fs.readFileSync(desktopConfig, 'utf8')), 'the settings written');
  const config = JSON.parse(fs.readFileSync(desktopConfig, 'utf8'));
  assert.deepEqual(config.mcpServers.other, { command: 'other-server', args: [] });
  assert.equal(config.globalShortcut, 'Ctrl+Space');
  await waitFor(async () => (await page.textContent('.agent-setup-card:nth-of-type(3) .agent-setup-badge')) === 'Added', 'shown as added');
  // The entry, started as Claude Desktop starts it (no shell, its own environment), reaches this app.
  const entry = config.mcpServers.longhand;
  const server = spawn(entry.command, entry.args, { env: { ...process.env, ...entry.env, LONGHAND_USER_DATA: userData, LONGHAND_NO_LAUNCH: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map();
  readline.createInterface({ input: server.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    replies.get(message.id)?.(message);
  });
  const ask = (id, method, params) =>
    new Promise((resolve) => {
      replies.set(id, resolve);
      server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desktop-test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'longhand');
  const state = JSON.parse((await ask(2, 'tools/call', { name: 'get_state', arguments: {} })).result.content[0].text);
  assert.equal(state.folder, workspace);
  server.kill();
  await page.keyboard.press(`${mod}+w`);
});

await step('Agent > Allow Agent Connections turns the socket and /ide off and on', async () => {
  ws.close();
  await menu('Allow Agent Connections');
  await waitFor(() => fs.readdirSync(lockDir).length === 0, 'lock file removed');
  assert.notEqual(cli('state').status, 0, 'socket closed');
  await menu('Allow Agent Connections');
  await waitFor(() => fs.readdirSync(lockDir).length === 1, 'lock file back');
  assert.equal(cli('state').status, 0);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

mcp.stdin.end();
await lh.close();
await step('the lock file is removed when Longhand quits', async () => {
  await sleep(300);
  assert.deepEqual(fs.readdirSync(lockDir), []);
});
lh.cleanup();
fs.rmSync(desktopDir, { recursive: true, force: true });
console.log(`\n${lh.passed} checks passed.`);
