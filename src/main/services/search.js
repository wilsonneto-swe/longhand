// Search for the ⌘K palette (main process): the files of a folder (git's list when it is a
// repository, so .gitignore is respected; otherwise a walk that skips dependency and build
// folders), and text search through them, in the background, a newer search stopping an older one.
const { ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'dist', 'out', '.next', 'coverage', '.vs', '.idea', '.gradle', 'target', '.cache', '.turbo']);
const MAX_FILES = 50000;
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const cache = new Map(); // root → { at, files }

function gitFiles(root) {
  return new Promise((resolve) => {
    const child = spawn('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    const out = [];
    child.stdout.on('data', (d) => out.push(d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code !== 0) return resolve(null);
      const files = Buffer.concat(out).toString('utf8').split('\0').filter(Boolean);
      // Deleted files are still in the index: keep those on disk.
      resolve(files.filter((f) => fs.existsSync(path.join(root, f))).slice(0, MAX_FILES));
    });
  });
}

async function walkFiles(root) {
  const files = [];
  const visit = async (dir, rel) => {
    if (files.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.startsWith('.git')) await visit(path.join(dir, entry.name), childRel);
      } else if (entry.isFile()) files.push(childRel);
    }
  };
  await visit(root, '');
  return files;
}

/** The files of a folder, relative to it with "/" (cached for a few seconds). */
async function listFiles(root) {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < 5000) return hit.files;
  const files = (await gitFiles(root)) || (await walkFiles(root));
  cache.set(root, { at: Date.now(), files });
  return files;
}

let current = 0;

/**
 * Lines matching `query` in the folder's text files: [{ path (relative), line, column, length,
 * preview }]. A plain query matches as typed (case-insensitive unless caseSensitive); regex and
 * wholeWord work as in an editor's find.
 */
async function searchText({ root, query, regex = false, caseSensitive = false, wholeWord = false, maxResults = 300 }) {
  const id = ++current;
  if (!root || !query) return { results: [], files: 0 };
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `\\b${source}\\b`;
  let re;
  try {
    re = new RegExp(source, caseSensitive ? 'g' : 'gi');
  } catch (err) {
    throw new Error(`Not a valid regular expression: ${err.message}`);
  }
  const files = await listFiles(root);
  const results = [];
  let searched = 0;
  let truncated = false;
  const queue = files.slice();
  const worker = async () => {
    while (queue.length && results.length < maxResults && current === id) {
      const rel = queue.shift();
      const full = path.join(root, rel);
      let buffer;
      try {
        const stat = await fs.promises.stat(full);
        if (stat.size > MAX_FILE_SIZE) continue;
        buffer = await fs.promises.readFile(full);
      } catch {
        continue;
      }
      if (buffer.subarray(0, 8000).includes(0)) continue; // binary
      searched++;
      const lines = buffer.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < maxResults; i++) {
        const text = lines[i];
        re.lastIndex = 0;
        const m = re.exec(text);
        if (!m) continue;
        const start = Math.max(0, m.index - 60);
        const preview = (start ? '…' : '') + text.slice(start, start + 220).replace(/\t/g, '  ');
        results.push({ path: rel, line: i + 1, column: m.index + 1, length: Math.max(m[0].length, 1), preview, previewColumn: m.index - start + (start ? 1 : 0) });
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (results.length >= maxResults) truncated = true;
  if (current !== id) return { results: [], files: searched, cancelled: true };
  results.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
  return { results, files: searched, truncated };
}

function registerSearchService() {
  ipcMain.handle('search:files', async (_e, root) => (root ? listFiles(root) : []));
  ipcMain.handle('search:text', (_e, options) => searchText(options || {}));
  ipcMain.handle('search:invalidate', (_e, root) => {
    if (root) cache.delete(root);
    else cache.clear();
  });
}

module.exports = { registerSearchService, listFiles, searchText };
