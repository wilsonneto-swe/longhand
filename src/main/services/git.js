// Git service (main process), running the user's `git` binary: the queries the diff views
// need ("Compare with HEAD", "Show All Changes"), and source control: the repository, branch
// and worktree of the open folder, its staged and unstaged changes, staging, discarding (to
// the Trash for new files), committing, switching branches and managing worktrees.
const { ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const nodePath = require('path');
const fs = require('fs');

const MAX_FILE_SIZE = 5 * 1024 * 1024; // larger files are listed but not diffed
// Revision syntax we accept (branches, tags, SHAs, HEAD~2, main@{1}...). Never starts
// with "-", so a ref can't be read as an option.
const REF = /^[A-Za-z0-9_@][A-Za-z0-9_./~^@{}:+-]*$/;

function run(cwd, args, { input = '', maxBuffer = 64 * 1024 * 1024, raw = false, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    // GIT_OPTIONAL_LOCKS=0: don't take the index lock (an agent may run git at the same time).
    const child = spawn('git', args, { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    const out = [];
    const err = [];
    let size = 0;
    let tooLarge = false;
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBuffer) {
        tooLarge = true;
        child.kill();
      } else out.push(chunk);
    });
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('git is not installed or not on the PATH') : e));
    child.on('close', (code) => {
      if (tooLarge) {
        const e = new Error('git output too large');
        e.tooLarge = true;
        return reject(e);
      }
      if (!okCodes.includes(code)) return reject(new Error(Buffer.concat(err).toString('utf8').trim() || `git ${args[0]} exited with ${code}`));
      const stdout = Buffer.concat(out);
      resolve(raw ? stdout : stdout.toString('utf8'));
    });
    child.stdin.on('error', () => {}); // git may exit before reading its input
    child.stdin.end(input);
  });
}

function checkRef(ref, name) {
  if (typeof ref !== 'string' || !REF.test(ref)) throw new Error(`Invalid ${name} ${JSON.stringify(ref)}: expected a branch, tag, commit or expression like HEAD~1.`);
  return ref;
}

/** The repository's top folder, or null when `dir` is not inside a git repository. */
async function root(dir) {
  try {
    return (await run(dir, ['rev-parse', '--show-toplevel'])).trim() || null;
  } catch {
    return null;
  }
}

/** { ref, sha, short, subject } of a commit. */
async function describe(cwd, ref) {
  const out = await run(cwd, ['log', '-1', '--format=%H%x00%h%x00%s', '--end-of-options', checkRef(ref, 'ref'), '--']);
  const [sha, short, subject] = out.trim().split('\0');
  return { ref, sha, short, subject };
}

function parseNameStatus(out) {
  const tokens = out.split('\0');
  const files = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++];
    if (!code) continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[i++];
      files.push({ status: letter === 'R' ? 'R' : 'A', path: tokens[i++], oldPath: letter === 'R' ? oldPath : undefined });
    } else {
      files.push({ status: letter === 'D' || letter === 'A' ? letter : 'M', path: tokens[i++] });
    }
  }
  return files;
}

/**
 * Files that differ between `base` and `head`, or between `base` and the working tree
 * (untracked files included) when there is no `head`. `base` defaults to HEAD.
 */
async function changes({ root: cwd, base, head, paths = [] }) {
  const hasCommits = await run(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    () => true,
    () => false
  );
  let baseInfo;
  if (base) baseInfo = await describe(cwd, base);
  else if (hasCommits) baseInfo = await describe(cwd, 'HEAD');
  else {
    // A repository without commits: compare against the empty tree.
    const sha = (await run(cwd, ['hash-object', '-t', 'tree', '--stdin'])).trim();
    baseInfo = { ref: 'HEAD', sha, short: 'empty', subject: 'No commits yet' };
  }
  const headInfo = head ? await describe(cwd, head) : null;

  const args = ['diff', '--name-status', '-z', '-M', '--no-ext-diff', '--end-of-options', baseInfo.sha];
  if (headInfo) args.push(headInfo.sha);
  args.push('--', ...paths);
  const files = parseNameStatus(await run(cwd, args));

  if (!headInfo) {
    const untracked = await run(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]);
    for (const p of untracked.split('\0').filter(Boolean)) {
      if (!files.some((f) => f.path === p)) files.push({ status: 'A', path: p, untracked: true });
    }
  }
  return { base: baseInfo, head: headInfo, files };
}

