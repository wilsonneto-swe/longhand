// Run and debug configuration, from `longhand.json` at the ROOT of the opened folder
// (copies in subfolders are ignored).
//
// Ctrl+F5 (Run Without Debugging) runs the active file with a default command for its
// language, in the Run terminal; "run" replaces that command:
//
//   "run": {
//     "command": "dotnet run --project App/App.csproj",  // for every file
//     "cwd": "${workspaceFolder}",                        // optional
//     "languages": { "python": "python3 -m app" }         // optional, wins over "command"
//   }
//
// `"run": "some command"` is accepted as a shorthand for `{ "command": ... }`.
//
// F5 (Start Debugging) debugs the current file, or one of the "configurations" (like VS
// Code's launch.json), which Ctrl+F5 runs without the debugger:
//
//   "configurations": [
//     { "name": "API", "type": "dotnet", "request": "launch", "project": "src/Api/Api.csproj" },
//     { "name": "Script", "type": "python", "request": "launch", "program": "${file}", "args": ["--fast"] },
//     { "name": "Server", "type": "node", "request": "launch", "program": "server.ts", "env": { "PORT": "3000" } },
//     { "name": "Tool (no debugger)", "type": "python", "request": "launch", "program": "tool.py", "noDebug": true },
//     { "name": "Attach to .NET", "type": "dotnet", "request": "attach", "processId": "${command:pickProcess}" },
//     { "name": "Attach to Python", "type": "python", "request": "attach", "port": 5678 },
//     { "name": "Attach to Node", "type": "node", "request": "attach", "port": 9229 }
//   ],
//   // Debug several programs at once, e.g. a client and the API it calls:
//   "compounds": [{ "name": "API + Client", "configurations": ["API", "Script"], "stopAll": true }]
import { basename, dirname, join, relative } from '../platform/path.js';

export const CONFIG_FILE = 'longhand.json';

const api = window.longhand;

export function defaultCommands(platform) {
  return {
    python: platform === 'win32' ? 'python "${file}"' : 'python3 "${file}"',
    javascript: 'node "${file}"',
    typescript: 'node "${file}"', // Node 23.6+ runs TypeScript directly
    csharp: 'dotnet run "${file}"', // .NET 10+ runs single .cs files
  };
}

/** Parse JSON that may contain comments and trailing commas (JSONC). */
export function parseJsonc(text) {
  let out = '';
  let i = 0;
  const n = text.length;

  // Index of the next significant character after `from`, skipping whitespace and comments.
  const nextSignificant = (from) => {
    let j = from;
    while (j < n) {
      if (/\s/.test(text[j])) j++;
      else if (text.startsWith('//', j)) while (j < n && text[j] !== '\n') j++;
      else if (text.startsWith('/*', j)) {
        const end = text.indexOf('*/', j + 2);
        j = end < 0 ? n : end + 2;
      } else break;
    }
    return j;
  };

  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (text.startsWith('//', i) || text.startsWith('/*', i)) {
      const j = nextSignificant(i);
      out += ' ';
      i = j;
    } else if (ch === ',' && (text[nextSignificant(i + 1)] === '}' || text[nextSignificant(i + 1)] === ']')) {
      i++; // trailing comma
    } else {
      out += ch;
      i++;
    }
  }
  return JSON.parse(out);
}

/** Read `longhand.json` from the folder root. Returns null when there is none. */
export async function readRunConfig(root) {
  if (!root) return null;
  const path = join(root, CONFIG_FILE);
  const result = await api.fs.readFile(path);
  if (result.missing) return null;
  if (result.content === undefined) throw new Error(`${CONFIG_FILE} is not a text file.`);
  let config;
  try {
    config = parseJsonc(result.content.replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${err.message}`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${CONFIG_FILE} must contain a JSON object.`);
  return { path, config };
}

function normalizeRunSection(config) {
  const run = config?.run;
  if (run === undefined) return {};
  if (typeof run === 'string') return { command: run };
  if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error(`"run" in ${CONFIG_FILE} must be a string or an object.`);
  for (const key of ['command', 'cwd']) {
    if (run[key] !== undefined && typeof run[key] !== 'string') throw new Error(`"run.${key}" in ${CONFIG_FILE} must be a string.`);
  }
  if (run.languages !== undefined) {
    if (!run.languages || typeof run.languages !== 'object' || Array.isArray(run.languages)) {
      throw new Error(`"run.languages" in ${CONFIG_FILE} must be an object, e.g. { "python": "python3 main.py" }.`);
    }
    for (const [lang, cmd] of Object.entries(run.languages)) {
      if (typeof cmd !== 'string') throw new Error(`"run.languages.${lang}" in ${CONFIG_FILE} must be a string.`);
    }
  }
  return run;
}

const FILE_VARIABLES = /\$\{(file|fileBasename|fileBasenameNoExtension|fileDirname|fileExtname|relativeFile)\}/;
const isAbsolute = (p) => p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p);

