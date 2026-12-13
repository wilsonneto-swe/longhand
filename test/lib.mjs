// Shared by the end-to-end tests: launch the real Electron app on a temporary copy of the
// sample project, run named checks, wait for things, and call agent tools over the app's
// local socket (the same path the `longhand` CLI and MCP server use).
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

export const appDir = path.resolve(import.meta.dirname, '..');
export const resultsDir = path.join(appDir, 'test-results');
fs.mkdirSync(resultsDir, { recursive: true });
const require = createRequire(import.meta.url);
const { socketPath } = require('../src/shared/automation.js');

export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
// Debug adapters and csharp-ls are downloaded on first use; tests keep them between runs.
export const toolsDir = process.env.LONGHAND_TOOLS_DIR || path.join(os.homedir(), '.cache', 'longhand-test-tools');
export const has = (command, args = ['--version']) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The window is shown without taking the keyboard (LONGHAND_NO_FOCUS): the page is told it
 * has focus, so focus-dependent behaviour still works, and nobody's typing reaches it.
 */
export async function emulateFocus(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
}

/**
 * Launch Longhand on a copy of the sample project (plus `files`, optionally committed to a
 * new git repository). Returns { app, page, workspace, userData, claudeDir, errors, call, ... }.
 */
export async function launch({ files = {}, git = false, userData, args, workspace: existing } = {}) {
  let workspace = existing;
  if (!workspace) {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-ws-')));
    fs.cpSync(path.join(appDir, 'test', 'fixtures', 'sample-project'), workspace, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(workspace, name)), { recursive: true });
      fs.writeFileSync(path.join(workspace, name), content);
    }
    if (git) execSync('git init -q && git add -A && git -c user.name=test -c user.email=test@example.com commit -q -m init', { cwd: workspace });
  }
  userData ||= fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-profile-'));
  // Claude Code's IDE lock files go to a temporary folder, not the user's ~/.claude/ide.
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-claude-'));
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir, ...(args ?? [workspace])],
    env: { ...process.env, LONGHAND_USER_DATA: userData, CLAUDE_CONFIG_DIR: claudeDir, LONGHAND_TOOLS_DIR: toolsDir, LONGHAND_NO_FOCUS: '1' },
  });
  const page = await app.firstWindow();
  await emulateFocus(page);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  await page.waitForSelector('body.ready', { timeout: 20000 });

  const ctx = { app, page, workspace, userData, claudeDir, errors, passed: 0 };

  // --- agent tools over the socket --------------------------------------------------
  let socket = null;
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  ctx.call = async (method, params = {}) => {
    if (!socket) {
      socket = net.connect(socketPath(userData));
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        buffer += chunk;
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          const message = JSON.parse(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
          const p = pending.get(message.id);
          if (!p) continue;
          pending.delete(message.id);
          if (message.error) p.reject(new Error(message.error.message));
          else p.resolve(message.result);
        }
      });
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  };

  // --- helpers ------------------------------------------------------------------------
  ctx.waitFor = async (fn, message, timeout = 10000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await fn()) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`Timed out: ${message}`);
  };
  ctx.isVisible = (selector) => page.evaluate((s) => !!document.querySelector(s)?.checkVisibility(), selector);
  ctx.terminalText = () => page.evaluate(() => document.querySelector('.terminal-instance:not(.hidden) .xterm-rows')?.textContent || '');
  ctx.file = (...parts) => path.join(workspace, ...parts);
  ctx.openFromExplorer = async (name) => {
    await page.click(`.tree-row[data-path$="${path.sep}${name}"]`);
    await ctx.waitFor(async () => (await page.textContent('.tab.active .tab-label')) === name, `tab ${name} active`);
  };
  /** Open a file through the agent bridge and wait for its tab. */
  ctx.open = async (rel, options = {}) => {
    await ctx.call('open_file', { path: ctx.file(...rel.split('/')), ...options });
    await ctx.waitFor(async () => (await page.textContent('.tab.active .tab-label')) === path.basename(rel), `tab ${rel} active`);
  };
  /** Labels of the completion popup (waits for it). */
  ctx.completions = async (timeout = 20000) => {
    let items = [];
    await ctx.waitFor(async () => {
      items = await page.evaluate(() => [...document.querySelectorAll('.cm-tooltip-autocomplete li .cm-completionLabel')].map((l) => l.textContent));
      return items.length > 0;
    }, 'completion popup', timeout);
    return items;
  };
  /** Problems of a file as "line:column severity message". */
  ctx.problems = async (rel) => (await ctx.call('get_diagnostics', { path: ctx.file(...rel.split('/')) })).problems.map((p) => `${p.line}:${p.column} ${p.severity} ${p.message}`);

  ctx.step = async (name, fn) => {
    try {
      const skipped = await fn();
      ctx.passed++;
      console.log(`  ✓ ${name}${typeof skipped === 'string' ? ` (${skipped})` : ''}`);
    } catch (err) {
      console.log(`  ✗ ${name}`);
      await page.screenshot({ path: path.join(resultsDir, 'failure.png') }).catch(() => {});
      console.error(err);
      await ctx.close();
      process.exit(1);
    }
  };

  /** Quit; a dialog (unsaved files) or a hung process must not hang the test. */
  ctx.close = async () => {
    socket?.end();
    const proc = app.process();
    await Promise.race([app.close().catch(() => {}), sleep(5000)]);
    try {
      proc.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  };

  ctx.cleanup = () => {
    for (const dir of [workspace, userData, claudeDir]) fs.rmSync(dir, { recursive: true, force: true });
  };
  return ctx;
}
