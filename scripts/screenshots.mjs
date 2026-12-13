// The screenshots of the README (docs/screenshots/*.png), taken from a small demo project:
//
//   npm run build && node scripts/screenshots.mjs
//
// The window is 1440×900, as in design/DESIGN.md. Redis is shot when Docker can start the
// Redis of test/fixtures/db (LONGHAND_TEST_DOCKER=0 skips it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { launch, has, appDir } from '../test/lib.mjs';

process.env.LONGHAND_PLAIN_KEY = '1';
const OUT = path.join(appDir, 'docs', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const want = (name) => !only.length || only.includes(name);

// --- a local API for the .http shot ------------------------------------------------------------
const books = [
  { id: 1, title: 'Dune', author: 'Frank Herbert', year: 1965 },
  { id: 2, title: 'Neuromancer', author: 'William Gibson', year: 1984 },
];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && req.url === '/books') {
      res.statusCode = 201;
      return res.end(JSON.stringify({ id: 3, ...JSON.parse(body || '{}') }));
    }
    if (req.url.startsWith('/books')) return res.end(JSON.stringify(books));
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'not found' }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// --- Redis, when Docker is there -----------------------------------------------------------------
const fixtures = path.join(appDir, 'test', 'fixtures', 'db');
let redisUp = false;
let startedRedis = false; // stopped again at the end only if this script started it
if (want('redis') && process.env.LONGHAND_TEST_DOCKER !== '0' && has('docker', ['info'])) {
  startedRedis = !spawnSync('docker', ['compose', 'ps', '-q', 'redis'], { cwd: fixtures, encoding: 'utf8' }).stdout?.trim();
  redisUp = spawnSync('docker', ['compose', 'up', '-d', '--wait', 'redis'], { cwd: fixtures }).status === 0;
}

// --- the demo project ----------------------------------------------------------------------------
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-shots-')));
const root = path.join(base, 'bookshelf');
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
write(
  'src/shelf.ts',
  `export interface Book {
  id: number;
  title: string;
  author: string;
  year: number;
  tags: string[];
}

/** A small in-memory shelf of books, and a few ways to look at it. */
export class Shelf {
  private books = new Map<number, Book>();

  add(book: Book): Book {
    this.books.set(book.id, book);
    return book;
  }

  byAuthor(author: string): Book[] {
    return [...this.books.values()].filter((b) => b.author === author);
  }

  /** Books published between two years, oldest first. */
  between(from: number, to: number): Book[] {
    return [...this.books.values()]
      .filter((b) => b.year >= from && b.year <= to)
      .sort((a, b) => a.year - b.year);
  }

  tagged(tag: string): Book[] {
    return [...this.books.values()].filter((b) => b.tags.includes(tag));
  }
}
`
);
write('src/index.ts', `import { Shelf } from "./shelf";\n\nconst shelf = new Shelf();\nshelf.add({ id: 1, title: "Dune", author: "Frank Herbert", year: 1965, tags: ["classic"] });\nconsole.log(shelf.between(1960, 1970).map((b) => b.title));\n`);
write(
  'client/report.py',
  `import json
from dataclasses import dataclass


@dataclass
class Book:
    title: str
    author: str
    year: int


def decades(books):
    counts = {}
    for book in books:
        decade = book.year // 10 * 10
        counts[decade] = counts.get(decade, 0) + 1
    return counts


if __name__ == "__main__":
    shelf = [Book("Dune", "Frank Herbert", 1965), Book("Neuromancer", "William Gibson", 1984), Book("Hyperion", "Dan Simmons", 1989)]
    print(json.dumps(decades(shelf)))
`
);
write(
  'api.http',
  `@host = http://127.0.0.1:${port}

### List the books
# @name books
GET {{host}}/books
Accept: application/json

?? status == 200

### Add a book
POST {{host}}/books
Content-Type: application/json

{ "title": "Hyperion", "author": "Dan Simmons", "year": 1989 }

?? status == 201
`
);
write('README.md', '# Bookshelf\n\nA tiny shelf of books, to show Longhand.\n');
write('package.json', `${JSON.stringify({ name: 'bookshelf', version: '1.0.0', private: true }, null, 2)}\n`);
if (redisUp) {
  write('docker-compose.yml', 'services:\n  redis:\n    image: redis:7-alpine\n    command: ["redis-server", "--requirepass", "${REDIS_PASSWORD}"]\n    ports:\n      - "127.0.0.1:16380:6379"\n');
  write('.env', 'REDIS_PASSWORD=longhand-redis\n');
}
{
  const db = new DatabaseSync(path.join(root, 'library.db'));
  db.exec(`CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, year INTEGER, meta TEXT);
  INSERT INTO books (title, author, year, meta) VALUES
    ('Dune', 'Frank Herbert', 1965, '{"tags":["classic","desert"],"rating":4.8,"editions":{"first":"Chilton","latest":"Ace"}}'),
    ('Neuromancer', 'William Gibson', 1984, '{"tags":["cyberpunk"],"rating":4.4}'),
    ('Hyperion', 'Dan Simmons', 1989, '{"tags":["pilgrims","time"],"rating":4.6}'),
    ('The Left Hand of Darkness', 'Ursula K. Le Guin', 1969, '{"tags":["classic"],"rating":4.5}'),
    ('Foundation', 'Isaac Asimov', 1951, null);`);
  db.close();
}
// A Markdown page with a Mermaid diagram, and a drawing (Excaliboard's example).
write(
  'docs/ARCHITECTURE.md',
  [
    '# Architecture',
    '',
    'How the bookshelf is put together: an HTTP API in front of the shelf, SQLite for the books, Redis for sessions.',
    '',
    '> [!NOTE]',
    '> The diagram is Mermaid: edit it on the left and it redraws on the right.',
    '',
    '```mermaid',
    'flowchart LR',
    '  reader([Reader]) -->|HTTP| api[Bookshelf API]',
    '  api --> shelf[(library.db)]',
    '  api --> cache[(Redis sessions)]',
    '  api -. reports .-> report[client/report.py]',
    '```',
    '',
    '## Endpoints',
    '',
    '| Method | Path | What it does |',
    '| :----- | :--- | :----------- |',
    '| `GET` | `/books` | Lists the books |',
    '| `POST` | `/books` | Adds a book |',
    '',
    '## To do',
    '',
    '- [x] Search by tag',
    '- [ ] Import from a CSV file',
    '',
  ].join('\n')
);
fs.copyFileSync(path.join(appDir, 'docs', 'examples', 'Sharding.excalidraw'), path.join(root, 'docs', 'sharding.excalidraw'));
// Claude Code on the demo home's PATH (a stand-in), for the Connect an Agent picture.
fs.mkdirSync(path.join(base, '.local', 'bin'), { recursive: true });
fs.writeFileSync(path.join(base, '.local', 'bin', 'claude'), '#!/bin/sh\necho "claude (demo)"\n', { mode: 0o755 });
fs.writeFileSync(path.join(base, '.zshenv'), 'export PATH="$HOME/.local/bin:$PATH"\n');
fs.mkdirSync(path.join(base, 'Library', 'Application Support', 'Claude'), { recursive: true });