/** The content of `path` (relative to the repository root) at `ref`, or in the index (`index: true`). */
async function show({ root: cwd, ref, path, index = false }) {
  if (!index) checkRef(ref, 'ref');
  let buffer;
  try {
    buffer = await run(cwd, ['cat-file', 'blob', index ? `:${path}` : `${ref}:${path}`], { raw: true, maxBuffer: MAX_FILE_SIZE });
  } catch (err) {
    if (err.tooLarge) return { tooLarge: true };
    return { missing: true };
  }
  if (buffer.subarray(0, 8000).includes(0)) return { binary: true };
  return { content: buffer.toString('utf8') };
}

/**
 * "What changed", as `git diff` prints it: tracked changes against `base` (default HEAD)
 * plus untracked files as additions. `path` limits it to one file or folder.
 */
async function diff({ root: cwd, base, path }) {
  const info = await changes({ root: cwd, base, paths: path ? [path] : [] });
  const args = ['diff', '--no-color', '--no-ext-diff', '-M', '--end-of-options', info.base.sha, '--'];
  if (path) args.push(path);
  let text = await run(cwd, args);
  for (const file of info.files.filter((f) => f.untracked)) {
    // --no-index exits with 1 when the files differ, which they always do here.
    text += await run(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', file.path], { okCodes: [0, 1] }).catch(() => '');
  }
  return { ...info, text };
}

/** Recent commits (of one file when `path` is given), to pick a version to compare with. */
async function log({ root: cwd, path, limit = 50 }) {
  const args = ['log', `-n${Math.min(Math.max(Number(limit) || 50, 1), 500)}`, '--format=%H%x00%h%x00%s%x00%an%x00%ar', '--'];
  if (path) args.push(path);
  const out = await run(cwd, args).catch(() => '');
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, short, subject, author, when] = line.split('\0');
      return { sha, short, subject, author, when };
    });
}

// --- source control ------------------------------------------------------------------------

const MAX_STATUS_FILES = 5000;

/** Paths from the renderer: relative to the repository, never options or outside it. */
function checkPaths(cwd, paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('No files given.');
  return paths.map((p) => {
    const rel = nodePath.isAbsolute(p) ? nodePath.relative(cwd, p) : String(p);
    if (!rel || rel.startsWith('..') || nodePath.isAbsolute(rel)) throw new Error(`${p} is not in the repository.`);
    return rel;
  });
}

/**
 * The repository of `dir` and its state: { root, name, branch, detached, sha, upstream, ahead,
 * behind, worktree: { linked, path, mainPath }, staged, unstaged, untracked, conflicts, ignored }.
 * `ignored` holds the paths git ignores, a wholly ignored folder as one entry ending in "/".
 * A linked worktree is detected as its git dir differing from the common dir. null outside a
 * repository.
 */
async function status(dir) {
  const top = await root(dir);
  if (!top) return null;
  const dirs = (await run(top, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])).trim().split('\n');
  const gitDir = nodePath.resolve(dirs[0]);
  const commonDir = nodePath.resolve(dirs[1] || dirs[0]);
  const linked = gitDir !== commonDir;
  const mainPath = nodePath.basename(commonDir) === '.git' ? nodePath.dirname(commonDir) : commonDir;
  // --ignored=matching: an ignored folder (node_modules/, out/) comes as one line, not its files.
  const out = await run(top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignored=matching']);
  const tokens = out.split('\0');
  const state = {
    root: top,
    name: nodePath.basename(mainPath).replace(/\.git$/, ''),
    branch: null,
    detached: false,
    sha: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    worktree: { linked, path: top, mainPath },
    staged: [],
    unstaged: [],
    untracked: [],
    conflicts: [],
    ignored: [],
    truncated: false,
  };
  const add = (list, entry) => {
    if (state.staged.length + state.unstaged.length + state.untracked.length + state.conflicts.length >= MAX_STATUS_FILES) state.truncated = true;
    else list.push(entry);
  };
  for (let i = 0; i < tokens.length; i++) {
    const line = tokens[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [key, ...rest] = line.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') state.sha = value === '(initial)' ? null : value;
      else if (key === 'branch.head') {
        state.detached = value === '(detached)';
        state.branch = state.detached ? null : value;
      } else if (key === 'branch.upstream') state.upstream = value;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) [state.ahead, state.behind] = [Number(m[1]), Number(m[2])];
      }
      continue;
    }
    const kind = line[0];
    if (kind === '?') add(state.untracked, { path: line.slice(2), status: 'U' });
    else if (kind === '!') {
      if (state.ignored.length < MAX_STATUS_FILES) state.ignored.push(line.slice(2));
    } else if (kind === '1' || kind === '2') {
      const parts = line.split(' ');
      const xy = parts[1];
      const path = parts.slice(kind === '1' ? 8 : 9).join(' ');
      const oldPath = kind === '2' ? tokens[++i] : undefined;
      if (xy[0] !== '.') add(state.staged, { path, status: xy[0] === 'C' ? 'A' : xy[0], ...(oldPath ? { oldPath } : {}) });
      if (xy[1] !== '.') add(state.unstaged, { path, status: xy[1] });
    } else if (kind === 'u') {
      const parts = line.split(' ');
      add(state.conflicts, { path: parts.slice(10).join(' '), status: '!', xy: parts[1] });
    }
  }
  return state;
}

