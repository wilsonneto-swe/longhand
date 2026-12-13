// The tools agents get: everything a person does in Longhand. Shared by the stdio MCP
// server (bin/longhand.mjs) and Claude Code's IDE connection (src/main/services/ide.js);
// the renderer implements each one in src/renderer/agent/handlers.js under the same name.
'use strict';

const PATH = { type: 'string', description: 'File path: absolute, or relative to the open folder (the stdio server resolves it against your working directory).' };
const KINDS = ['info', 'rationale', 'suggestion', 'warning', 'risk', 'question'];
const KIND = {
  type: 'string',
  enum: KINDS,
  description: 'info: what the code does · rationale: why it is this way · suggestion: an optional improvement · warning: worth double-checking · risk: may break something · question: needs the user’s decision. Default info.',
};
const TERMINAL = { type: 'string', description: 'Terminal name or number as listed by list_terminals (default: the active one).' };
const readOnly = { readOnlyHint: true, openWorldHint: false };
const CONNECTION = { type: 'string', description: 'Connection name or id, as listed by db_connections.' };
const DATABASE = { type: 'string', description: 'Database name (default: the connection\'s own, or its only one).' };
const TABLE = { type: 'string', description: 'Table name, optionally with its schema: "orders" or "public.orders".' };
const acts = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const TOOLS = [
  // --- workspace and editor ---------------------------------------------------------
  {
    name: 'get_state',
    title: 'What the user has open',
    description:
      'What the user has open in Longhand: the folder, the active file and its selection (lines and text), the visible lines, open tabs (with unsaved changes), terminals, the debug session, and the number of problems. Use it when the user says "this", "here" or "the selected code".',
    inputSchema: { type: 'object', properties: {} },
    annotations: readOnly,
  },
  {
    name: 'list_files',
    title: 'List the folder tree',
    description: 'List files and folders under a path (default: the open folder), as the Explorer shows them. Heavy folders (.git, node_modules, bin, obj, __pycache__, virtual environments) are listed but not expanded.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH, depth: { type: 'integer', minimum: 1, maximum: 6, description: 'How many levels to expand (default 2).' } },
    },
    annotations: readOnly,
  },
  {
    name: 'read_file',
    title: 'Read a file as the editor has it',
    description: 'Read a file with line numbers, including unsaved edits in its tab. Optionally only lines startLine..endLine.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH, startLine: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 } },
      required: ['path'],
    },
    annotations: readOnly,
  },
  {
    name: 'open_file',
    title: 'Open a file or folder',
    description: 'Open a file in a tab (optionally putting the cursor at line/column, or selecting lines line..endLine, and scrolling there), or open a folder in the Explorer.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        line: { type: 'integer', minimum: 1 },
        column: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
        focus: { type: 'boolean', description: 'Bring Longhand to the front (default true).' },
      },
      required: ['path'],
    },
    annotations: { ...acts, idempotentHint: true },
  },
  {
    name: 'edit_file',
    title: 'Edit a file in the editor',
    description:
      'Change a file through its editor tab, like typing: the change shows in Longhand and the user can undo it (Cmd+Z). Give edits (each old_text must match the current text exactly, once) or the whole new content. The file stays unsaved unless save is true.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        edits: {
          type: 'array',
          minItems: 1,
          items: { type: 'object', properties: { old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['old_text', 'new_text'] },
        },
        content: { type: 'string', description: 'The whole new content (instead of edits).' },
        save: { type: 'boolean', description: 'Save the file afterwards (default false).' },
      },
      required: ['path'],
    },
    annotations: acts,
  },
  {
    name: 'save_file',
    title: 'Save a file',
    description: 'Save an open file (default: the active tab), keeping its line endings and encoding.',
    inputSchema: { type: 'object', properties: { path: PATH } },
    annotations: acts,
  },
  {
    name: 'close_file',
    title: 'Close a tab',
    description: 'Close the tab of a file. Fails if it has unsaved changes, unless discard is true.',
    inputSchema: { type: 'object', properties: { path: PATH, discard: { type: 'boolean' } }, required: ['path'] },
    annotations: acts,
  },
  {
    name: 'create_path',
    title: 'Create a file or folder',
    description: 'Create a new file (optionally with content, then opened in a tab) or folder. Fails if it already exists.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH, folder: { type: 'boolean', description: 'Create a folder instead of a file.' }, content: { type: 'string' } },
      required: ['path'],
    },
    annotations: acts,
  },
  {
    name: 'rename_path',
    title: 'Rename or move a file or folder',
    description: 'Rename or move a file or folder; open tabs follow it.',
    inputSchema: { type: 'object', properties: { path: PATH, newPath: PATH }, required: ['path', 'newPath'] },
    annotations: acts,
  },
  {
    name: 'delete_path',
    title: 'Move a file or folder to the Trash',
    description: 'Move a file or folder to the Trash (it can be restored from there).',
    inputSchema: { type: 'object', properties: { path: PATH }, required: ['path'] },
    annotations: { ...acts, destructiveHint: true },
  },
  {
    name: 'reveal_in_explorer',
    title: 'Show a path in the Explorer',
    description: 'Expand the Explorer to a file or folder and select it.',
    inputSchema: { type: 'object', properties: { path: PATH }, required: ['path'] },
    annotations: { ...acts, idempotentHint: true },
  },

  // --- terminal -----------------------------------------------------------------------
  {
    name: 'list_terminals',
    title: 'List terminals',
    description: 'The terminals in the bottom panel: name, number, working folder, whether a program is running in it.',
    inputSchema: { type: 'object', properties: {} },
    annotations: readOnly,
  },
  {
    name: 'run_in_terminal',
    title: 'Run a command in a terminal',
    description:
      'Type a command into a terminal of the bottom panel (the user sees it run) and return its output. Waits until the command finishes or prints nothing for a while, at most wait_seconds; a program still running keeps running (read it later with read_terminal, stop it with send_to_terminal key "ctrl+c").',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        terminal: TERMINAL,
        newTerminal: { type: 'boolean', description: 'Run it in a new terminal.' },
        name: { type: 'string', description: 'Name of a new terminal.' },
        cwd: PATH,
        wait_seconds: { type: 'integer', minimum: 0, maximum: 600, description: 'Longest wait for the command to finish (default 30).' },
      },
      required: ['command'],
    },
    annotations: { ...acts, openWorldHint: true },
  },
  {
    name: 'read_terminal',
    title: 'Read a terminal',
    description: 'The last lines a terminal shows (its scrollback), as text.',
    inputSchema: { type: 'object', properties: { terminal: TERMINAL, lines: { type: 'integer', minimum: 1, maximum: 5000, description: 'How many lines (default 200).' } } },
    annotations: readOnly,
  },
  {
    name: 'send_to_terminal',
    title: 'Type into a terminal',
    description: 'Type text into a terminal (input for a running program) and/or press a key: enter, ctrl+c, ctrl+d, ctrl+z, up, down, tab, escape.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        key: { type: 'string', enum: ['enter', 'ctrl+c', 'ctrl+d', 'ctrl+z', 'ctrl+l', 'up', 'down', 'tab', 'escape'] },
        terminal: TERMINAL,
      },
    },
    annotations: acts,
  },
  {
    name: 'kill_terminal',
    title: 'Close a terminal',
    description: 'Close a terminal and stop what runs in it.',
    inputSchema: { type: 'object', properties: { terminal: TERMINAL }, required: ['terminal'] },
    annotations: { ...acts, destructiveHint: true },
  },

  // --- comments and highlights --------------------------------------------------------
  {
    name: 'annotate',
    title: 'Comment on lines',
    description: 'Attach comments to lines of files: a card under the lines, which are tinted by kind. The user can reply or resolve them (read that with get_comments).',
    inputSchema: {
      type: 'object',
      properties: {
        annotations: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              path: PATH,
              line: { type: 'integer', minimum: 1, description: 'First line (omit for a comment on the whole file).' },
              endLine: { type: 'integer', minimum: 1 },
              kind: KIND,
              title: { type: 'string', description: 'A few words, shown in bold.' },
              text: { type: 'string', description: 'Plain text; `code` and ```blocks``` are rendered.' },
            },
            required: ['path', 'text'],
          },
        },
      },
      required: ['annotations'],
    },
    annotations: acts,
  },
  {
    name: 'highlight',
    title: 'Highlight lines',
    description: 'Tint line ranges, optionally with a short label after the first line: to point at code without a comment.',
    inputSchema: {
      type: 'object',
      properties: {
        highlights: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: { path: PATH, line: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 }, kind: KIND, label: { type: 'string' } },
            required: ['path', 'line'],
          },
        },
      },
      required: ['highlights'],
    },
    annotations: acts,
  },
  {
    name: 'get_comments',
    title: 'Read comments and replies',
    description: 'All comments in Longhand: yours, the user’s own comments on lines (with the code), their replies, and which ones are resolved.',
    inputSchema: { type: 'object', properties: {} },
    annotations: readOnly,
  },
  {
    name: 'clear_annotations',
    title: 'Remove comments and highlights',
    description: 'Remove comments and highlights (all of them, or those of one file).',
    inputSchema: { type: 'object', properties: { path: PATH } },
    annotations: { ...acts, idempotentHint: true },
  },

  // --- diffs --------------------------------------------------------------------------
  {
    name: 'show_diff',
    title: 'Compare a file with a git version',
    description: 'Open a diff of a file (as the editor has it) against a git version: HEAD by default, or any branch, tag or commit.',
    inputSchema: { type: 'object', properties: { path: PATH, ref: { type: 'string', description: 'Branch, tag or commit (default HEAD).' } }, required: ['path'] },
    annotations: { ...acts, idempotentHint: true },
  },
  {
    name: 'show_changes',
    title: 'Show all changes',
    description: 'Open "what changed" as git diff shows it: every changed file of the repository (untracked files included) against HEAD, or against base. Returns the diff text too.',
    inputSchema: { type: 'object', properties: { repo: PATH, base: { type: 'string', description: 'Branch, tag or commit (default HEAD).' } } },
    annotations: { ...acts, idempotentHint: true },
  },

  // --- code intelligence ----------------------------------------------------------------
  {
    name: 'get_diagnostics',
    title: 'Problems',
    description: 'Errors and warnings from the language servers (C#, TypeScript/JavaScript, Python, YAML, Dockerfile, .env) for open files, or for one file.',
    inputSchema: { type: 'object', properties: { path: PATH } },
    annotations: readOnly,
  },
  {
    name: 'code_navigation',
    title: 'Go to definition, references, hover',
    description: 'Ask the language server about the symbol at a position: its definition, its references, or its hover documentation and type.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['definition', 'references', 'hover'] },
        path: PATH,
        line: { type: 'integer', minimum: 1 },
        column: { type: 'integer', minimum: 1, description: 'Column of the symbol (1-based).' },
      },
      required: ['action', 'path', 'line', 'column'],
    },
    annotations: readOnly,
  },

  // --- HTTP requests (.http / .rest files, sent with httpyac) ----------------------------------
  {
    name: 'http_requests',
    title: 'List the requests of a .http file',
    description:
      'The requests of a .http or .rest file (httpyac format): index, name (# @name), title (the ### line), method, URL as written, and line; plus the environments the file can use (.env files, http-client.env.json, httpyac config).',
    inputSchema: { type: 'object', properties: { path: PATH }, required: ['path'] },
    annotations: readOnly,
  },
  {
    name: 'http_send',
    title: 'Send HTTP requests',
    description:
      'Send one request of a .http/.rest file (by line, index or name) or all of them in order (all: true), with httpyac, as the user does with "Send Request". With show (default true) it happens on screen: the file opens at the request and the HTTP panel shows the responses. Returns each request as sent (variables replaced) and its response: status, headers, body (cut at 20000 characters), timings, test results of ?? assertions, and the cURL command. Responses of named requests feed later ones ({{login.token}}), in the same session as the user.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        line: { type: 'integer', minimum: 1, description: 'A line of the request (as listed by http_requests).' },
        index: { type: 'integer', minimum: 0, description: 'The request\'s index in the file (0 = first).' },
        name: { type: 'string', description: 'The request\'s # @name (or its ### title).' },
        all: { type: 'boolean', description: 'Send every request of the file, in order (default false).' },
        environment: { type: 'string', description: 'Environment to use (default: the one the user selected).' },
        show: { type: 'boolean', description: 'Show it to the user: open the file and the HTTP panel (default true).' },
        wait_seconds: { type: 'integer', minimum: 1, maximum: 300, description: 'Longest wait for the responses (default 60); a slower run goes on, and http_responses shows it when done.' },
      },
      required: ['path'],
    },
    annotations: { ...acts, openWorldHint: true },
  },
  {
    name: 'http_cancel',
    title: 'Cancel running HTTP requests',
    description: 'Cancel the HTTP requests that are running (a slow or hanging server).',
    inputSchema: { type: 'object', properties: {} },
    annotations: acts,
  },
  {
    name: 'http_responses',
    title: 'What the HTTP panel shows',
    description: 'The requests and responses in the HTTP panel now (the user\'s last run, or yours): the file, the environment, each result (status, headers, body, tests, cURL) and which one is selected.',
    inputSchema: { type: 'object', properties: { body_limit: { type: 'integer', minimum: 0, maximum: 200000, description: 'Cut bodies at this many characters (default 20000).' } } },
    annotations: readOnly,
  },
  {
    name: 'http_curl',
    title: 'A request as cURL',
    description: 'One request of a .http/.rest file as a cURL command, with its variables replaced, without sending it. copy: true also puts it in the user\'s clipboard.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        line: { type: 'integer', minimum: 1 },
        index: { type: 'integer', minimum: 0 },
        name: { type: 'string' },
        environment: { type: 'string' },
        copy: { type: 'boolean', description: 'Also copy it to the clipboard (default false).' },
      },
      required: ['path'],
    },
    annotations: acts,
  },

  // --- databases (PostgreSQL, SQL Server, SQLite) -----------------------------------------------
  {
    name: 'db_connections',
    title: 'Database connections',
    description:
      'The database connections Longhand knows: those the user saved (kept encrypted) and those detected in the open folder (the PostgreSQL, SQL Server and Redis services of its docker-compose file, its SQLite files). Passwords are never returned.',
    inputSchema: { type: 'object', properties: {} },
    annotations: readOnly,
  },
  {
    name: 'db_databases',
    title: 'Databases of a connection',
    description: 'The databases (catalogs) on a connection; for Redis, db0..dbN with their key counts.',
    inputSchema: { type: 'object', properties: { connection: CONNECTION }, required: ['connection'] },
    annotations: readOnly,
  },
  {
    name: 'db_tables',
    title: 'Tables of a database',
    description: 'The tables and views of a database (with their schema).',
    inputSchema: { type: 'object', properties: { connection: CONNECTION, database: DATABASE }, required: ['connection'] },
    annotations: readOnly,
  },
  {
    name: 'db_describe',
    title: 'Schema of a table',
    description: 'The columns of a table (type, nullable, default, identity), its primary key, foreign keys and indexes.',
    inputSchema: { type: 'object', properties: { connection: CONNECTION, database: DATABASE, table: TABLE }, required: ['connection', 'table'] },
    annotations: readOnly,
  },
  {
    name: 'db_query',
    title: 'Run SQL',
    description:
      'Run SQL on a connection (PostgreSQL, SQL Server, SQLite; for Redis use redis_command), in the engine\'s own dialect (SQL Server batches can be split with GO). Returns each result set (columns, rows as objects, at most max_rows) and the rows other statements affected. Statements run as given: INSERT, UPDATE, DELETE and DDL change the database. show: true runs it on screen, in a query tab whose results the user sees.',
    inputSchema: {
      type: 'object',
      properties: {
        connection: CONNECTION,
        database: DATABASE,
        sql: { type: 'string' },
        max_rows: { type: 'integer', minimum: 1, maximum: 5000, description: 'Rows returned per result set (default 200).' },
        show: { type: 'boolean', description: 'Run it in a query tab on screen (default false).' },
      },
      required: ['connection', 'sql'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'db_results',
    title: 'Query results on screen',
    description:
      'What a query tab shows the user: its text, connection and database, and the results of its last run (rows as objects, at most max_rows) or its error. Without tab: the query tab in front, else the last one run.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: 'The query tab, by name ("SQLQuery1.sql").' },
        max_rows: { type: 'integer', minimum: 1, maximum: 5000, description: 'Rows returned per result set (default 200).' },
      },
    },
    annotations: readOnly,
  },
  {
    name: 'db_show',
    title: 'Show data to the user',
    description:
      'Show the user something in the database UI: a table\'s rows (view "data": a "Select Top 1000" query tab with the rows below), its schema ("schema"), or its rows in the editable grid ("edit"); or put your query on screen (sql), run or not. With row (0-based, in the results shown) it opens that row\'s details, and with column that value (a foldable tree when it holds JSON). For Redis: key opens that key (row, or field / member, opens one of its entries), and sql puts Redis commands in a console tab.',
    inputSchema: {
      type: 'object',
      properties: {
        connection: CONNECTION,
        database: DATABASE,
        table: TABLE,
        view: { type: 'string', enum: ['data', 'schema', 'edit'], description: 'For a table (default data).' },
        sql: { type: 'string', description: 'A query to put in a new query tab.' },
        run: { type: 'boolean', description: 'Run the query too (default true for a table, false for sql).' },
        row: { type: 'integer', minimum: 0, description: 'Open this row of the results (0-based).' },
        column: { type: 'string', description: 'With row: open this column\'s value.' },
        key: { type: 'string', description: 'Redis: the key to show.' },
        field: { type: 'string', description: 'Redis, with key: the hash field to open.' },
        member: { type: 'string', description: 'Redis, with key: the set or sorted set member to open.' },
      },
      required: ['connection'],
    },
    annotations: acts,
  },
  {
    name: 'redis_keys',
    title: 'Redis keys',
    description: 'Keys of a Redis database matching a pattern (glob: user:*, *session*), with their type and TTL (seconds, or null for none). Uses SCAN, never KEYS.',
    inputSchema: {
      type: 'object',
      properties: {
        connection: CONNECTION,
        database: { type: 'string', description: 'db0..dbN (default: the connection\'s).' },
        pattern: { type: 'string', description: 'Glob pattern (default *).' },
        type: { type: 'string', enum: ['string', 'hash', 'list', 'set', 'zset', 'stream', 'json'], description: 'Only keys of this type.' },
        limit: { type: 'integer', minimum: 1, maximum: 5000, description: 'At most this many keys (default 200).' },
      },
      required: ['connection'],
    },
    annotations: readOnly,
  },
  {
    name: 'redis_read',
    title: 'Read a Redis key',
    description: 'A Redis key\'s value by its type: string (JSON stays text), JSON document, hash fields, list items, set members, sorted set members with scores, stream entries; with its TTL and size. Long collections come in pages (offset, limit).',
    inputSchema: {
      type: 'object',
      properties: {
        connection: CONNECTION,
        database: { type: 'string', description: 'db0..dbN (default: the connection\'s).' },
        key: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 5000, description: 'Entries of a collection (default 200).' },
      },
      required: ['connection', 'key'],
    },
    annotations: readOnly,
  },
  {
    name: 'redis_command',
    title: 'Run Redis commands',
    description:
      'Run Redis commands, one per line, as in redis-cli (quotes for spaces: SET greeting "hello world"); SELECT n switches the database for the lines after it. Returns each reply. Commands run as given: SET, DEL, FLUSHDB... change the database. show: true runs them in a console tab the user sees.',
    inputSchema: {
      type: 'object',
      properties: {
        connection: CONNECTION,
        database: { type: 'string', description: 'db0..dbN (default: the connection\'s).' },
        commands: { type: 'string', description: 'One command per line.' },
        show: { type: 'boolean', description: 'Run them in a console tab on screen (default false).' },
      },
      required: ['connection', 'commands'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },

  // --- run and debug --------------------------------------------------------------------
  {
    name: 'run',
    title: 'Run or debug',
    description:
      'Run the active file (or a configuration from longhand.json) the way the user would: debug=false runs it in the Run terminal (Ctrl+F5); debug=true starts the debugger (F5). Debugging: .NET with netcoredbg, Python with debugpy, JavaScript/TypeScript with js-debug. Debug sessions run side by side: debugging a client and then the API it calls (or a compound from longhand.json that starts both) gives two sessions you can follow end to end.',
    inputSchema: {
      type: 'object',
      properties: {
        debug: { type: 'boolean', description: 'Start the debugger (default false).' },
        configuration: { type: 'string', description: 'Name of a configuration (or compound) in longhand.json.' },
        path: PATH,
      },
    },
    annotations: { ...acts, openWorldHint: true },
  },
  {
    name: 'debug_attach',
    title: 'Attach the debugger to a running process',
    description:
      'Attach the debugger to a program already running (often started from the terminal). .NET: give processId. Node: processId (its inspector is turned on) or port (node --inspect, 9229). Python: port of `python -m debugpy --listen <port>`, or processId. Find processes with list_processes.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['dotnet', 'node', 'python'] },
        processId: { type: 'integer' },
        port: { type: 'integer' },
        host: { type: 'string' },
      },
      required: ['type'],
    },
    annotations: acts,
  },
  {
    name: 'list_processes',
    title: 'List processes to attach to',
    description: 'Running processes (pid, name, command line), optionally filtered: "dotnet", "node", "python" or any text.',
    inputSchema: { type: 'object', properties: { filter: { type: 'string' } } },
    annotations: readOnly,
  },
  {
    name: 'debug_breakpoints',
    title: 'Breakpoints',
    description: 'List, add, remove or clear breakpoints (red dots in the gutter). A breakpoint can have a condition.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove', 'clear'] },
        path: PATH,
        line: { type: 'integer', minimum: 1 },
        condition: { type: 'string', description: 'Stop only when this expression is true.' },
      },
      required: ['action'],
    },
    annotations: acts,
  },
  {
    name: 'debug_control',
    title: 'Continue, step, pause, stop',
    description: 'Control a debug session: continue, pause, step_over, step_into, step_out, restart, stop. Stepping waits until the program stops again (at most a few seconds) and returns where.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['continue', 'pause', 'step_over', 'step_into', 'step_out', 'restart', 'stop'] },
        session: { type: 'string', description: 'Which debug session, by name, when several run at once (default: the focused one, which is the last to stop).' },
      },
      required: ['action'],
    },
    annotations: acts,
  },
  {
    name: 'debug_state',
    title: 'Where the program is stopped',
    description: 'The debug session: running or stopped (and why), the call stack of the stopped thread with file and line, the local variables of a frame, and the last program output. With several sessions, also lists them all (which is focused, where each is stopped).',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer', minimum: 0, description: 'Stack frame index whose variables to show (default: the selected one, usually the top).' },
        wait_seconds: { type: 'integer', minimum: 0, maximum: 300, description: 'If no session is stopped, wait up to this long for one to stop (e.g. at a breakpoint).' },
        session: { type: 'string', description: 'Which debug session, by name, when several run at once (default: the focused one, which is the last to stop).' },
      },
    },
    annotations: readOnly,
  },
  {
    name: 'debug_evaluate',
    title: 'Evaluate an expression',
    description: 'Evaluate an expression in the stopped program (in the selected stack frame), as in the Debug Console.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string' },
        frame: { type: 'integer', minimum: 0 },
        session: { type: 'string', description: 'Which debug session, by name, when several run at once (default: the focused one, which is the last to stop).' },
      },
      required: ['expression'],
    },
    annotations: acts,
  },
];

// Path-valued arguments, resolved against the caller's working directory by the stdio server.
const PATH_KEYS = ['path', 'newPath', 'cwd', 'repo'];

module.exports = { TOOLS, PATH_KEYS, KINDS };