// Build output git ignores: dimmed in the explorer.
write('.gitignore', 'dist/\n*.log\n.env\n');
write('dist/shelf.js', '// built from src/shelf.ts\n');
const sh = (command, cwd = root) => execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
sh('git init -q -b main && git add -A && git -c user.name=Longhand -c user.email=demo@example.com commit -q -m "A shelf of books"');
// Some work in progress: edits, a staged change, a new file, and a worktree for a feature.
write(
  'src/shelf.ts',
  fs
    .readFileSync(path.join(root, 'src/shelf.ts'), 'utf8')
    .replace('    return [...this.books.values()].filter((b) => b.tags.includes(tag));', '    const wanted = tag.toLowerCase();\n    return [...this.books.values()].filter((b) => b.tags.some((t) => t.toLowerCase() === wanted));')
    .replace('  tagged(tag: string): Book[] {', '  get count(): number {\n    return this.books.size;\n  }\n\n  tagged(tag: string): Book[] {')
);
write('client/report.py', fs.readFileSync(path.join(root, 'client/report.py'), 'utf8').replace('def decades(books):', 'def decades(books):\n    """How many books came out in each decade."""'));
sh('git add client/report.py');
write('notes/ideas.md', '# Ideas\n\n- search by tag\n- import from a CSV file\n');
const worktree = path.join(base, 'bookshelf-search');
sh(`git worktree add -q -b feature/search "${worktree}"`);

// --- the app -------------------------------------------------------------------------------------
// The app sees the demo's folder as the home folder, so paths show as ~/bookshelf.
const realHome = process.env.HOME;
process.env.HOME = base;
const lh = await launch({ workspace: root });
process.env.HOME = realHome;
const { app, page, call, waitFor } = lh;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows()[0];
  win.setContentSize(1440, 900);
  win.center();
});
await sleep(800);
// The tools that drive this run connect as an agent: keep that out of the pictures.
await page.addStyleTag({ content: '.statusbar-item.agent-status { display: none !important; }' });
const shot = async (name) => {
  await sleep(400);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), scale: 'css' });
  console.log(`  ${name}.png`);
};
const openPanel = async (view) => {
  if (!(await page.isVisible('#panel'))) await page.keyboard.press('Meta+j');
  if (view) await page.click(`#panel-tab-${view}`);
};
const closePanel = async () => {
  if (await page.isVisible('#panel')) await page.keyboard.press('Meta+j');
};