/** Stage files (new, changed or deleted). */
async function stage({ root: cwd, paths }) {
  await run(cwd, ['add', '-A', '--', ...checkPaths(cwd, paths)]);
  return true;
}

/** Unstage files (keep their changes in the working tree). */
async function unstage({ root: cwd, paths }) {
  const rel = checkPaths(cwd, paths);
  const hasCommits = await run(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    () => true,
    () => false
  );
  if (hasCommits) await run(cwd, ['restore', '--staged', '--', ...rel]);
  else await run(cwd, ['rm', '--cached', '-r', '-q', '--', ...rel]);
  return true;
}

/** Discard working-tree changes: tracked files go back to their staged (or committed) content, new files to the Trash. */
async function discard({ root: cwd, paths, untracked = [] }) {
  const tracked = (paths || []).length ? checkPaths(cwd, paths) : [];
  if (tracked.length) await run(cwd, ['restore', '--worktree', '--', ...tracked]);
  for (const p of untracked.length ? checkPaths(cwd, untracked) : []) {
    const full = nodePath.join(cwd, p);
    if (fs.existsSync(full)) await shell.trashItem(full);
  }
  return true;
}

/** Commit what is staged (or, with all, every change: new files included). */
async function commit({ root: cwd, message, all = false, amend = false }) {
  if (!String(message || '').trim() && !amend) throw new Error('Write a commit message.');
  if (all) await run(cwd, ['add', '-A']);
  const args = ['commit', '--cleanup=strip', '-F', '-'];
  if (amend) args.push('--amend');
  await run(cwd, args, { input: String(message || '') });
  return describe(cwd, 'HEAD');
}

/** Local and remote branches: { name, remote, sha, upstream, current, worktree }. */
async function branches(cwd) {
  const out = await run(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname:short)%00%(upstream:short)%00%(HEAD)%00%(worktreepath)%00%(committerdate:relative)', 'refs/heads', 'refs/remotes']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, sha, upstream, head, worktree, when] = line.split('\0');
      const remote = ref.startsWith('refs/remotes/');
      return { name: ref.replace(/^refs\/(heads|remotes)\//, ''), remote, sha, upstream: upstream || null, current: head === '*', worktree: worktree || null, when };
    })
    .filter((b) => !(b.remote && b.name.endsWith('/HEAD')));
}

/** Switch branch; `create` makes a new branch (from `base`); a remote branch is tracked locally. */
async function switchBranch({ root: cwd, branch, create = false, base }) {
  const name = checkRef(branch, 'branch');
  if (create) await run(cwd, ['switch', '-c', name, ...(base ? [checkRef(base, 'base')] : [])]);
  else if (/^[^/]+\//.test(name) && (await branches(cwd)).some((b) => b.remote && b.name === name)) await run(cwd, ['switch', '--track', name]);
  else await run(cwd, ['switch', name]);
  return true;
}

/** The worktrees of the repository: { path, branch, sha, main, current, locked, prunable }. */
async function worktrees(cwd) {
  const out = await run(cwd, ['worktree', 'list', '--porcelain', '-z']);
  const list = [];
  let current = null;
  for (const field of out.split('\0')) {
    if (!field) {
      if (current) list.push(current);
      current = null;
      continue;
    }
    const [key, ...rest] = field.split(' ');
    const value = rest.join(' ');
    if (key === 'worktree') current = { path: value, branch: null, sha: null, detached: false, bare: false, locked: false, prunable: false };
    else if (!current) continue;
    else if (key === 'HEAD') current.sha = value;
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'detached') current.detached = true;
    else if (key === 'bare') current.bare = true;
    else if (key === 'locked') current.locked = true;
    else if (key === 'prunable') current.prunable = true;
  }
  if (current) list.push(current);
  const top = await root(cwd);
  return list.map((w, i) => ({ ...w, main: i === 0, current: !!top && nodePath.resolve(w.path) === nodePath.resolve(top) }));
}

