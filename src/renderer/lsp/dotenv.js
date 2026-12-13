// .env files have no language server: Longhand checks them itself (the mistakes that
// break dotenv, Docker's --env-file and Compose) and completes variable names from sibling
// files such as .env.example, plus a few well-known variables.
import { autocompletion } from '@codemirror/autocomplete';
import { dirname } from '../platform/path.js';

const api = window.longhand;
const KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

const range = (line, from, to) => ({ start: { line, character: from }, end: { line, character: to } });
const problem = (line, from, to, severity, message) => ({ range: range(line, from, to), severity, message, source: 'dotenv' });

/** Problems in a .env file, as LSP diagnostics (severity 1 error, 2 warning). */
export function checkDotenv(text) {
  const lines = text.split(/\r\n?|\n/);
  const problems = [];
  const seen = new Map();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const match = /^(export\s+)?([^=]*?)(\s*)=(.*)$/.exec(raw.slice(indent));
    if (!match) {
      problems.push(problem(i, indent, raw.length, 1, 'Expected KEY=VALUE.'));
      continue;
    }
    const [, exportPrefix = '', key, space, value] = match;
    const keyStart = indent + exportPrefix.length;
    if (!key) problems.push(problem(i, indent, indent + 1, 1, 'Missing variable name before "=".'));
    else if (!KEY.test(key)) problems.push(problem(i, keyStart, keyStart + key.length, 1, `"${key}" is not a valid variable name: use letters, digits and _ (not starting with a digit).`));
    else {
      if (seen.has(key)) problems.push(problem(i, keyStart, keyStart + key.length, 2, `${key} is already defined on line ${seen.get(key) + 1}; this value wins.`));
      seen.set(key, i);
    }
    if (space) problems.push(problem(i, keyStart + key.length, keyStart + key.length + space.length, 2, 'Space before "=": Docker\'s --env-file and Compose keep it as part of the name.'));

    const valueStart = raw.length - value.length;
    const v = value.trimStart();
    const quote = v[0];
    if (quote !== '"' && quote !== "'" && quote !== '`') continue;
    const quoteAt = valueStart + (value.length - v.length);
    // Find the closing quote, possibly on a later line (double quotes allow multi-line values).
    let lineIndex = i;
    let rest = v.slice(1);
    let close = -1;
    for (;;) {
      for (let j = 0; j < rest.length; j++) {
        if (rest[j] === '\\' && quote === '"') j++;
        else if (rest[j] === quote) {
          close = j;
          break;
        }
      }
      if (close >= 0 || quote !== '"' || lineIndex + 1 >= lines.length) break;
      lineIndex++;
      rest = lines[lineIndex];
    }
    if (close < 0) {
      problems.push(problem(i, quoteAt, raw.length, 1, `Unterminated ${quote === '"' ? 'double' : 'single'}-quoted value.`));
      continue;
    }
    const after = rest.slice(close + 1);
    if (after.trim() && !/^\s+#/.test(after)) {
      const startCol = (lineIndex === i ? quoteAt + 1 : 0) + close + 1;
      problems.push(problem(lineIndex, startCol, startCol + after.length, 2, 'Unexpected text after the closing quote.'));
    }
    i = lineIndex;
  }
  return problems;
}

/** Keys defined in a .env text. */
function keysOf(text) {
  const keys = new Set();
  for (const line of text.split(/\r\n?|\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=/.exec(line);
    if (match) keys.add(match[1]);
  }
  return keys;
}

const WELL_KNOWN = {
  NODE_ENV: ['development', 'production', 'test'],
  PORT: null,
  HOST: null,
  DATABASE_URL: null,
  REDIS_URL: null,
  LOG_LEVEL: ['debug', 'info', 'warn', 'error'],
  DEBUG: null,
  TZ: null,
  ASPNETCORE_ENVIRONMENT: ['Development', 'Staging', 'Production'],
  ASPNETCORE_URLS: null,
  DOTNET_ENVIRONMENT: ['Development', 'Staging', 'Production'],
  PYTHONPATH: null,
  PYTHONUNBUFFERED: ['1'],
};

// Sibling .env files (".env.example" documents the keys a project expects).
const siblingCache = new Map(); // dir -> { time, keys: Map(key -> file) }
async function siblingKeys(path) {
  const dir = dirname(path);
  const cached = siblingCache.get(dir);
  if (cached && Date.now() - cached.time < 5000) return cached.keys;
  const keys = new Map();
  try {
    for (const entry of await api.fs.readDir(dir)) {
      if (entry.isDirectory || entry.path === path || !/^\.env($|\.)|\.env$/.test(entry.name)) continue;
      const result = await api.fs.readFile(entry.path);
      if (result.content !== undefined) for (const key of keysOf(result.content)) if (!keys.has(key)) keys.set(key, entry.name);
    }
  } catch {
    /* no siblings */
  }
  siblingCache.set(dir, { time: Date.now(), keys });
  return keys;
}

/** Completion for .env files: variable names, `${...}` references and known values. */
export function dotenvCompletion(path) {
  const source = async (context) => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const defined = keysOf(context.state.doc.toString());

    const reference = /\$\{([A-Za-z0-9_]*)$/.exec(before);
    if (reference) {
      const names = new Set([...defined, ...(await siblingKeys(path)).keys()]);
      return {
        from: context.pos - reference[1].length,
        options: [...names].map((name) => ({ label: name, type: 'variable', apply: `${name}}` })),
        validFor: /^[A-Za-z0-9_]*$/,
      };
    }

    const valueMatch = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)=(\w*)$/.exec(before);
    if (valueMatch) {
      const values = WELL_KNOWN[valueMatch[1]];
      if (!values) return null;
      return { from: context.pos - valueMatch[2].length, options: values.map((v) => ({ label: v, type: 'enum' })), validFor: /^\w*$/ };
    }

    const keyMatch = /^\s*(?:export\s+)?([A-Za-z0-9_.-]*)$/.exec(before);
    if (!keyMatch || (!keyMatch[1] && !context.explicit)) return null;
    const siblings = await siblingKeys(path);
    const options = [];
    for (const [key, file] of siblings) if (!defined.has(key)) options.push({ label: key, type: 'variable', detail: file, apply: `${key}=`, boost: 2 });
    for (const key of Object.keys(WELL_KNOWN)) if (!defined.has(key) && !siblings.has(key)) options.push({ label: key, type: 'constant', detail: 'common', apply: `${key}=` });
    return { from: context.pos - keyMatch[1].length, options, validFor: /^[A-Za-z0-9_.-]*$/ };
  };
  return autocompletion({ override: [source] });
}