console.log('Screenshots in docs/screenshots/:');
try {
  // The editor: changes marked in the gutter, the outline, the terminal.
  if (want('editor')) {
    await call('open_file', { path: path.join(root, 'src/index.ts') });
    await call('open_file', { path: path.join(root, 'src/shelf.ts'), line: 25 });
    await waitFor(async () => (await page.$$('.lh-change')).length > 0, 'change marks', 20000);
    await waitFor(async () => (await page.$$('#outline .outline-row')).length > 3, 'the outline', 30000);
    // A neutral prompt: the folder (blue), the branch (lavender), then ❯.
    const zsh = /zsh$/.test(process.env.SHELL || '');
    const prompt = zsh ? "export PS1='%F{blue}~/bookshelf%f %F{magenta}main%f %F{8}❯%f '" : "export PS1='\\[\\e[34m\\]~/bookshelf\\[\\e[0m\\] \\[\\e[35m\\]main\\[\\e[0m\\] ❯ '";
    await call('run_in_terminal', { command: `${prompt}; clear`, wait_seconds: 5 });
    await call('run_in_terminal', { command: 'git status --short && git log --oneline -3', wait_seconds: 5 });
    await openPanel('terminal');
    await call('open_file', { path: path.join(root, 'src/shelf.ts'), line: 24, column: 5 });
    await waitFor(async () => /between/.test(await page.textContent('#breadcrumb')), 'the breadcrumb');
    await shot('editor');
  }

  // ⌘K: files, symbols, text and commands in one place.
  if (want('search')) {
    await closePanel();
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('.search-palette');
    await page.keyboard.type('shelf');
    await waitFor(async () => (await page.$$('.search-palette .quick-input-group')).length >= 3, 'the groups', 20000);
    await sleep(1200);
    await shot('search');
    await page.keyboard.press('Escape');
  }

  // An agent explaining a change: comments and highlights on the lines.
  if (want('agent')) {
    if (!(await page.isVisible('#explorer'))) await page.click('#activity-explorer');
    await call('open_file', { path: path.join(root, 'src/shelf.ts'), line: 28 });
    await call('highlight', { highlights: [{ path: path.join(root, 'src/shelf.ts'), line: 34, endLine: 35, kind: 'rationale', label: 'case-insensitive' }] });
    await call('annotate', {
      annotations: [
        { path: path.join(root, 'src/shelf.ts'), line: 28, endLine: 30, kind: 'info', title: 'A count of the books', text: 'A getter, so callers write `shelf.count` and the size stays read-only.' },
        { path: path.join(root, 'src/shelf.ts'), line: 34, endLine: 35, kind: 'suggestion', title: 'Tags match in any case', text: '"Classic" and "classic" now find the same books. Lower-case the tags once, when a book is added, to skip this work on every search.' },
      ],
    });
    await closePanel();
    await page.addStyleTag({ content: '.statusbar-item.agent-status { display: inline-flex !important; }' });
    await shot('agent');
    await page.addStyleTag({ content: '.statusbar-item.agent-status { display: none !important; }' });
    await call('clear_annotations', {}).catch(() => {});
  }

  // Source control: staged and unstaged changes, worktrees, a diff.
  if (want('scm')) {
    await page.click('#activity-scm');
    await waitFor(async () => (await page.$$('#scm-view .scm-row')).length >= 4, 'the changes');
    await page.click('#scm-view .scm-row[data-path="src/shelf.ts"]');
    await waitFor(async () => (await page.$$('.cm-deletedChunk')).length > 0, 'the diff');
    await shot('source-control');
  }

  // Debugging Python: stopped at a breakpoint, with variables and the call stack.
  if (want('debug') && has('python3')) {
    await closePanel();
    await call('debug_breakpoints', { action: 'add', path: path.join(root, 'client/report.py'), line: 17 });
    await call('run', { debug: true, path: path.join(root, 'client/report.py') });
    await call('debug_state', { wait_seconds: 120 });
    if (!(await page.isVisible('#debug-view'))) await page.click('#activity-debug');
    await sleep(1500);
    await shot('debug');
    await call('debug_control', { action: 'stop' }).catch(() => {});
    await call('debug_breakpoints', { action: 'clear' });
  }

  // HTTP requests: the response next to the .http file, the run in the panel.
  if (want('http')) {
    if (!(await page.isVisible('#explorer'))) await page.click('#activity-explorer');
    await call('http_send', { path: path.join(root, 'api.http'), all: true });
    await waitFor(async () => await page.isVisible('#http-response'), 'the response');
    await page.click('#http-view .http-item:first-child');
    await shot('http');
  }

  // A database: the rows of a table, then a JSON value as a tree.
  if (want('database')) {
    await closePanel();
    await page.click('#activity-db');
    await page.click('#db-view .db-node.profile:has-text("library.db")');
    await waitFor(async () => (await page.$$('#db-view .db-node.table')).length > 0, 'the tables');
    await page.dblclick('#db-view .db-node.table:has-text("books")');
    await waitFor(async () => (await page.$$('#db-results tbody tr')).length === 5, 'the rows');
    await shot('database');
    await page.click('#db-results tbody tr:first-child td.json .db-cell-button');
    await page.waitForSelector('.db-modal .json-tree');
    await shot('database-json');
    await page.keyboard.press('Escape');
  }

  // Redis: keys by namespace, a hash, the console.
  if (redisUp && want('redis')) {
    await call('redis_command', {
      connection: 'redis',
      commands: ['FLUSHDB', 'HSET book:1 title Dune author "Frank Herbert" year 1965', 'HSET book:2 title Neuromancer author "William Gibson" year 1984', 'ZADD ratings 4.8 book:1 4.4 book:2', 'RPUSH queue:imports books.csv authors.csv', 'SADD tags classic cyberpunk desert', `SET session:abc '{"user":"ada","expires":"2026-12-31"}'`, 'EXPIRE session:abc 3600', 'XADD events * type checkout book 1'].join('\n'),
    });
    await page.click('#db-view .db-node.profile:has-text("redis")');
    await waitFor(async () => (await page.$$('#db-view .db-node.redis-key')).length > 0, 'the keys');
    await call('db_show', { connection: 'redis', key: 'book:1' });
    await shot('redis');
    await call('redis_command', { connection: 'redis', commands: 'HGETALL book:2\nZRANGE ratings 0 -1 WITHSCORES\nTTL session:abc\nXRANGE events - +', show: true });
    await shot('redis-console');
  }

  // Markdown: the source next to its preview, with a Mermaid diagram.
  if (want('markdown')) {
    await closePanel();
    await call('open_file', { path: path.join(root, 'docs/ARCHITECTURE.md') });
    await waitFor(() => page.$('#markdown-mode:not(.hidden)'), 'the Markdown views');
    await page.click('#markdown-mode button[data-mode="split"]');
    await waitFor(() => page.$('#markdown-preview .mermaid-diagram svg'), 'the diagram', 30000);
    await shot('markdown');
  }

  // A drawing: Excaliboard's system-design figures in the drawing editor.
  if (want('drawing')) {
    await closePanel();
    await call('open_file', { path: path.join(root, 'docs/sharding.excalidraw') });
    await waitFor(() => page.$('.excaliboard-view .excalidraw__canvas.interactive'), 'the drawing', 30000);
    await sleep(1500);
    await shot('drawing');
  }

  // Connect an Agent: the three ways, with the paths an installed Longhand shows.
  if (want('connect')) {
    await closePanel();
    await page.evaluate(() => document.querySelector('.statusbar-item.agent-status, .statusbar-item.agent-connect')?.click());
    await waitFor(() => page.$('.agent-setup-card'), 'the guide');
    await page.evaluate((checkout) => {
      const exe = `${checkout}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`;
      for (const pre of document.querySelectorAll('.agent-setup-code pre')) {
        pre.textContent = pre.textContent
          .replaceAll(exe, '/Applications/Longhand.app/Contents/MacOS/Longhand')
          .replaceAll(`${checkout}/bin/longhand.mjs`, '/Applications/Longhand.app/Contents/Resources/app.asar.unpacked/bin/longhand.mjs');
      }
      document.querySelector('.agent-setup-connected')?.remove(); // this script's own connection
    }, appDir);
    await shot('connect');
  }

  // A worktree: its own window, with the Worktree chip in the title bar and the status bar.
  if (want('worktree')) {
    await closePanel();
    await page.click('#activity-scm');
    await call('open_file', { path: worktree });
    await waitFor(async () => /worktree/.test((await page.getAttribute('#repo-pill', 'aria-label')) || ''), 'the worktree');
    await call('open_file', { path: path.join(worktree, 'src/shelf.ts'), line: 10 });
    await shot('worktree');
  }
} catch (err) {
  console.error(err);
  await page.screenshot({ path: path.join(OUT, '_failed.png'), scale: 'css' }).catch(() => {});
  process.exitCode = 1;
}

await lh.close();
server.close();
if (redisUp && startedRedis) spawnSync('docker', ['compose', 'rm', '--stop', '--force', '--volumes', 'redis'], { cwd: fixtures, stdio: 'ignore' });
fs.rmSync(base, { recursive: true, force: true });
fs.rmSync(lh.userData, { recursive: true, force: true });
fs.rmSync(lh.claudeDir, { recursive: true, force: true });
