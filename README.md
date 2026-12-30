<p align="center"><img src="build/icon.png" width="128" alt="Longhand icon"></p>

<h1 align="center">Longhand</h1>

<p align="center">
A quiet, dark code editor for people who still write code by hand.<br>
Real language servers, debuggers, git, databases, HTTP requests, Markdown with Mermaid, and<br>
drawings, with <b>no AI inside</b>:<br>
coding agents connect from the outside and work where you can see them.
</p>

![Longhand: the editor, the explorer with git status, the outline and the terminal](docs/screenshots/editor.png)

Longhand is a desktop editor built with Electron and CodeMirror. Each part of the window is a
floating rounded panel on a dark base: the activity rail, the side bar, the tabbed editor, the
bottom panel. It aims to be small, fast and readable, and to stay out of your way.

- [Features](#features)
- [Install and run](#install-and-run)
- [A tour](#a-tour): [search](#search-k) · [source control](#source-control-and-worktrees) ·
  [running and debugging](#running-and-debugging) · [HTTP requests](#http-requests) ·
  [databases](#databases) · [Redis](#redis) · [Markdown and Mermaid](#markdown-and-mermaid) ·
  [drawings](#drawings) · [agents](#agents)
- [Languages](#languages) · [Keyboard shortcuts](#keyboard-shortcuts) · [longhand.json](#longhandjson)
- [How it is built](#how-it-is-built) · [Development](#development) · [Privacy and security](#privacy-and-security)

## Features

| | |
| --- | --- |
| **Editor** | Tabs, a minimap, indent guides, a soft current-line band, bracket matching, folding, find and replace, multi-cursor, word wrap (`⌥Z`). Line endings and BOMs are kept. Files reload when they change on disk. |
| **Code intelligence** | Completion, errors and warnings, hover, signatures, go to definition, references, rename and format, from real language servers (TypeScript and JavaScript with React, Python, C#, YAML, Dockerfile, `.env`). An **Outline** of the file and a breadcrumb that follows the cursor. |
| **Search (`⌘K`)** | One palette for files (fuzzy), symbols (of the file, or the whole folder), text in every file (case, whole word, regular expressions) and commands. |
| **Source control** | Staged and unstaged changes in the side bar, with stage, unstage, discard, commit and diffs. Branches and **worktrees** in the title bar, the status bar and the view. Discreet marks in the editor's gutter on the lines you added or changed. |
| **Run and debug** | Run the current file or a configuration. Debug .NET, Python and Node.js/TypeScript, several programs at once (a client and the API it calls), or attach to a program started in the terminal. |
| **HTTP requests** | `.http` / `.rest` files sent with httpyac: send one or all, the response next to the file, the run's results and errors below, cURL in one click, environments. |
| **Databases** | PostgreSQL, SQL Server, SQLite and **Redis**. The connections of your `docker-compose` file and SQLite files show up by themselves. Query tabs with the results below, a magnifier for rows and JSON (as a foldable tree), editing data, schemas. |
| **Markdown and Mermaid** | GitHub's Markdown in a preview next to the editor or on its own: tables, task lists, alerts, footnotes, math, emoji, front matter, code highlighted like the editor. Mermaid diagrams in code blocks and `.mmd` files, with their errors shown as you type and a viewer that zooms. A Markdown file opens in the preview, and the view you choose is remembered. |
| **Drawings** | `.excalidraw` files open in [Excalidraw](https://excalidraw.com), with the system-design figures of [Excaliboard](https://github.com/wilsonneto-swe/excaliboard-obsidian) (database, queue, topic, stream, user, phone, browser, LLM, agent...). Plain files that excalidraw.com opens, saved as you draw, never online. |
| **Terminal** | Your login shell, several terminals, a Run terminal, drawn as terminals usually are, so full-screen programs look right. |
| **Agents** | No AI inside. Claude Code connects by itself when it runs in Longhand's terminal (`/ide`); **Agent → Connect Claude Code or Claude Desktop…** adds Longhand to Claude Code in every project or to Claude Desktop in one click. Agents get the same tools you have: edit, run, debug, query, send requests, comment on and highlight code, all on screen. |

## Install and run

### On a Mac: clone and install (the default today)

```sh
git clone https://github.com/wilsonneto-swe/longhand.git
cd longhand
./install.sh
```

`install.sh` builds Longhand for your Mac (Apple silicon or Intel) and puts `Longhand.app` in
**Applications** (in `~/Applications` if `/Applications` isn't writable). Because it is built on
your Mac, it opens right away: macOS asks you to allow only apps that were downloaded. It needs git
(`xcode-select --install`) and [Node.js](https://nodejs.org) 22.13 or later. The first run
downloads about 800 MB of dependencies and takes a few minutes; later runs take about a minute.

**To update**, quit Longhand and run `./install.sh --update`: it pulls the latest version, then
builds and installs it again in the same place, so your agent setups (see [Agents](#agents)) keep
working.

**Or build it and copy it yourself:**

```sh
npm install
npm run dist    # the app for this Mac, in dist/
```

Then drag `dist/mac-arm64/Longhand.app` (Apple silicon) or `dist/mac/Longhand.app` (Intel) into
**Applications**.

Open a folder from a terminal with `open -a Longhand ~/code/my-project`. The language servers for
TypeScript/JavaScript, Python, YAML and Dockerfile come with the app; the C# server and the
debuggers are downloaded the first time they are needed. git, Docker (optional) and the runtimes
you use (Python 3, the .NET SDK, Node.js) come from your system.

### Or download a release

Each [release](https://github.com/wilsonneto-swe/longhand/releases/latest) has a disk image for
each kind of Mac: `Longhand-<version>-arm64.dmg` for Apple silicon (M1 and later),
`Longhand-<version>-x64.dmg` for Intel. Open it and drag **Longhand** into **Applications**.

A downloaded Longhand is not notarized by Apple yet, so macOS blocks it the first time, and again
after each new version ("Apple could not verify…"). Click **Done**, open **System Settings →
Privacy & Security**, click **Open Anyway** next to the message about Longhand, and confirm. Or, in
a terminal: `xattr -dr com.apple.quarantine /Applications/Longhand.app`.

### Run from the source (any platform)

Requirements: [Node.js](https://nodejs.org) 22.13+ (23.6+ to run TypeScript files directly), git,
and the runtimes you want to use (Python 3, the .NET SDK for C#, Node.js). Docker is optional: it
runs the databases of a `docker-compose` file.

```sh
npm install
npm start                       # reopens the last folder (or starts empty)
npm start -- ~/code/my-project  # opens a folder
```

Electron downloads its own binary the first time it runs. The terminal backend (`node-pty`) ships
prebuilt binaries for macOS and Windows; on Linux it compiles during `npm install` (Python and a
C++ toolchain, e.g. `build-essential`). `npm run dist` also builds the app on Windows (an `.exe`
installer) and Linux (an `.AppImage`); `npm run dist:mac` builds the two disk images of a release.

## A tour

### The window

The title bar holds the **repository pill** (repository, branch, and a teal **Worktree** chip
when the folder is a linked git worktree; click it to switch branches or worktrees) and the
**search pill** (`⌘K`). The activity rail on the left switches the side bar between Explorer,
Source Control, Run and Debug, and Database; Search opens the palette. The bottom panel has
segmented tabs (Terminal, Problems, Debug Console, HTTP) and a **Run** button. The status bar shows
the repository and branch (with what is ahead or behind its upstream), the worktree, problems,
the cursor, indentation, encoding, line endings, language, and the language server's state.

The explorer marks changed files with their git letter (**M** modified, **A** added, **U** new,
**D** deleted) and folders that hold changes with a dot; what git ignores (`node_modules`, build
output, logs) is dimmed. Below the tree, the **Outline** lists the
symbols of the file in front; the breadcrumb under the tabs shows where the cursor is.

### Search (`⌘K`)

![The ⌘K palette: files, symbols and text for "shelf"](docs/screenshots/search.png)

`⌘K` (or the search pill) opens one palette for everything, grouped: **Files** (fuzzy, by name or
path; the folder's git files, so `.gitignore` is respected), **Symbols** (the file in front, from
its language server, and the whole folder), **Text** (every file of the folder; *Aa* match case,
*ab* whole word, *.\** regular expression) and **Commands** (with their shortcuts).

The chips narrow it, `Tab` moves between them, and so do prefixes: `>` commands, `@` symbols of
the file, `#` symbols of the folder, `/` text. Direct shortcuts: `⌘P` files, `⇧⌘O` symbols,
`⌘T` symbols of the folder, `⇧⌘F` text (with the selection), `⇧⌘P` commands.

### Source control and worktrees

![The Source Control view and a diff of a changed file](docs/screenshots/source-control.png)

**Source Control** (`⇧⌘G`) lists the **staged** and **unstaged** changes (and merge conflicts),
each with its letter. Hover a file to open it, stage (+), unstage (−) or discard it (after asking;
new files go to the Trash). Click it to see its diff: staged changes against the last commit,
unstaged ones against what is staged. Write a message and press `⌘↵` (or **Commit**) to commit
what is staged; with nothing staged, Longhand offers to stage everything first.

The editor's gutter marks the lines that differ from the last commit: a teal bar for added
lines, blue for changed ones, a small pencil-coloured notch where lines were deleted. They follow
your typing.

![A linked worktree: the Worktree chip in the title bar and the status bar](docs/screenshots/worktree.png)

**Worktrees.** The view lists the repository's worktrees. Open one in the window, remove it, or
add one on a new branch (**Add Worktree...**, also in the repository pill). A linked worktree is
recognised by its git folder (`git rev-parse --git-dir` differs from `--git-common-dir`). The
title bar then shows the **Worktree** chip, the status bar shows its path, and its changes are its
own. The repository pill switches branches (local or remote), creates branches, and opens a
branch's worktree when it is checked out in one. Commits, switches and rebases you do in the
terminal show up at once: Longhand watches the repository.

### Running and debugging

![Debugging Python: stopped at a breakpoint, with variables and the call stack](docs/screenshots/debug.png)

`Ctrl+F5` (or **Run**) saves and runs the file in a **Run** terminal (Python: `python3`, JS/TS:
`node`, C#: `dotnet run`). `F5` starts the debugger with the configuration selected in **Run and
Debug**, or for the current file:

| Language | Debugger | Notes |
| --- | --- | --- |
| C# / .NET | [netcoredbg](https://github.com/Samsung/netcoredbg) | builds the project first; a `.cs` file debugs the nearest `.csproj`, or itself as a .NET 10+ file-based app |
| Python | [debugpy](https://github.com/microsoft/debugpy) | installed with pip for the project's Python (`.venv` first); the program runs in a terminal, so it can read input |
| JavaScript / TypeScript | [js-debug](https://github.com/microsoft/vscode-js-debug) | `.ts` runs with Node's type stripping; child processes and workers too |

The debuggers are downloaded once, into Longhand's profile folder. Breakpoints (also
conditional), stepping, variables, the call stack and the **Debug Console**.

**Several programs at once.** A Python or JavaScript client and the .NET API it calls can be
debugged together, end to end: start a compound, start one configuration then another, or attach
to the second program. The session that stops takes the focus; Call Stack shows one group per
session. **Attach to Process...** attaches to a program started in the terminal (.NET and Node.js
by process id, Python started with `python -m debugpy --listen 5678 app.py`).

### HTTP requests

![A .http file with the response next to it, and the run in the bottom panel](docs/screenshots/http.png)

Files ending in `.http` or `.rest` hold requests, in the format of
[httpyac](https://httpyac.github.io), which Longhand uses to send them:

```http
@host = http://localhost:5000

### Log in
# @name login
POST {{host}}/login
Content-Type: application/json

{ "user": "ada", "password": "{{password}}" }

?? status == 200

### Orders of the user
GET {{host}}/orders?limit=10
Authorization: Bearer {{login.token}}
```

Click **▶ Send Request** above a request (or `⌥⌘R`), or **Send All**. The response opens next to
the file: status, time, size, the body (highlighted and foldable), headers, the request as sent,
test results (`??` lines), timings and the cURL command. The **HTTP** panel lists the run's
requests and says under each failure what went wrong. **Copy as cURL** (`⌥⌘C`), move between
requests (`⌥]` / `⌥[`), and environments from `.env`, `http-client.env.json` or the httpyac config.

### Databases

![A query tab: SELECT on a SQLite table with the rows below](docs/screenshots/database.png)

The **Database** view lists your connections: those **found in the folder** (the PostgreSQL,
SQL Server and Redis services of its `docker-compose` file, with the published port, user and
password from the service's environment and `.env`; the SQLite files at its root) and those
**you add** with `+` (a form, or paste a connection string such as
`postgres://user:pass@host:5432/app`, `Server=host,1433;Database=app;User Id=sa;Password=...` or
`redis://:pass@host:6379/0`; **Test Connection** first).

Saved connections, passwords included, are encrypted (AES-256-GCM) in Longhand's own profile
folder, never in the project. The key is kept by the system's keychain (macOS Keychain, Windows
DPAPI, the Secret Service on Linux); where there is none, it sits next to them in a file only your
user can read. Passwords are never given to agents.

Open a connection to see its databases (with only one, straight to its tables), its tables and
views, and their columns (key, type, foreign keys). On a table:

- **Double-click** (or **Select Top 1000**): a query tab with the `SELECT`, run, with the rows in a
  grid below the editor. Several statements give several result tabs; **Messages** lists what
  each statement did, or the error.
- **The magnifiers**: 🔍 at the start of a row opens all its values; on a JSON value (`json`,
  `jsonb`, or text holding JSON), `{}` opens it formatted as a tree you fold and unfold.
- **Edit Data**: change cells (`NULL` sets null), add and delete rows, then **Save Changes** (one
  transaction, by primary key).
- **Show Schema**: columns, types, nullability, defaults, keys, foreign keys and indexes.
- **New Query**: highlighting and completion in the connection's dialect (and its table names).
  `⌘↵` or `F5` runs the selection or the whole text; SQL Server batches can be split with `GO`.

![A JSON value of a row, opened as a foldable tree](docs/screenshots/database-json.png)

### Redis

![A Redis hash in its tab, and the keys grouped by namespace](docs/screenshots/redis.png)

Redis (and compatible servers such as Valkey and KeyDB) shows its databases (`db0`..`dbN`, with
their key counts) and their keys, **grouped by namespace** (the parts before `:`), each with its
type (STR, HASH, LIST, SET, ZSET, STRM, JSON) and its TTL. Filter them with text or a glob
(`user:*`). Keys are read with `SCAN`, never `KEYS`.

A key opens in a tab that shows and edits it by type: a **string** (JSON shown as a tree), a
**hash** (fields and values; filter the fields), a **list** (push at either end, set or remove an
item), a **set**, a **sorted set** (members and scores) or a **stream** (entries; add one). Set or
remove its expiry, rename it, delete it. **New Key** creates one of any type.

![The Redis console: commands and their replies](docs/screenshots/redis-console.png)

**Open Console** gives a tab for Redis commands, one per line (`⌘↵` runs them). Replies print as
`redis-cli` prints them, JSON strings get a magnifier, and `SELECT n` moves the console to another
database.

### Markdown and Mermaid

![A README with a Mermaid diagram, the source next to its preview](docs/screenshots/markdown.png)

A Markdown file opens in its **preview**, rendered as GitHub renders a README: tables (with their
alignment), task lists, alerts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`...), footnotes, emoji
(`:tada:`), heading anchors, math (`$…$`, `$$…$$`, ```math, typeset with KaTeX), front matter,
pictures from the folder, and code highlighted like the editor. The buttons at the top right show
the **source**, both **side by side** (they scroll together; a double-click in the preview goes to
its line) or the **preview** alone; `⇧⌘V` switches between source and preview. The view you choose
is the one the next Markdown file opens in. The Outline lists the headings.

**Mermaid** diagrams (```mermaid blocks, and `.mmd` / `.mermaid` files, which show as their
diagram) render in the design's colours as you type. While a diagram has an error, Mermaid's message
shows over the last version that rendered, so you can keep typing. A diagram opens in a viewer that
zooms and pans, and copies as SVG. The preview is sanitized: a file's scripts, frames, styles and
event handlers never run.

### Drawings

![A system-design drawing in the drawing editor](docs/screenshots/drawing.png)

A `.excalidraw` file opens in the drawing editor: [Excalidraw](https://excalidraw.com) with the
system-design figures of [Excaliboard](https://github.com/wilsonneto-swe/excaliboard-obsidian), whose
editor Longhand shares. The figures (a database, a table, a message, an
event, a queue, a topic, a stream, a user, a phone, a browser, a model, a neural network, an LLM, an
agent and an agent loop) are in the toolbar, each with a key of its own; arrows attach to them. A
drawing is a plain file that excalidraw.com opens, written only after a real edit (2 seconds after
it, at once with `⌘S`, and when its tab closes), so opening, scrolling and zooming never change it.
Each drawing opens where you left it. Fonts are bundled and nothing goes online. To start one,
right-click a folder in the explorer and choose **New Drawing…** (it asks for the name), or use
**File → New Drawing**.

### Agents

![An agent explaining a change with comments and highlights on the lines](docs/screenshots/agent.png)

Longhand has no AI of its own. Agents use it the way you do, and you watch them work.

**Claude Code's IDE integration (`/ide`).** Run `claude` in Longhand's terminal and it connects
by itself (or run `claude` in a folder Longhand has open and type `/ide`). Claude Code then sees
your selection (`⌥⌘K` sends the selected lines), reads the Problems, and shows each edit it wants
to make as a diff in Longhand, where you accept or reject it. Claude Code passes the model only
two of an IDE's tools, `getDiagnostics` and `executeCode`; Longhand, having no notebooks, makes
`executeCode` run its own tools (`{"tool": "db_show", "arguments": {...}}`), and tells the model
so. Nothing to set up.

**Connect Claude Code or Claude Desktop.** **Agent → Connect Claude Code or Claude Desktop…** (or
the plug in the status bar) shows the three ways, each with a button:

![Connect an Agent: Claude Code in the terminal, in every project, and Claude Desktop](docs/screenshots/connect.png)

1. **Claude Code in Longhand's terminal**: runs `claude` in a new terminal. Nothing to set up.
2. **Claude Code in every project** (MCP): types this into a terminal, once:

   ```sh
   claude mcp add --scope user longhand -e ELECTRON_RUN_AS_NODE=1 -- \
     "/Applications/Longhand.app/Contents/MacOS/Longhand" \
     "/Applications/Longhand.app/Contents/Resources/app.asar.unpacked/bin/longhand.mjs" mcp
   ```

3. **Claude Desktop**: adds this to its `claude_desktop_config.json` (after asking, keeping the
   rest of the file); quit and reopen Claude Desktop:

   ```json
   {
     "mcpServers": {
       "longhand": {
         "command": "/Applications/Longhand.app/Contents/MacOS/Longhand",
         "args": ["/Applications/Longhand.app/Contents/Resources/app.asar.unpacked/bin/longhand.mjs", "mcp"],
         "env": { "ELECTRON_RUN_AS_NODE": "1" }
       }
     }
   }
   ```

The paths are those of your copy of Longhand (the guide shows them). Longhand's own binary runs the
MCP server, so no Node.js is needed, and it starts Longhand when an agent needs it. From a
checkout, `node bin/longhand.mjs setup` prints the same for it. The tools, each by name, for any MCP
client:

| | |
| --- | --- |
| Workspace | `get_state` (open folder, file, selection, tabs, terminals, what a query shows), `list_files`, `read_file` (unsaved edits included), `open_file` |
| Editing | `edit_file` (through the editor: you see it and can undo it), `save_file`, `close_file`, `create_path`, `rename_path`, `delete_path` (to the Trash), `reveal_in_explorer` |
| Terminal | `run_in_terminal` (returns the output), `read_terminal`, `send_to_terminal`, `list_terminals`, `kill_terminal` |
| Explaining | `annotate` (comment cards under lines), `highlight` (tinted lines with a label), `get_comments` (your replies), `clear_annotations` |
| Diffs | `show_diff` (a file against a git version), `show_changes` (everything, as `git diff`) |
| Code | `get_diagnostics`, `code_navigation` (definition, references, hover) |
| HTTP | `http_requests`, `http_send` (one or all, on screen or not), `http_responses`, `http_curl`, `http_cancel` |
| Run and debug | `run` (with or without the debugger), `list_processes`, `debug_attach`, `debug_breakpoints`, `debug_control`, `debug_state`, `debug_evaluate`; `session` picks one of several |
| Databases | `db_connections` (never passwords), `db_databases`, `db_tables`, `db_describe`, `db_query` (rows as objects; `show` runs it on screen), `db_results` (what a query tab shows), `db_show` (a table's rows, schema or edit grid, a query, a row or a JSON value, a Redis key or console) |
| Redis | `redis_keys` (by pattern and type), `redis_read` (a key's value by type), `redis_command` (commands, on screen or not) |

The same file is a small CLI: `longhand [path[:line]]`, `longhand state`, `longhand diff <file>`,
`longhand changes`, `longhand run [--debug]`, `longhand call <tool> [json]`, `longhand help`.

## Languages

The language mode follows the file name. Each language gets its features from an open-source
language server:

| Files | Server | Features |
| --- | --- | --- |
| `.js` `.mjs` `.cjs` `.jsx` `.ts` `.mts` `.cts` `.tsx` | [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server) + TypeScript (the project's own version when it has one) | completion (auto-imports too), type errors, hover, signatures, definition, references, rename, format, symbols; React (JSX/TSX) included |
| `.py` | [Pyright](https://github.com/microsoft/pyright) (uses `.venv` / `venv` when the folder has one) | completion, type checking, hover, definition, references, rename, symbols |
| `.cs` | [csharp-ls](https://github.com/razzmatazz/csharp-language-server), installed as a `dotnet tool` on first use; needs the .NET SDK | completion, compiler errors, hover, definition, references, rename, format, symbols |
| `.yml` `.yaml` | [yaml-language-server](https://github.com/redhat-developer/yaml-language-server) | syntax errors, schema validation and completion (docker-compose, CI workflows, Kubernetes... from SchemaStore, or `# yaml-language-server: $schema=...`) |
| `Dockerfile`, `*.dockerfile` | [dockerfile-language-server](https://github.com/rcjsuen/dockerfile-language-server-nodejs) | unknown or malformed instructions, completion, hover |
| `.env`, `.env.*` | Longhand itself | lines that aren't `KEY=VALUE`, invalid names, duplicate keys, unclosed quotes; completion of names from sibling files such as `.env.example` |
| `.sql`, `.redis`, `.http` | Longhand itself | highlighting and completion in the connection's dialect, Redis commands, requests |

Highlighting also covers JSON, shell scripts, diffs, Markdown (with its front matter and the
languages of its code blocks) and Mermaid. The status bar shows the active file's server (click it
for its log).

## Keyboard shortcuts

On Windows and Linux, `⌘` is `Ctrl`, `⌥` is `Alt` and `⇧` is `Shift`.

| Action | Keys |
| --- | --- |
| Search everything / files / commands | `⌘K` / `⌘P` / `⇧⌘P` |
| Symbols in the file / in the folder / text in the files | `⇧⌘O` / `⌘T` / `⇧⌘F` |
| Explorer / Source Control / Run and Debug | `⇧⌘E` / `⇧⌘G` / `⇧⌘D` |
| Toggle side bar / panel / terminal | `⌘B` / `⌘J` / ``⌃` `` |
| Problems / Debug Console | `⇧⌘M` / `⇧⌘Y` |
| Open folder / new file / save / save all | `⌘O` / `⌘N` / `⌘S` / `⌥⌘S` |
| Close editor / next, previous editor | `⌘W` / `⌃Tab`, `⌃⇧Tab` |
| Find / replace / go to line | `⌘F` / `⌥⌘F` / `⌃G` |
| Toggle comment / trigger completion | `⌘/` / `⌃Space` |
| Toggle word wrap | `⌥Z` |
| Definition / references / rename / format | `F12` / `⇧F12` / `F2` / `⇧⌥F` |
| Next problem | `F8` |
| Debug / run / stop / restart | `F5` / `⌃F5` / `⇧F5` / `⇧⌘F5` |
| Step over / into / out, pause | `F10` / `F11` / `⇧F11`, `F6` |
| Toggle breakpoint | `F9` |
| Run the query (SQL and Redis tabs) | `⌘↵` or `F5` |
| Commit (in the message box) | `⌘↵` |
| Send request / all / copy as cURL (`.http`) | `⌥⌘R` / `⇧⌥⌘R` / `⌥⌘C` |
| Next / previous request (`.http`) | `⌥]` / `⌥[` |
| Send selection to Claude Code / comment on lines | `⌥⌘K` / `⌥⌘/` |
| Markdown: source or preview / side by side | `⇧⌘V` / `⌥⌘V` |

Shortcuts work wherever the focus is, the terminal included.

## longhand.json

Put a `longhand.json` in the root of the folder to change how files run and to add debug
configurations. Comments and trailing commas are allowed.

```jsonc
{
  "run": {
    "command": "dotnet run --project App/App.csproj", // for every file (default: run the file)
    "cwd": "${workspaceFolder}",
    "languages": { "python": "python3 -m myapp" } // per language; wins over "command"
  },
  "configurations": [
    { "name": "API", "type": "dotnet", "request": "launch", "project": "src/Api/Api.csproj", "args": ["--urls", "http://localhost:5000"] },
    { "name": "Script", "type": "python", "request": "launch", "program": "${file}", "env": { "DEBUG": "1" } },
    { "name": "Server", "type": "node", "request": "launch", "program": "server.ts" },
    { "name": "Tool", "type": "python", "request": "launch", "module": "tools.sync", "noDebug": true },
    { "name": "Attach to .NET", "type": "dotnet", "request": "attach", "processId": "${command:pickProcess}" },
    { "name": "Attach to Node", "type": "node", "request": "attach", "port": 9229 },
    { "name": "Attach to Python", "type": "python", "request": "attach", "port": 5678 }
  ],
  "compounds": [{ "name": "API + Script", "configurations": ["API", "Script"], "stopAll": true }]
}
```

Variables: `${workspaceFolder}`, `${workspaceFolderBasename}`, `${file}`, `${relativeFile}`,
`${fileBasename}`, `${fileBasenameNoExtension}`, `${fileDirname}`, `${fileExtname}`.

## How it is built

```
bin/longhand.mjs            MCP server (stdio) and CLI; talks to the app over a local socket
scripts/                    the screenshots, the drawing editor's build (offline, the figures)
src/
  shared/                   the tool catalog and socket path, used by the app and bin/
  main/                     Electron main process
    main.js                 window, lifecycle (unsaved-changes veto), context menus
    menu.js                 native menu: it only sends command ids to the renderer
    services/files.js       file system and folder watcher
    services/terminal.js    pseudo-terminals (node-pty)
    services/lsp.js         language server processes
    services/dap.js         debug adapters, process list, dotnet build
    services/tools.js       downloads debuggers and csharp-ls on first use
    services/git.js         git: status, staging, commits, branches, worktrees, diffs, a watcher
    services/search.js      the folder's files and text search, for ⌘K
    services/http.js        .http / .rest requests with httpyac
    services/db.js          databases: encrypted connections, docker-compose and SQLite detection,
                            PostgreSQL (pg), SQL Server (mssql), SQLite (node:sqlite)
    services/redis.js       Redis (ioredis): keys, values by type, edits, commands
    services/automation.js  the agent socket, relaying agents' requests to the window
    services/ide.js         Claude Code's IDE connection: a WebSocket MCP server and its lock file
    services/agent-setup.js Connect an Agent: the MCP command, Claude Desktop's settings
  preload/preload.js        the only API the window gets (window.longhand)
  renderer/                 the workbench, bundled with esbuild into out/renderer
    workbench.js            creates the parts, registers commands and keybindings, restores the session
    styles/                 the design tokens (tokens.css) and the workbench's styles
    platform/commands.js    command registry and keybinding service
    parts/                  layout, explorer, editor (tabs and one CodeMirror view), terminal,
                            problems, quick input
    editor/                 the theme, languages, diffs, word wrap
    search/                 the ⌘K palette and its commands
    git/                    source control: its state, the view, the gutter marks
    lsp/                    the language server client, .env checks
    debug/                  DAP client, debug sessions, breakpoints, Run and Debug, Debug Console
    http/                   .http highlighting, the request links, the response pane, the panel
    db/                     the Database view, query tabs and results, the grid, the magnifiers,
                            Edit Data, schemas, the connection form, Redis keys and console
    markdown/               the preview (markdown-it, DOMPurify, KaTeX), Mermaid (its own bundle,
                            loaded on first use) and its highlighting
    excalidraw/             the drawing editor: Excaliboard's editor and figures (its own bundle with
                            Excalidraw and React, loaded on first use), the drawing tabs
    agent/handlers.js       every agent tool, implemented with the same parts you use
    agent/setup.js          the Connect an Agent view
    annotations/            comments and highlights on lines
    run/config.js           longhand.json
design/                     the design: DESIGN.md (layout and values), tokens.css, the icon
```

Some principles:

- **Everything is a command.** Keybindings, menus, buttons, the palette and agents end up in the
  same functions.
- **Keybindings belong to the window**, dispatched before the editor and the terminal see the keys.
- **Processes are separate.** The window runs with `contextIsolation`, a sandbox and a strict
  Content Security Policy, without Node. Language servers, debug adapters, shells and database
  drivers live in the main process or their own processes.
- **One view, many states.** Each open file keeps its own CodeMirror `EditorState` (text, undo
  history, selection, breakpoints, marks), swapped into a single view when you switch tabs.

The editor is [CodeMirror 6](https://codemirror.net). The interface font is Inter and the code
font JetBrains Mono, both bundled. Icons are [Codicons](https://github.com/microsoft/vscode-codicons)
and the line icons of the design.

## Development

```sh
npm run watch   # rebuild the window's code on change (then View → Reload Window)
npm test        # end-to-end tests: they drive the real app with Playwright
node scripts/screenshots.mjs   # the screenshots of this README (after npm run build)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how changes are made.

`npm test` runs eleven suites, each against a copy of `test/fixtures/sample-project` or a fixture of
its own, with the real language servers, debuggers and databases:

- `smoke.mjs`: explorer, highlighting, completion, shortcuts, long lines and word wrap, terminal,
  running, reloading from disk, restoring the session, the empty window;
- `languages.mjs`: TypeScript, Python, YAML, Dockerfile, `.env`, C#, the Problems panel;
- `debug.mjs`: Python, Node.js/TypeScript and .NET, several sessions at once, attaching;
- `http.mjs`: `.http` files against a local server, environments, cancelling, the agent tools;
- `git.mjs`: the Source Control view, staging, discarding, committing, branches, worktrees, the
  gutter marks, changes made in the terminal;
- `search.mjs`: the palette (files, symbols, text, commands), the Outline and the breadcrumb;
- `markdown.mjs`: the preview and its modes, GitHub's Markdown, links and pictures, Mermaid (errors,
  the viewer), math, scrolling together, sanitizing;
- `drawings.mjs`: opening without writing, saving after an edit, `⌘S`, changes on disk, New
  Drawing, read-only files, the figures;
- `db.mjs`: SQLite, and PostgreSQL and SQL Server from `test/fixtures/db/docker-compose.yml`;
- `redis.mjs`: Redis from the same file: every data type, the console, the agent tools;
- `agents.mjs`: the MCP server and CLI, the tools, Claude Code's `/ide` protocol, and Connect an
  Agent (Claude Desktop's settings, the entry started as Claude Desktop starts it).

The databases run with Docker when it is available (`LONGHAND_TEST_DOCKER=0` skips them); the
fixture's passwords are test values for those throwaway containers. Steps that need a missing
runtime (`dotnet`, `python3`) are skipped and say so. The test windows open without taking the
keyboard, so you can keep working while they run. Screenshots of failures go to `test-results/`.

The app icon's source is `build/icon.svg` (from `design/icon/`); after changing it, export
`build/icon.png` at 1024×1024, and `npm run dist` makes the platform formats from it.

## Privacy and security

- **Local only.** No telemetry, no accounts. The network is used to download the debuggers and
  `csharp-ls` the first time they are needed (from their official releases), by your own tools
  (git, language servers, your programs), and for the requests and databases you ask for.
- **Agent connections are local**: a socket only your user can open, and a WebSocket on
  `127.0.0.1` that requires the token of the lock file Claude Code reads (removed when Longhand
  quits). **Agent → Allow Agent Connections** turns both off.
- **Database connections** are encrypted in Longhand's profile folder, with the key in the
  system's keychain, and never written to the project. Passwords are not shown to agents.
- Agents act through the same parts you use, on screen: edits are undoable, files go to the Trash,
  and changes Claude Code proposes wait for your Accept.
- **The Markdown preview runs nothing from a file**: its HTML is sanitized (no scripts, event
  handlers, styles, frames or forms), links to websites open in your browser, and only pictures
  from the folder or `https:` load.
- **The drawing editor never goes online**: its fonts are bundled, and the parts of Excalidraw that
  would fetch something (pictures by address, its library service, its AI tools) are closed.

To report a security problem, see [SECURITY.md](SECURITY.md).

## License

© 2026 Wilson Neto. Longhand is free to use, change and share for any **noncommercial** purpose:
personal projects, study, research, hobby and open-source work done without a commercial aim, and
use by charities, schools and public institutions. **Commercial use is not allowed.** The terms are
the [PolyForm Noncommercial License 1.0.0](LICENSE). Because it rules out commercial use, Longhand
is source-available rather than open source in the strict (OSI) sense.

Longhand bundles open-source components under their own licenses, including the Codicons icon font
(CC BY 4.0) and the Inter and JetBrains Mono fonts (SIL Open Font License); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