/** The ${...} variables of a command or configuration (the usual names). */
export function variablesFor({ file, root, homedir }) {
  const workspaceFolder = root || (file ? dirname(file) : homedir);
  const name = file ? basename(file) : '';
  const dot = name.lastIndexOf('.');
  return {
    workspaceFolder,
    workspaceFolderBasename: basename(workspaceFolder),
    file: file || '',
    fileBasename: name,
    fileBasenameNoExtension: dot > 0 ? name.slice(0, dot) : name,
    fileExtname: dot > 0 ? name.slice(dot) : '',
    fileDirname: file ? dirname(file) : '',
    relativeFile: file ? relative(workspaceFolder, file) : '',
  };
}

/**
 * Decide what to run. Returns { command, cwd, source } or null when there is
 * nothing to run for this language. Throws with a readable message on bad config.
 */
export function resolveRunCommand({ config, language, file, root, homedir, platform }) {
  const run = normalizeRunSection(config);
  const fromConfig = (language && run.languages?.[language.id]) ?? run.command;
  const template = fromConfig ?? (language ? defaultCommands(platform)[language.id] : undefined);
  if (!template) return null;
  if (FILE_VARIABLES.test(template + (run.cwd || '')) && !file) {
    throw new Error('Open a file to run: this command uses ${file}.');
  }

  const variables = variablesFor({ file, root, homedir });
  const { workspaceFolder } = variables;
  const substitute = (s) => s.replace(/\$\{(\w+)\}/g, (match, key) => (key in variables ? variables[key] : match));

  let cwd = substitute(run.cwd || '${workspaceFolder}');
  if (!isAbsolute(cwd)) cwd = join(workspaceFolder, cwd);
  return { command: substitute(template), cwd, source: fromConfig ? 'config' : 'default' };
}

// --- debug configurations ------------------------------------------------------------

const TYPE_ALIASES = { python: 'python', debugpy: 'python', node: 'node', 'pwa-node': 'node', dotnet: 'dotnet', coreclr: 'dotnet' };
export const DEBUG_TYPES = { python: 'Python (debugpy)', node: 'Node.js (js-debug)', dotnet: '.NET (netcoredbg)' };

/** The debug type for a language, or null. */
export function debugTypeFor(language) {
  if (!language) return null;
  if (language.id === 'python') return 'python';
  if (['javascript', 'javascriptreact', 'typescript', 'typescriptreact'].includes(language.id)) return 'node';
  if (language.id === 'csharp') return 'dotnet';
  return null;
}

/** "configurations" from longhand.json, checked. Throws with a readable message. */
export function configurationsOf(config) {
  const list = config?.configurations;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`"configurations" in ${CONFIG_FILE} must be an array.`);
  return list.map((c, i) => {
    const where = `configurations[${i}]`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`${where} in ${CONFIG_FILE} must be an object.`);
    const type = TYPE_ALIASES[c.type];
    if (!type) throw new Error(`${where}.type in ${CONFIG_FILE} must be "dotnet", "python" or "node".`);
    const request = c.request || 'launch';
    if (request !== 'launch' && request !== 'attach') throw new Error(`${where}.request in ${CONFIG_FILE} must be "launch" or "attach".`);
    if (c.args !== undefined && (!Array.isArray(c.args) || c.args.some((a) => typeof a !== 'string'))) throw new Error(`${where}.args in ${CONFIG_FILE} must be an array of strings.`);
    if (c.env !== undefined && (!c.env || typeof c.env !== 'object' || Array.isArray(c.env))) throw new Error(`${where}.env in ${CONFIG_FILE} must be an object.`);
    return { ...c, name: typeof c.name === 'string' && c.name ? c.name : `${DEBUG_TYPES[type]} ${request}`, type, request };
  });
}

/**
 * "compounds" from longhand.json: several configurations started together.
 * Throws with a readable message.
 */
