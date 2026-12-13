// What agents can do in Longhand: the tools of src/shared/tools.js (MCP server and Claude
// Code's IDE connection) and the standard IDE tools Claude Code calls (prefixed "ide.").
// Each one uses the same parts a person uses: tabs, the terminal panel, the debugger...
// so the user sees everything happen.
import { basename, dirname, isAbsolute, resolve, isEqualOrParent } from '../platform/path.js';
import { pathToUri, uriToPath } from '../platform/uri.js';
import { isViewTab } from '../parts/editor.js';
import { closeQuickInput } from '../parts/quickinput.js';
import { KINDS } from '../annotations/kinds.js';
import { resultForAgent } from '../http/service.js';
import { ENGINE_LABELS, tableLabel } from '../db/service.js';

const api = window.longhand;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Folders listed but not expanded by list_files (dependencies, build output, caches).
const HEAVY = new Set(['.git', 'node_modules', 'bin', 'obj', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'dist', 'out', '.next', 'coverage', '.vs', '.idea', '.gradle', 'target']);
const KEYS = { enter: '\r', 'ctrl+c': '\x03', 'ctrl+d': '\x04', 'ctrl+z': '\x1a', 'ctrl+l': '\x0c', up: '\x1b[A', down: '\x1b[B', tab: '\t', escape: '\x1b' };
const SEVERITY_NAMES = { error: 'Error', warning: 'Warning', info: 'Information', hint: 'Hint' };

const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

const RESULT_CHARS = 300000; // the most row data one answer carries
const CELL_CHARS = 10000;

/** A result set for agents: rows as objects (duplicate column names get a suffix), long text cut. */
function resultSetForAgent(r, limit) {
  if (!r.columns.length) return { command: r.command || null, affected: r.affected ?? null };
  const seen = new Map();
  const keys = r.columns.map((c) => {
    const n = (seen.get(c.name) || 0) + 1;
    seen.set(c.name, n);
    return n === 1 ? c.name : `${c.name}_${n}`;
  });
  const rows = [];
  let size = 0;
  let cut = false;
  for (const row of r.rows.slice(0, limit)) {
    const object = {};
    keys.forEach((key, i) => {
      const v = row[i];
      object[key] = typeof v === 'string' && v.length > CELL_CHARS ? `${v.slice(0, CELL_CHARS)}… (${v.length} characters)` : v;
    });
    size += JSON.stringify(object).length;
    if (size > RESULT_CHARS && rows.length) {
      cut = true;
      break;
    }
    rows.push(object);
  }
  return {
    columns: r.columns.map((c, i) => ({ name: keys[i], type: c.type || null })),
    rows,
    rowCount: r.rowCount,
    ...(rows.length < r.rowCount ? { truncated: true, note: `${rows.length} of ${r.rowCount} rows${cut ? ' (the answer size limit)' : ''}.` } : {}),
  };
}

/**
 * ctx: { editor, explorer, terminal, layout, lsp, debug, annotations, diffs, info,
 *        openFolder(path), run({ debug, configuration }), attach(config),
 *        selection: { current(), latest() } }
 */
