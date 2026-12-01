// Run configuration. F5 runs the active file with a default command for its
// language. A `longhand.json` at the ROOT of the opened folder can replace
// that (e.g. run the project instead of the file); copies of the file in
// subfolders are ignored.
//
//   {
//     "run": {
//       "command": "dotnet run --project App/App.csproj",  // for every file
//       "cwd": "${workspaceFolder}",                        // optional
//       "languages": { "python": "python3 -m app" }         // optional, wins over "command"
//     }
//   }
//
// `"run": "some command"` is accepted as a shorthand for `{ "command": ... }`.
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

/** Parse JSON that may contain comments and trailing commas (like VS Code's config files). */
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

  const workspaceFolder = root || (file ? dirname(file) : homedir);
  const name = file ? basename(file) : '';
  const dot = name.lastIndexOf('.');
  const variables = {
    workspaceFolder,
    workspaceFolderBasename: basename(workspaceFolder),
    file: file || '',
    fileBasename: name,
    fileBasenameNoExtension: dot > 0 ? name.slice(0, dot) : name,
    fileExtname: dot > 0 ? name.slice(dot) : '',
    fileDirname: file ? dirname(file) : '',
    relativeFile: file ? relative(workspaceFolder, file) : '',
  };
  const substitute = (s) => s.replace(/\$\{(\w+)\}/g, (match, key) => (key in variables ? variables[key] : match));

  let cwd = substitute(run.cwd || '${workspaceFolder}');
  if (!isAbsolute(cwd)) cwd = join(workspaceFolder, cwd);
  return { command: substitute(template), cwd, source: fromConfig ? 'config' : 'default' };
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
  return `${JSON.stringify({ run: { command, cwd: '${workspaceFolder}' } }, null, 2)}\n`;
}