export function compoundsOf(config, configurations) {
  const list = config?.compounds;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`"compounds" in ${CONFIG_FILE} must be an array.`);
  const names = new Set(configurations.map((c) => c.name));
  return list.map((c, i) => {
    const where = `compounds[${i}]`;
    if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !c.name) throw new Error(`${where} in ${CONFIG_FILE} needs a "name".`);
    if (!Array.isArray(c.configurations) || !c.configurations.length) throw new Error(`${where}.configurations in ${CONFIG_FILE} must list configuration names.`);
    for (const name of c.configurations) if (!names.has(name)) throw new Error(`${where} in ${CONFIG_FILE} names "${name}", which is not in "configurations".`);
    return { name: c.name, compound: true, configurations: c.configurations, stopAll: !!c.stopAll };
  });
}

/** Debug the current file (or, for C#, its project). */
export function currentFileConfiguration(language) {
  const type = debugTypeFor(language);
  if (type === 'python') return { name: 'Python: Current File', type, request: 'launch', program: '${file}', cwd: '${workspaceFolder}', automatic: true };
  if (type === 'node') return { name: 'Node.js: Current File', type, request: 'launch', program: '${file}', cwd: '${workspaceFolder}', automatic: true };
  if (type === 'dotnet') return { name: '.NET: Current Project', type, request: 'launch', program: '${file}', cwd: '${workspaceFolder}', automatic: true };
  return null;
}

/** Replace ${...} variables in every string of a configuration (${command:...} is left alone). */
export function substituteConfiguration(config, variables) {
  const substitute = (value) => {
    if (typeof value === 'string') return value.replace(/\$\{(\w+)\}/g, (match, key) => (key in variables ? variables[key] : match));
    if (Array.isArray(value)) return value.map(substitute);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v)]));
    return value;
  };
  const result = substitute(config);
  for (const key of ['program', 'cwd', 'project']) {
    if (typeof result[key] === 'string' && result[key] && !isAbsolute(result[key]) && !result[key].startsWith('${')) result[key] = join(variables.workspaceFolder, result[key]);
  }
  result.cwd ||= variables.workspaceFolder;
  return result;
}

const shellQuote = (s, platform) =>
  platform === 'win32' ? `'${String(s).replace(/'/g, "''")}'` : /^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`;

/**
 * The command line that runs a launch configuration without the debugger (Ctrl+F5).
 * `python`: the interpreter to use for Python.
 */
export function commandForConfiguration(config, { platform, python = platform === 'win32' ? 'python' : 'python3' }) {
  const q = (s) => shellQuote(s, platform);
  const args = (config.args || []).map(q);
  let command;
  if (typeof config.command === 'string' && config.command) command = config.command;
  else if (config.type === 'python') {
    const target = config.module ? ['-m', q(config.module)] : [q(config.program)];
    command = [q(config.python || python), ...target, ...args].join(' ');
  } else if (config.type === 'node') {
    command = [q(config.runtimeExecutable || 'node'), ...(config.runtimeArgs || []).map(q), q(config.program), ...args].join(' ');
  } else if (config.type === 'dotnet') {
    if (config.project) command = ['dotnet', 'run', '--project', q(config.project), ...(args.length ? ['--', ...args] : [])].join(' ');
    else if (/\.dll$/i.test(config.program || '')) command = ['dotnet', q(config.program), ...args].join(' ');
    else command = ['dotnet', 'run', q(config.program), ...(args.length ? ['--', ...args] : [])].join(' ');
  }
  const env = Object.entries(config.env || {});
  if (env.length) {
    command = platform === 'win32' ? `${env.map(([k, v]) => `$env:${k}=${q(v)};`).join(' ')} ${command}` : `${env.map(([k, v]) => `${k}=${q(v)}`).join(' ')} ${command}`;
  }
  return command;
}

/** Starting content for a new longhand.json, guessing a sensible command. */
export async function configTemplate({ root, language, platform }) {
  let command = null;
  try {
    const entries = await api.fs.readDir(root);
    const project = entries.find((e) => !e.isDirectory && /\.(cs|fs)proj$/.test(e.name));
    const pkg = entries.find((e) => e.name === 'package.json');
    if (project) command = `dotnet run --project "${project.name}"`;
    else if (pkg) {
      const scripts = parseJsonc((await api.fs.readFile(pkg.path)).content || '{}').scripts || {};
      if (scripts.start) command = 'npm start';
    }
  } catch {
    /* fall back to the language default */
  }
  command ||= (language && defaultCommands(platform)[language.id]) || 'echo "Set run.command in longhand.json"';
  const debugConfig = currentFileConfiguration(language);
  const configurations = debugConfig ? [{ name: debugConfig.name, type: debugConfig.type, request: 'launch', program: '${file}', cwd: '${workspaceFolder}' }] : [];
  return `${JSON.stringify({ run: { command, cwd: '${workspaceFolder}' }, configurations }, null, 2)}\n`;
}