export function createAgentHandlers(ctx) {
  const { editor, explorer, terminal, lsp, debug, annotations, diffs } = ctx;
  const root = () => explorer.rootPath;
  const pendingDiffs = new Map(); // tab name -> { tab, finish(result), requestId, crlf }

  async function resolvePath(p, { required = true } = {}) {
    if (typeof p !== 'string' || !p.trim()) {
      if (required) throw new Error('Missing "path".');
      return null;
    }
    let full = p.trim();
    if (full.startsWith('file://')) full = uriToPath(full);
    if (!isAbsolute(full)) {
      if (!root()) throw new Error(`"${p}" is relative and no folder is open: give an absolute path.`);
      full = resolve(root(), full);
    } else full = resolve('', full);
    return api.fs.realpath(full);
  }

  async function openTextTab(path, { focus = false } = {}) {
    const tab = await editor.openFile(path, { focus });
    if (!tab) throw new Error(`Could not open ${path}.`);
    if (tab.kind !== 'text') throw new Error(`${basename(path)} is not a text file.`);
    return tab;
  }

  /** For get_state: the query or table page in front of the user. */
  function dbState(tab) {
    if (ctx.queries.isQueryTab(tab)) {
      const p = tab.db ? ctx.db.profile(tab.db.connection) : null;
      const run = tab.dbRun;
      return {
        database: {
          query: tab.name,
          connection: p?.name || null,
          ...(p ? { database: tab.db.database } : {}),
          ...(run ? { lastRun: run.running ? 'running' : run.error ? `error: ${run.error}` : run.redis ? `${run.results.length} command${run.results.length === 1 ? '' : 's'}` : ctx.queries.resultSets(tab).map((s) => `${s.rowCount} rows`).join(', ') || 'no rows' } : {}),
          note: 'db_results reads what the user sees.',
        },
      };
    }
    if (tab?.meta?.redis) {
      const r = tab.meta.redis;
      return { database: { page: 'redis key', connection: ctx.db.profile(r.connection)?.name || r.connection, database: r.database, key: r.key } };
    }
    const page = tab?.meta?.db;
    if (page?.table) {
      const p = ctx.db.profile(page.connection);
      return { database: { page: page.edit ? 'edit data' : 'schema', connection: p?.name || page.connection, database: page.database, table: tableLabel(page.table) } };
    }
    return {};
  }

  async function redisProfile(ref) {
    const p = await dbProfile(ref);
    if (p.type !== 'redis') throw new Error(`${p.name} is a ${ENGINE_LABELS[p.type]} connection, not Redis: see db_tables and db_query.`);
    return p;
  }

  /** A Redis database name: "db3", "3", or the connection's own. */
  const redisDbName = (p, database) => `db${Number(String(database ?? p.database ?? '0').replace(/^db/i, '')) || 0}`;

  /** Long strings shortened for an answer. */
  const clip = (value, max = 20000) => (typeof value === 'string' && value.length > max ? `${value.slice(0, max)}… (${value.length} characters)` : value);

  async function dbProfile(ref) {
    if (ref == null || ref === '') throw new Error('Missing "connection": see db_connections.');
    if (!ctx.db.profile(ref)) await ctx.db.reload();
    return ctx.db.require(ref);
  }

  /** The database to use on a connection: the one named (any case), else its default. */
  async function dbDatabase(p, database) {
    if (!database) return ctx.db.defaultDatabase(p.id);
    const dbs = await ctx.db.databases(p.id).catch(() => []);
    return dbs.find((d) => d === database) || dbs.find((d) => d.toLowerCase() === String(database).toLowerCase()) || String(database);
  }

  function numbered(content, start = 1, end = Infinity) {
    const lines = content.split('\n');
    const last = Math.min(end, lines.length);
    const width = String(last).length;
    const out = [];
    for (let i = Math.max(start, 1); i <= last; i++) out.push(`${String(i).padStart(width)}\t${lines[i - 1]}`);
    return { text: out.join('\n'), total: lines.length, last };
  }

  async function fileText(path) {
    const tab = editor.tabForPath(path);
    if (tab) return { content: editor.textOf(tab), unsaved: !!tab.dirty };
    const result = await api.fs.readFile(path);
    if (result.missing) throw new Error(`${path} does not exist.`);
    if (result.binary) throw new Error(`${basename(path)} is a binary file.`);
    if (result.tooLarge) throw new Error(`${basename(path)} is too large (${Math.round(result.size / 1048576)} MB).`);
    return { content: result.content.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), unsaved: false };
  }

  function selectionInfo(tab) {
    if (!tab || tab.kind !== 'text') return null;
    const state = editor.stateOf(tab);
    const sel = state.selection.main;
    const from = state.doc.lineAt(sel.from);
    const to = state.doc.lineAt(sel.to);
    const selected = state.sliceDoc(sel.from, sel.to);
    return {
      startLine: from.number,
      startColumn: sel.from - from.from + 1,
      endLine: to.number,
      endColumn: sel.to - to.from + 1,
      ...(selected ? { text: selected.length > 20000 ? `${selected.slice(0, 20000)}…` : selected } : {}),
    };
  }

  function visibleLines() {
    const view = editor.view;
    const rect = view.scrollDOM.getBoundingClientRect();
    const x = view.contentDOM.getBoundingClientRect().left + 4;
    const top = view.posAtCoords({ x, y: rect.top + 4 }, false);
    const bottom = view.posAtCoords({ x, y: rect.bottom - 4 }, false);
    return { from: view.state.doc.lineAt(top).number, to: view.state.doc.lineAt(bottom).number };
  }

  async function listTree(dir, depth) {
    const lines = [];
    let count = 0;
    let truncated = false;
    const walk = async (path, level) => {
      let entries;
      try {
        entries = await api.fs.readDir(path);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (count >= 2000) {
          truncated = true;
          return;
        }
        count++;
        const indent = '  '.repeat(level);
        if (entry.isDirectory) {
          const heavy = HEAVY.has(entry.name);
          lines.push(`${indent}${entry.name}/${heavy ? ' …' : ''}`);
          if (!heavy && level + 1 < depth) await walk(entry.path, level + 1);
        } else lines.push(`${indent}${entry.name}`);
      }
    };
    await walk(dir, 0);
    return { lines, truncated };
  }

  // A shell waiting for a command: the line ends with a prompt character.
  const PROMPT = /[%$#>❯➜»]\s?$/;

  /**
   * Done when no program runs in the foreground, the output went quiet and the cursor is
   * back at a prompt (the one shown before the command, or one that looks like a prompt).
   * A shell builtin waiting for input (`read`) is not done.
   */
  async function waitForCommand(inst, since, seconds, promptBefore) {
    const deadline = performance.now() + seconds * 1000;
    await sleep(150);
    while (performance.now() < deadline) {
      if (inst.exited) return true;
      const quiet = performance.now() - (inst.lastOutput || 0) > 400;
      if (quiet && inst.lastOutput >= since && !(await terminal.isBusy(inst))) {
        const prompt = terminal.promptText(inst);
        if ((promptBefore && prompt.trimEnd() === promptBefore.trimEnd()) || PROMPT.test(prompt)) return true;
      }
      await sleep(100);
    }
    return false;
  }

  function terminalFor(ref) {
    const inst = terminal.find(ref);
    if (!inst) throw new Error(ref ? `No terminal "${ref}". See list_terminals.` : 'No terminal is open.');
    return inst;
  }

  function finishDiff(name, accepted) {
    const pending = pendingDiffs.get(name);
    if (!pending) return false;
    pendingDiffs.delete(name);
    let content = editor.tabs.includes(pending.tab) ? editor.textOf(pending.tab) : pending.proposed;
    if (pending.crlf) content = content.replace(/\n/g, '\r\n');
    if (editor.tabs.includes(pending.tab)) editor.remove(pending.tab);
    pending.finish(
      accepted
        ? { content: [{ type: 'text', text: 'FILE_SAVED' }, { type: 'text', text: content }] }
        : { content: [{ type: 'text', text: 'DIFF_REJECTED' }, { type: 'text', text: name }] }
    );
    return true;
  }

  const handlers = {
    // --- workspace and editor ----------------------------------------------------------
    async get_state() {
      const tab = editor.active;
      const counts = lsp.counts();
      return {
        folder: root(),
        activeFile:
          tab && isViewTab(tab)
            ? {
                path: tab.path || tab.targetPath || null,
                name: tab.name,
                kind: tab.kind,
                language: tab.lang?.name,
                ...(tab.kind === 'text' ? { unsaved: !!tab.dirty, lineCount: editor.view.state.doc.lines, selection: selectionInfo(tab), visibleLines: visibleLines() } : {}),
              }
            : null,
        openFiles: editor.tabs.map((t) => ({ path: t.path || t.targetPath || null, name: t.name, kind: t.kind, ...(t.dirty ? { unsaved: true } : {}), ...(t === tab ? { active: true } : {}) })),
        terminals: terminal.describe(),
        debug: {
          state: debug.state,
          configuration: debug.focused?.name || null,
          ...(debug.sessions.length > 1 ? { sessions: debug.sessions.map((x) => ({ name: x.name, type: x.type, state: x.state, ...(x === debug.focused ? { focused: true } : {}) })) } : {}),
        },
        problems: counts,
        ...(ctx.http.run
          ? { http: { file: ctx.http.run.file, results: ctx.http.results.length, failed: ctx.http.results.filter((r) => !r.ok).length, environment: ctx.http.run.environment || null } }
          : {}),
        ...dbState(tab),
      };
    },

    async list_files({ path, depth = 2 }) {
      const dir = path ? await resolvePath(path) : root();
      if (!dir) throw new Error('No folder is open: give a path.');
      const { lines, truncated } = await listTree(dir, Math.min(Math.max(Number(depth) || 2, 1), 6));
      return { path: dir, tree: lines.join('\n'), ...(truncated ? { truncated: true } : {}) };
    },

    async read_file({ path, startLine, endLine }) {
      const full = await resolvePath(path);
      const { content, unsaved } = await fileText(full);
      const start = Math.max(Number(startLine) || 1, 1);
      const requestedEnd = Number(endLine) || Infinity;
      const end = Math.min(requestedEnd, start + 2999);
      const { text: body, total, last } = numbered(content, start, end);
      return { path: full, totalLines: total, startLine: start, endLine: last, ...(unsaved ? { unsaved: true } : {}), ...(last < Math.min(requestedEnd, total) ? { truncated: true } : {}), content: body };
    },

    async open_file({ path, line, column, endLine, focus = true }) {
      const full = await resolvePath(path);
      const stat = await api.fs.stat(full).catch(() => null);
      if (!stat) throw new Error(`${full} does not exist.`);
      if (stat.isDirectory) {
        if (root() && isEqualOrParent(full, root())) {
          ctx.layout.showView('explorer');
          await explorer.reveal(full);
        } else await ctx.openFolder(full);
        if (focus) api.window.focus();
        return { opened: full, folder: true };
      }
      const tab = await editor.openLocation(full, line, { column: Number(column) || 1, endLine, select: !!endLine, focus });
      if (!tab) throw new Error(`Could not open ${full}.`);
      if (focus) api.window.focus();
      return { opened: full, ...(line ? { line, ...(endLine ? { endLine } : {}) } : {}) };
    },

    async edit_file({ path, edits, content, save = false }) {
      const full = await resolvePath(path);
      if (!(await api.fs.exists(full)) && !editor.tabForPath(full)) throw new Error(`${full} does not exist: create it with create_path.`);
      const tab = await openTextTab(full);
      let next = editor.textOf(tab);
      if (typeof content === 'string') next = content.replace(/\r\n?/g, '\n');
      else {
        if (!Array.isArray(edits) || !edits.length) throw new Error('Give "edits" or "content".');
        edits.forEach((edit, i) => {
          const oldText = String(edit.old_text ?? '').replace(/\r\n?/g, '\n');
          const newText = String(edit.new_text ?? '').replace(/\r\n?/g, '\n');
          if (!oldText) throw new Error(`edits[${i}].old_text is empty.`);
          const at = next.indexOf(oldText);
          if (at < 0) throw new Error(`edits[${i}].old_text was not found in ${basename(full)} (it must match the current text exactly, unsaved edits included).`);
          if (next.indexOf(oldText, at + 1) >= 0) throw new Error(`edits[${i}].old_text appears more than once in ${basename(full)}: include more context.`);
          next = next.slice(0, at) + newText + next.slice(at + oldText.length);
        });
      }
      editor.replaceText(tab, next, { focus: false });
      let saved = false;
      if (save) saved = await editor.save(tab);
      return { path: full, saved, unsaved: !!tab.dirty, lineCount: editor.textOf(tab).split('\n').length };
    },

    async save_file({ path }) {
      const tab = path ? editor.tabForPath(await resolvePath(path)) : editor.active;
      if (!tab || tab.kind !== 'text') throw new Error(path ? `${path} is not open in a tab.` : 'No file is active.');
      if (!(await editor.save(tab))) throw new Error(`Could not save ${tab.name}.`);
      return { saved: tab.path };
    },

    async close_file({ path, discard = false }) {
      const full = await resolvePath(path);
      const tab = editor.tabs.find((t) => t.path === full || t.targetPath === full);
      if (!tab) return { closed: false, reason: 'not open' };
      if (tab.dirty && !discard) throw new Error(`${tab.name} has unsaved changes: save it first, or pass discard: true.`);
      editor.remove(tab);
      return { closed: full };
    },

    async create_path({ path, folder = false, content }) {
      const full = await resolvePath(path);
      if (await api.fs.exists(full)) throw new Error(`${full} already exists.`);
      if (folder) await api.fs.createFolder(full);
      else {
        await api.fs.createFile(full);
        if (typeof content === 'string' && content) await api.fs.writeFile(full, content);
      }
      await explorer.handleFileChanges([dirname(full)]);
      if (!folder) await editor.openFile(full, { focus: false });
      return { created: full, folder };
    },

    async rename_path({ path, newPath }) {
      const from = await resolvePath(path);
      const to = await resolvePath(newPath);
      if (await api.fs.exists(to)) throw new Error(`${to} already exists.`);
      await api.fs.rename(from, to);
      editor.handleRename(from, to);
      await explorer.handleFileChanges([dirname(from), dirname(to)]);
      return { renamed: from, to };
    },

    async delete_path({ path }) {
      const full = await resolvePath(path);
      if (root() && full === root()) throw new Error('Refusing to delete the open folder.');
      await api.fs.trash(full);
      editor.handleDelete(full);
      await explorer.handleFileChanges([dirname(full)]);
      return { trashed: full };
    },

    async reveal_in_explorer({ path }) {
      const full = await resolvePath(path);
      ctx.layout.showView('explorer');
      await explorer.reveal(full);
      return { revealed: full };
    },

    // --- terminal ---------------------------------------------------------------------------
    async list_terminals() {
      const list = terminal.describe();
      for (const item of list) item.busy = await terminal.isBusy(terminal.instances[item.number - 1]);
      return list;
    },

    async run_in_terminal({ command, terminal: ref, newTerminal = false, name, cwd, wait_seconds = 30 }) {
      if (typeof command !== 'string' || !command.trim()) throw new Error('Missing "command".');
      let inst = newTerminal || !terminal.instances.length ? null : terminal.find(ref);
      if (!inst && ref && !newTerminal) throw new Error(`No terminal "${ref}". See list_terminals.`);
      const dir = cwd ? await resolvePath(cwd) : undefined;
      if (!inst || inst.exited) {
        inst = await terminal.create({ cwd: dir, name, focus: false });
        if (inst.id == null) throw new Error('Could not start a terminal.');
        await terminal.whenQuiet(inst);
      } else {
        ctx.layout.showPanel('terminal');
        terminal.setActive(inst, false);
        if (await terminal.isBusy(inst)) throw new Error(`Terminal ${terminal.instances.indexOf(inst) + 1} is running a program: read it with read_terminal, or stop it with send_to_terminal (key "ctrl+c").`);
      }
      const start = terminal.cursorLine(inst);
      const promptBefore = terminal.promptText(inst);
      const since = performance.now();
      const line = dir ? (ctx.info.platform === 'win32' ? `Set-Location "${dir}"; ${command}` : `cd "${dir}" && ${command}`) : command;
      api.pty.write(inst.id, `${line}\r`);
      const finished = await waitForCommand(inst, since, Math.min(Math.max(Number(wait_seconds) || 0, 0), 600), promptBefore);
      let output = terminal.text(inst, start);
      if (output.length > 30000) output = `…${output.slice(-30000)}`;
      return { terminal: terminal.instances.indexOf(inst) + 1, name: inst.title, finished, ...(finished ? {} : { note: 'Still running: read more with read_terminal, stop it with send_to_terminal key "ctrl+c".' }), output };
    },

    async read_terminal({ terminal: ref, lines = 200 }) {
      const inst = terminalFor(ref);
      return { terminal: terminal.instances.indexOf(inst) + 1, name: inst.title, busy: await terminal.isBusy(inst), output: terminal.tail(inst, Math.min(Math.max(Number(lines) || 200, 1), 5000)) };
    },

    async send_to_terminal({ text: input, key, terminal: ref }) {
      const inst = terminalFor(ref);
      if (inst.exited) throw new Error('The program in this terminal has ended.');
      if (!input && !key) throw new Error('Give "text" and/or "key".');
      if (key && !KEYS[key]) throw new Error(`Unknown key "${key}".`);
      const start = terminal.cursorLine(inst);
      if (input) api.pty.write(inst.id, input);
      if (key) api.pty.write(inst.id, KEYS[key]);
      await sleep(600);
      return { terminal: terminal.instances.indexOf(inst) + 1, output: terminal.text(inst, start) };
    },

    async kill_terminal({ terminal: ref }) {
      const inst = terminalFor(ref);
      const number = terminal.instances.indexOf(inst) + 1;
      terminal.kill(inst);
      return { killed: number };
    },

    // --- comments and highlights ---------------------------------------------------------------
    async annotate({ annotations: list }) {
      if (!Array.isArray(list) || !list.length) throw new Error('Give "annotations".');
      const resolved = await Promise.all(list.map(async (a) => ({ ...a, path: await resolvePath(a?.path) })));
      for (const a of resolved) if (a.kind && !KINDS[a.kind]) throw new Error(`Unknown kind "${a.kind}".`);
      const items = annotations.annotate(resolved);
      const first = items[0];
      const tab = await editor.openFile(first.path, { focus: false });
      if (tab && isViewTab(tab)) editor.revealAnnotation(tab, first, { focus: false });
      return { added: items.map((i) => ({ id: i.id, path: i.path, line: i.line })) };
    },

    async highlight({ highlights: list }) {
      if (!Array.isArray(list) || !list.length) throw new Error('Give "highlights".');
      const resolved = await Promise.all(list.map(async (h) => ({ ...h, path: await resolvePath(h?.path) })));
      const items = annotations.highlight(resolved);
      const tab = await editor.openFile(items[0].path, { focus: false });
      if (tab && isViewTab(tab)) editor.revealLines(tab, items[0].line, items[0].endLine, { focus: false });
      return { added: items.map((i) => ({ id: i.id, path: i.path, line: i.line })) };
    },

    async get_comments() {
      const list = annotations.list();
      for (const item of list) {
        if (item.author !== 'user' || item.line == null) continue;
        try {
          const { content } = await fileText(item.path);
          item.code = content.split('\n').slice(item.line - 1, item.endLine).join('\n');
        } catch {
          item.code = null;
        }
      }
      return { comments: list };
    },

    async clear_annotations({ path }) {
      return { removed: annotations.clear(path ? await resolvePath(path) : null) };
    },

    // --- diffs ------------------------------------------------------------------------------------
    async show_diff({ path, ref = 'HEAD' }) {
      return diffs.compareWithRef(await resolvePath(path), ref || 'HEAD', { focus: false });
    },

    async show_changes({ repo, base }) {
      return diffs.showChanges({ repo: repo ? await resolvePath(repo) : undefined, base, focus: false });
    },

    // --- code intelligence ----------------------------------------------------------------------
    async get_diagnostics({ path }) {
      if (!path) return { problems: lsp.problems(), ...lsp.counts() };
      const full = await resolvePath(path);
      // A file the servers have not checked yet (e.g. not open) is checked now.
      const problems = await lsp.diagnose(full).catch(() => lsp.problems(full));
      return { path: full, problems };
    },

    async code_navigation({ action, path, line, column }) {
      if (!['definition', 'references', 'hover'].includes(action)) throw new Error('action must be definition, references or hover.');
      return lsp.navigate(action, await resolvePath(path), Number(line) || 1, Number(column) || 1);
    },

    // --- HTTP requests --------------------------------------------------------------------------
    async http_requests({ path }) {
      const full = await resolvePath(path);
      const { requests, environments } = await ctx.http.requests(full);
      return { path: full, requests, environments, ...(ctx.http.environment ? { selectedEnvironment: ctx.http.environment } : {}) };
    },

    async http_send({ path, line, index, name, all = false, environment, show = true, wait_seconds = 60 }) {
      const full = await resolvePath(path);
      const options = {
        all: !!all,
        ...(line != null ? { line: Number(line) } : {}),
        ...(index != null ? { index: Number(index) } : {}),
        ...(name ? { name: String(name) } : {}),
        ...(environment !== undefined ? { environment } : {}),
      };
      if (!all && line == null && index == null && !name) options.index = 0;
      let sending;
      if (show) {
        // On screen: the file at the request, then the HTTP panel, as when the user sends it.
        const { requests } = await ctx.http.requests(full);
        const target = options.line ?? (options.name ? requests.find((r) => r.name === options.name || r.title === options.name)?.line : requests[options.index ?? 0]?.line) ?? 1;
        await editor.openLocation(full, target, { focus: false });
        sending = ctx.sendHttp(full, options);
      } else {
        sending = api.http.send({ file: full, root: root() || undefined, ...options, environment: environment !== undefined ? environment : ctx.http.environment, ...(editor.tabForPath(full) ? { content: editor.textOf(editor.tabForPath(full)) } : {}) });
      }
      // A slow server must not hold the agent: say it is still running (the results land in the panel).
      const seconds = Math.min(Math.max(Number(wait_seconds) || 60, 1), 300);
      const run = await Promise.race([sending, sleep(seconds * 1000).then(() => null)]);
      sending.catch(() => {});
      if (!run) return { path: full, running: true, note: `No answer after ${seconds} s: the requests are still running. Check http_responses later, or stop them with http_cancel.` };
      return {
        path: full,
        ...(run.environment ? { environment: run.environment } : {}),
        durationMs: run.duration,
        results: run.results.map((r) => resultForAgent(r)),
        ...(run.logs?.length ? { logs: run.logs } : {}),
      };
    },

    async http_responses({ body_limit = 20000 }) {
      const run = ctx.http.run;
      if (!run) return { results: [], running: ctx.http.running, note: ctx.http.running ? 'Requests are running; no results yet.' : 'No requests have been sent yet.' };
      return {
        visible: ctx.layout.panelVisible && ctx.layout.panelView === 'http',
        running: ctx.http.running,
        file: run.file,
        ...(run.environment ? { environment: run.environment } : {}),
        all: run.all,
        selected: ctx.http.selected,
        results: ctx.http.results.map((r) => resultForAgent(r, Math.min(Math.max(Number(body_limit) || 0, 0), 200000))),
      };
    },

    async http_cancel() {
      const canceled = await ctx.http.cancel();
      return { canceled };
    },

    async http_curl({ path, line, index, name, environment, copy = false }) {
      const full = await resolvePath(path);
      const options = { ...(line != null ? { line: Number(line) } : {}), ...(index != null ? { index: Number(index) } : {}), ...(name ? { name } : {}), ...(environment !== undefined ? { environment } : {}) };
      if (line == null && index == null && !name) options.index = 0;
      const { curl, resolved } = await ctx.http.curl(full, options);
      if (copy) api.app.copyText(curl);
      return { curl, resolved, ...(copy ? { copied: true } : {}) };
    },

    // --- databases -------------------------------------------------------------------------------
    async db_connections() {
      const profiles = await ctx.db.reload();
      return {
        connections: profiles.map((p) => ({
          name: p.name,
          id: p.id,
          engine: ENGINE_LABELS[p.type],
          source: p.source === 'saved' ? 'saved by the user' : p.source === 'compose' ? `docker-compose (${p.detail})` : 'SQLite file in the folder',
          ...(p.type === 'sqlite' ? { file: p.file } : { host: p.host, port: p.port, ...(p.user ? { user: p.user } : {}), ...(p.database ? { database: p.database } : {}) }),
        })),
        ...(profiles.length ? {} : { note: 'No connections. The user adds them in the Database view; a docker-compose file (PostgreSQL, SQL Server services) or a SQLite file in the open folder shows up by itself.' }),
      };
    },

    async db_databases({ connection }) {
      const p = await dbProfile(connection);
      if (p.type === 'redis') {
        const { databases, server } = await ctx.db.redisKeyspace(p.id);
        return { connection: p.name, engine: 'Redis', server, databases: databases.filter((d) => d.keys || d.name === redisDbName(p)).map((d) => ({ name: d.name, keys: d.keys })), default: redisDbName(p) };
      }
      const databases = await ctx.db.databases(p.id);
      return { connection: p.name, engine: ENGINE_LABELS[p.type], databases, default: await ctx.db.defaultDatabase(p.id) };
    },

    async db_tables({ connection, database }) {
      const p = await dbProfile(connection);
      const db = await dbDatabase(p, database);
      const all = await ctx.db.tables(p.id, db);
      const views = all.filter((t) => t.type === 'view').map(tableLabel);
      return { connection: p.name, database: db, tables: all.filter((t) => t.type !== 'view').map(tableLabel), ...(views.length ? { views } : {}) };
    },

    async db_describe({ connection, database, table }) {
      const p = await dbProfile(connection);
      const db = await dbDatabase(p, database);
      const t = await ctx.db.findTable(p.id, db, table);
      return { connection: p.name, database: db, table: tableLabel(t), ...(t.type === 'view' ? { view: true } : {}), ...(await ctx.db.describe(p.id, db, t)) };
    },

    async db_query({ connection, database, sql, max_rows = 200, show = false }) {
      if (typeof sql !== 'string' || !sql.trim()) throw new Error('Missing "sql".');
      const p = await dbProfile(connection);
      const db = await dbDatabase(p, database);
      const limit = Math.min(Math.max(Number(max_rows) || 200, 1), 5000);
      let res;
      let tab = null;
      if (show) {
        tab = await ctx.queries.newQuery({ connection: p.id, database: db, sql, run: true, focus: false, maxRows: limit });
        res = tab.dbRun;
        if (res.error) throw new Error(`${res.error} (shown to the user in ${tab.name})`);
      } else res = await ctx.db.query(p.id, db, sql, limit);
      return { connection: p.name, database: db, ...(tab ? { shownIn: tab.name } : {}), durationMs: res.durationMs, results: res.results.map((r) => resultSetForAgent(r, limit)) };
    },

    async db_results({ tab: name, max_rows = 200 }) {
      const tabs = editor.tabs.filter((t) => ctx.queries.isQueryTab(t));
      let tab;
      if (name) tab = tabs.find((t) => t.name === name) || null;
      else tab = ctx.queries.isQueryTab(editor.active) ? editor.active : tabs.filter((t) => t.dbRun?.at).sort((a, b) => b.dbRun.at - a.dbRun.at)[0];
      if (!tab) throw new Error(name ? `No query tab "${name}". Query tabs: ${tabs.map((t) => t.name).join(', ') || 'none'}.` : 'No query tab is open.');
      const p = tab.db ? ctx.db.profile(tab.db.connection) : null;
      const run = tab.dbRun;
      const limit = Math.min(Math.max(Number(max_rows) || 200, 1), 5000);
      return {
        tab: tab.name,
        ...(p ? { connection: p.name, database: tab.db.database } : { connection: null }),
        text: editor.textOf(tab),
        visible: editor.active === tab && !!run && !run.closed,
        ...(tabs.length > 1 ? { otherQueryTabs: tabs.filter((t) => t !== tab).map((t) => t.name) } : {}),
        ...(!run
          ? { note: 'This query has not been run yet.' }
          : run.running
            ? { running: true, sql: run.sql }
            : run.redis
              ? { commands: run.sql, durationMs: run.durationMs, ...(run.error ? { error: run.error } : {}), results: (run.results || []).map((r) => ({ command: r.command, database: r.database, ...(r.error ? { error: r.error } : { reply: r.reply }) })) }
              : { sql: run.sql, durationMs: run.durationMs, ...(run.error ? { error: run.error } : {}), results: (run.results || []).map((r) => resultSetForAgent(r, limit)) }),
      };
    },

    async redis_keys({ connection, database, pattern = '*', type, limit = 200 }) {
      const p = await redisProfile(connection);
      const db = redisDbName(p, database);
      const res = await ctx.db.redisScan(p.id, db, { pattern: pattern || '*', type, count: Math.min(Math.max(Number(limit) || 200, 1), 5000) });
      return { connection: p.name, database: db, keys: res.keys, ...(res.done ? {} : { more: true, note: 'More keys match: narrow the pattern or raise limit.' }) };
    },

    async redis_read({ connection, database, key, offset, limit = 200 }) {
      if (!key) throw new Error('Missing "key".');
      const p = await redisProfile(connection);
      const db = redisDbName(p, database);
      const res = await ctx.db.redisRead(p.id, db, key, { offset, limit: Math.min(Math.max(Number(limit) || 200, 1), 5000) });
      if (typeof res.value === 'string') res.value = clip(res.value, 100000);
      if (res.entries) res.entries = res.entries.map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, clip(v)])));
      return { connection: p.name, database: db, ...res };
    },

    async redis_command({ connection, database, commands, show = false }) {
      if (typeof commands !== 'string' || !commands.trim()) throw new Error('Missing "commands": one per line.');
      const p = await redisProfile(connection);
      const db = redisDbName(p, database);
      let res;
      let tab = null;
      if (show) {
        tab = await ctx.queries.newQuery({ connection: p.id, database: db, sql: commands, run: true, focus: false });
        res = tab.dbRun;
        if (res.error) throw new Error(`${res.error} (shown to the user in ${tab.name})`);
      } else res = await ctx.db.redisCommand(p.id, db, commands);
      return {
        connection: p.name,
        ...(tab ? { shownIn: tab.name } : {}),
        durationMs: res.durationMs,
        results: res.results.map((r) => ({ command: r.command, database: r.database, ...(r.error ? { error: r.error } : { reply: Array.isArray(r.reply) ? r.reply.slice(0, 1000).map((x) => clip(x)) : clip(r.reply) }) })),
      };
    },

    async db_show({ connection, database, table, view = 'data', sql, run, row, column, key, field, member }) {
      const p = await dbProfile(connection);
      if (p.type === 'redis') {
        const db = redisDbName(p, database);
        ctx.layout.showView('db');
        await ctx.dbView.reveal(p.id, db).catch(() => {});
        if (key) {
          const page = await ctx.redisPages.openKey(p, db, key, { focus: false });
          if (!page.data) throw new Error(page.error || `Could not read ${key}.`);
          const pointed = row != null || field != null || member != null ? ctx.redisPages.reveal(page, { row: row == null ? null : Number(row), field, member }) : null;
          return { shown: 'key', connection: p.name, database: db, key, type: page.data.type, ...(pointed ? { pointedAt: pointed } : {}) };
        }
        if (sql) {
          const tab = await ctx.queries.newQuery({ connection: p.id, database: db, sql, run: !!run, focus: false });
          if (run && tab.dbRun?.error) throw new Error(`${tab.dbRun.error} (shown to the user in ${tab.name})`);
          return { shown: 'console', tab: tab.name, connection: p.name, database: db, ran: !!run };
        }
        return { shown: 'connection', connection: p.name, database: db };
      }
      const db = await dbDatabase(p, database);
      const where = { connection: p.name, database: db };
      ctx.layout.showView('db');
      if (row != null && (!Number.isInteger(Number(row)) || Number(row) < 0)) throw new Error('row is a 0-based row number.');
      const rowIndex = row == null ? null : Number(row);
      const point = (reveal) => (rowIndex != null || column ? { pointedAt: reveal({ row: rowIndex, column }) } : {});
      if (sql) {
        await ctx.dbView.reveal(p.id, db);
        const tab = await ctx.queries.newQuery({ connection: p.id, database: db, sql, run: !!run, focus: false });
        if (!run) {
          if (rowIndex != null || column) throw new Error('row and column point at results: give run: true.');
          return { shown: 'query', tab: tab.name, ...where, ran: false };
        }
        if (tab.dbRun.error) throw new Error(`${tab.dbRun.error} (shown to the user in ${tab.name})`);
        const sets = ctx.queries.resultSets(tab);
        return { shown: 'query', tab: tab.name, ...where, ran: true, rows: sets.map((s) => s.rowCount), ...point((at) => ctx.queries.reveal(tab, at)) };
      }
      if (!table) {
        await ctx.dbView.reveal(p.id, db);
        return { shown: 'connection', ...where };
      }
      const t = await ctx.db.findTable(p.id, db, table);
      await ctx.dbView.reveal(p.id, db, t);
      if (view === 'schema') {
        if (rowIndex != null) throw new Error('row is for view "data" or "edit".');
        const info = await ctx.tablePages.openSchema(p, db, t, { focus: false, column });
        return { shown: 'schema', ...where, table: tableLabel(t), columns: info.columns.map((c) => c.name), ...(column ? { column } : {}) };
      }
      if (view === 'edit') {
        const page = await ctx.tablePages.openEdit(p, db, t, { focus: false });
        return { shown: 'edit', ...where, table: tableLabel(t), rows: page.grid.rows.length, editable: page.grid.editable, ...point((at) => ctx.tablePages.reveal(page, at)) };
      }
      if (view !== 'data') throw new Error('view must be data, schema or edit.');
      const tab = await ctx.selectTop(p, db, t, { focus: false });
      if (tab.dbRun.error) throw new Error(`${tab.dbRun.error} (shown to the user in ${tab.name})`);
      return { shown: 'data', tab: tab.name, ...where, table: tableLabel(t), sql: tab.dbRun.sql, rows: ctx.queries.resultSets(tab)[0]?.rowCount ?? 0, ...point((at) => ctx.queries.reveal(tab, at)) };
    },

    // --- run and debug ---------------------------------------------------------------------------
    async run({ debug: withDebugger = false, configuration, path }) {
      if (path) await openTextTab(await resolvePath(path), { focus: false });
      return ctx.run({ debug: !!withDebugger, configuration });
    },

    async debug_attach({ type, processId, port, host }) {
      if (!['dotnet', 'node', 'python'].includes(type)) throw new Error('type must be dotnet, node or python.');
      if (processId == null && port == null) throw new Error('Give processId (see list_processes) or port.');
      const name = `Attach to ${processId ? `process ${processId}` : `port ${port}`}`;
      await ctx.attach({ name, type, request: 'attach', processId, port, host });
      const session = debug.session(name);
      if (session) await debug.waitForStop(1500, session);
      return { state: session?.live ? session.state : 'inactive', configuration: name, ...(debug.sessions.length > 1 ? { sessions: debug.sessions.map((x) => x.name) } : {}) };
    },

    async list_processes({ filter }) {
      const all = await api.dap.processes();
      const f = (filter || '').toLowerCase();
      const patterns = { dotnet: /dotnet|\.dll\b/i, node: /(^|\/)node(\.exe)?(\s|$)|\bnode\b/i, python: /python/i };
      const list = all.filter((p) => !f || (patterns[f] ? patterns[f].test(`${p.name} ${p.command}`) : `${p.name} ${p.command}`.toLowerCase().includes(f)));
      return { processes: list.slice(0, 200).map((p) => ({ pid: p.pid, name: p.name, command: p.command.length > 300 ? `${p.command.slice(0, 300)}…` : p.command })), ...(list.length > 200 ? { truncated: list.length } : {}) };
    },

    async debug_breakpoints({ action, path, line, condition }) {
      if (action === 'list') return { breakpoints: debug.listBreakpoints() };
      if (action === 'clear') {
        debug.clearBreakpoints();
        return { breakpoints: [] };
      }
      const full = await resolvePath(path);
      if (!line) throw new Error('Give "line".');
      if (action === 'add') debug.addBreakpoint(full, Number(line), condition);
      else if (action === 'remove') debug.removeBreakpoint(full, Number(line));
      else throw new Error('action must be list, add, remove or clear.');
      await sleep(300); // let a running session verify it
      return { breakpoints: debug.listBreakpoints() };
    },

    async debug_control({ action, session: which }) {
      if (!debug.active) throw new Error('No debug session: start one with run (debug: true) or debug_attach.');
      let session = debug.session(which);
      if (!session) throw new Error(`No debug session "${which}". Sessions: ${debug.sessions.map((x) => x.name).join(', ')}.`);
      const stepping = { step_over: 'next', step_into: 'stepIn', step_out: 'stepOut' };
      if (stepping[action]) {
        if (session.state !== 'stopped') throw new Error(`"${session.name}" is running: pause it first, or wait for a breakpoint (debug_state with wait_seconds).`);
        await debug.step(stepping[action], session);
        await debug.waitForStop(5000, session);
      } else if (action === 'continue') {
        await debug.continue(session);
        await debug.waitForStop(1000, session);
      } else if (action === 'pause') {
        await debug.pause(session);
        await debug.waitForStop(3000, session);
      } else if (action === 'restart') session = (await debug.restart(session)) || session;
      else if (action === 'stop') await debug.stop(session);
      else throw new Error('Unknown action.');
      const s = session.live ? session.stopped : null;
      const frame = s?.frames[s.frameIndex];
      return {
        session: session.name,
        state: session.live ? session.state : 'ended',
        ...(frame ? { stoppedAt: { path: frame.path, line: frame.line, function: frame.name }, reason: s.reason } : {}),
        ...(debug.sessions.length ? { sessions: debug.sessions.map((x) => ({ name: x.name, state: x.state })) } : {}),
      };
    },

    async debug_state({ frame, wait_seconds = 0, session }) {
      return debug.describe({ frame: frame == null ? null : Number(frame), waitSeconds: Math.min(Number(wait_seconds) || 0, 300), session: session || null });
    },

    async debug_evaluate({ expression, frame, session: which }) {
      if (!debug.active) throw new Error('No debug session.');
      const session = debug.session(which);
      if (!session) throw new Error(`No debug session "${which}".`);
      const result = await debug.evaluate(String(expression), { frameIndex: frame == null ? undefined : Number(frame), session });
      return { session: session.name, result: result.result, ...(result.type ? { type: result.type } : {}) };
    },

    // --- Claude Code's IDE tools (/ide) ------------------------------------------------------------
    async 'ide.openFile'({ filePath, startText, endText, selectToEndOfLine = false, makeFrontmost = true }) {
      const full = await resolvePath(filePath);
      const tab = await editor.openFile(full, { focus: makeFrontmost });
      if (!tab) throw new Error(`Could not open ${full}.`);
      if (startText && tab.kind === 'text') {
        const content = editor.textOf(tab);
        const from = content.indexOf(startText);
        if (from >= 0) {
          let to = from + startText.length;
          if (endText) {
            const end = content.indexOf(endText, to);
            if (end >= 0) to = end + endText.length;
          }
          if (selectToEndOfLine) {
            const newline = content.indexOf('\n', to);
            to = newline < 0 ? content.length : newline;
          }
          editor.view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
        }
      }
      if (makeFrontmost) api.window.focus();
      return text(`Opened file: ${full}`);
    },

    'ide.openDiff'({ old_file_path, new_file_path, new_file_contents, tab_name }, meta) {
      return new Promise(async (resolveRequest, reject) => {
        try {
          const target = await resolvePath(new_file_path || old_file_path);
          const source = await resolvePath(old_file_path || new_file_path);
          let original = '';
          try {
            original = (await fileText(source)).content;
          } catch {
            original = ''; // a new file
          }
          const name = String(tab_name || basename(target));
          finishDiff(name, false); // a new diff with the same name replaces the old one
          closeQuickInput();
          const proposed = String(new_file_contents ?? '');
          const tab = editor.openDiff({
            key: `ide:${name}`,
            targetPath: target,
            name: basename(target),
            description: 'Claude Code proposes',
            original,
            modified: proposed,
            controls: true,
            variant: 'ide',
            meta: { ideTab: name },
          });
          pendingDiffs.set(name, { tab, finish: resolveRequest, requestId: meta?.requestId, proposed, crlf: proposed.includes('\r\n') });
          ctx.onDiffsChanged?.();
          api.window.attention();
        } catch (err) {
          reject(err);
        }
      });
    },

    async 'ide.getCurrentSelection'() {
      const value = ctx.selection.current();
      return text(value ? { success: true, ...value } : { success: false, message: 'No active editor found' });
    },

    async 'ide.getLatestSelection'() {
      const value = ctx.selection.latest();
      return text(value ? { success: true, ...value } : { success: false, message: 'No selection available' });
    },

    async 'ide.getOpenEditors'() {
      return text({
        tabs: editor.tabs
          .filter((t) => t.path)
          .map((t) => ({ uri: pathToUri(t.path), isActive: t === editor.active, label: t.name, languageId: t.lang?.lsp?.languageId || t.lang?.id || 'plaintext', isDirty: !!t.dirty })),
      });
    },

    async 'ide.getWorkspaceFolders'() {
      const folder = root();
      return text({ success: true, folders: folder ? [{ name: basename(folder), uri: pathToUri(folder), path: folder }] : [], rootPath: folder || null });
    },

    async 'ide.getDiagnostics'({ uri }) {
      const only = uri ? await resolvePath(uriToPath(uri) || uri) : null;
      const byPath = new Map();
      for (const p of lsp.problems(only)) {
        if (!byPath.has(p.path)) byPath.set(p.path, []);
        byPath.get(p.path).push({
          message: p.message,
          severity: SEVERITY_NAMES[p.severity] || 'Error',
          range: { start: { line: p.line - 1, character: p.column - 1 }, end: { line: p.endLine - 1, character: p.endColumn - 1 } },
          ...(p.source ? { source: p.source } : {}),
          ...(p.code != null ? { code: String(p.code) } : {}),
        });
      }
      return text([...byPath].map(([path, diagnostics]) => ({ uri: pathToUri(path), diagnostics })));
    },

    async 'ide.checkDocumentDirty'({ filePath }) {
      const full = await resolvePath(filePath);
      const tab = editor.tabForPath(full);
      if (!tab) return text({ success: false, message: `Document not open: ${filePath}` });
      return text({ success: true, filePath: full, isDirty: !!tab.dirty, isUntitled: !!tab.untitled });
    },

    async 'ide.saveDocument'({ filePath }) {
      const full = await resolvePath(filePath);
      const tab = editor.tabForPath(full);
      if (!tab) return text({ success: false, message: `Document not open: ${filePath}` });
      const saved = await editor.save(tab);
      return text({ success: saved, filePath: full, saved, message: saved ? 'Document saved successfully' : 'Document could not be saved' });
    },

    async 'ide.close_tab'({ tab_name }) {
      if (!finishDiff(tab_name, false)) {
        const tab = editor.tabs.find((t) => t.meta?.ideTab === tab_name || t.name === tab_name);
        if (tab && !tab.dirty) editor.remove(tab);
      }
      return text('TAB_CLOSED');
    },

    async 'ide.closeAllDiffTabs'() {
      let count = 0;
      for (const name of [...pendingDiffs.keys()]) if (finishDiff(name, false)) count++;
      for (const tab of editor.tabs.filter((t) => t.meta?.ideTab)) {
        editor.remove(tab);
        count++;
      }
      return text(`CLOSED_${count}_DIFF_TABS`);
    },

  };

  return {
    handlers,
    /** The user accepted or rejected a proposed change (from the editor's buttons). */
    resolveDiff(tab, accepted) {
      const name = tab?.meta?.ideTab;
      return name ? finishDiff(name, accepted) : false;
    },
    /** A tab closed: a pending proposed change counts as rejected. */
    tabClosed(tab) {
      const name = tab?.meta?.ideTab;
      const pending = name && pendingDiffs.get(name);
      if (pending && pending.tab === tab) finishDiff(name, false);
    },
    /** The agent went away (request cancelled): close its diff. */
    cancel(requestId) {
      for (const [name, pending] of pendingDiffs) {
        if (pending.requestId !== requestId) continue;
        pendingDiffs.delete(name);
        if (editor.tabs.includes(pending.tab)) editor.remove(pending.tab);
      }
    },
    isPendingDiff: (tab) => !!tab?.meta?.ideTab && pendingDiffs.get(tab.meta.ideTab)?.tab === tab,
  };
}