/** A new worktree at `path`: on a new branch (`newBranch`, from `base`) or an existing one (`branch`). */
async function addWorktree({ root: cwd, path, branch, newBranch, base }) {
  if (!path) throw new Error('Choose a folder for the worktree.');
  const target = nodePath.resolve(cwd, path);
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`${target} already exists and is not empty.`);
  const args = ['worktree', 'add'];
  if (newBranch) args.push('-b', checkRef(newBranch, 'branch'));
  args.push('--', target);
  if (newBranch && base) args.push(checkRef(base, 'base'));
  else if (!newBranch && branch) args.push(checkRef(branch, 'branch'));
  await run(cwd, args);
  return { path: target };
}

/** Remove a worktree (its folder; the branch stays). */
async function removeWorktree({ root: cwd, path, force = false }) {
  await run(cwd, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', path]);
  return true;
}

// Watch the repository itself (HEAD, the index, refs), so commits and branch switches made in
// the terminal show up at once. The working tree is watched by the files service.
const watchers = new Map(); // webContents id → [FSWatcher]

function unwatch(id) {
  for (const w of watchers.get(id) || []) w.close();
  watchers.delete(id);
}

async function watch(event, dir) {
  const id = event.sender.id;
  unwatch(id);
  const top = dir && (await root(dir));
  if (!top) return false;
  const dirs = (await run(top, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])).trim().split('\n').map((d) => nodePath.resolve(d));
  let timer = null;
  const notify = (file) => {
    if (file && (/(^|[\\/])(objects|logs)([\\/]|$)/.test(file) || file.endsWith('.lock'))) return;
    clearTimeout(timer);
    timer = setTimeout(() => !event.sender.isDestroyed() && event.sender.send('git:changed'), 250);
  };
  const list = [];
  for (const d of new Set(dirs)) {
    try {
      // The common dir holds the refs (recursive); a linked worktree's own dir holds its HEAD and index.
      list.push(fs.watch(d, { recursive: d === dirs[1] || dirs.length === 1 }, (_type, file) => notify(file ? String(file) : '')));
    } catch {
      /* not watchable: the window's focus still refreshes */
    }
  }
  watchers.set(id, list);
  event.sender.once('destroyed', () => unwatch(id));
  return true;
}

function registerGitService() {
  ipcMain.handle('git:watch', (event, dir) => watch(event, dir));
  ipcMain.handle('git:root', (_e, dir) => root(dir));
  ipcMain.handle('git:status', (_e, dir) => status(dir));
  ipcMain.handle('git:stage', (_e, options) => stage(options));
  ipcMain.handle('git:unstage', (_e, options) => unstage(options));
  ipcMain.handle('git:discard', (_e, options) => discard(options));
  ipcMain.handle('git:commit', (_e, options) => commit(options));
  ipcMain.handle('git:branches', (_e, dir) => branches(dir));
  ipcMain.handle('git:switch', (_e, options) => switchBranch(options));
  ipcMain.handle('git:worktrees', (_e, dir) => worktrees(dir));
  ipcMain.handle('git:addWorktree', (_e, options) => addWorktree(options));
  ipcMain.handle('git:removeWorktree', (_e, options) => removeWorktree(options));
  ipcMain.handle('git:changes', (_e, options) => changes(options));
  ipcMain.handle('git:show', (_e, options) => show(options));
  ipcMain.handle('git:diff', (_e, options) => diff(options));
  ipcMain.handle('git:log', (_e, options) => log(options));
}

module.exports = { registerGitService };
