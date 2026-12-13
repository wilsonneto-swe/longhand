// Language registry: maps file names to a display name, a CodeMirror language (syntax
// highlighting), the language server that gives completion and diagnostics (`lsp`), and
// an explorer icon. The mode always follows the file name. Adding a language = adding an
// entry here (and, for a server, one in src/main/services/lsp.js).
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { yaml, yamlFrontmatter } from '@codemirror/lang-yaml';
import { sql, StandardSQL } from '@codemirror/lang-sql';
import { redisSupport } from '../db/redis-language.js';
import { autocompletion } from '@codemirror/autocomplete';
import { StreamLanguage } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { httpLanguage } from '../http/language.js';
import { httpEditorExtensions } from '../http/editor.js';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { mermaidLanguage } from '../markdown/mermaid-language.js';

// The C# grammar is CodeMirror's legacy (stream) tokenizer. It does not tell
// method calls or types apart from other identifiers, so add a few cheap
// heuristics to colour them.
const csharpEnhanced = {
  ...csharp,
  token(stream, state) {
    const style = csharp.token(stream, state);
    if (style !== 'variable' && style !== 'def') return style;

    const word = stream.current();
    const before = stream.string.slice(0, stream.start);
    const after = stream.string.slice(stream.pos);
    const isPascal = /^[A-Z]/.test(word);
    const memberAccess = /\.\s*$/.test(before);

    if (/^\s*(using|namespace)\s+[\w.]+\s*[;{]?\s*$/.test(stream.string)) return 'namespace';
    if (/\b(class|interface|struct|record|enum|new)\s+$/.test(before)) return 'typeName';
    if (/^\s*(<[\w\s,.<>?[\]]*>)?\s*\(/.test(after)) return 'variableName.function';
    if (style === 'variable' && isPascal && !memberAccess && /^(\??\s*[<[]|\.|\??\s+@?[A-Za-z_])/.test(after)) return 'typeName';
    if (style === 'variable' && memberAccess) return 'propertyName';
    return style;
  },
};
const csharpLanguage = StreamLanguage.define(csharpEnhanced);
const dockerfileLanguage = StreamLanguage.define(dockerFile);
const dotenvLanguage = StreamLanguage.define(properties);
const shellLanguage = StreamLanguage.define(shell);
const diffLanguage = StreamLanguage.define(diff);

const icon = (text, color) => ({ text, color });

// `lsp`: which language server (src/main/services/lsp.js) and LSP language id; `dotenv`
// has no server: Longhand checks and completes it itself (src/renderer/lsp/dotenv.js).
const ts = (languageId) => ({ server: 'typescript', languageId });

export const LANGUAGES = [
  { id: 'python', name: 'Python', extensions: ['py', 'pyw', 'pyi'], support: () => python(), lsp: { server: 'python', languageId: 'python' }, icon: icon('py', '#6FD6C2') },
  { id: 'javascript', name: 'JavaScript', extensions: ['js', 'mjs', 'cjs'], support: () => javascript({ jsx: true }), lsp: ts('javascript'), icon: icon('js', '#F2B77E') },
  { id: 'javascriptreact', name: 'JavaScript JSX', extensions: ['jsx'], support: () => javascript({ jsx: true }), lsp: ts('javascriptreact'), icon: icon('jsx', '#7DA6FF') },
  { id: 'typescript', name: 'TypeScript', extensions: ['ts', 'mts', 'cts'], support: () => javascript({ typescript: true }), lsp: ts('typescript'), icon: icon('ts', '#7DA6FF') },
  { id: 'typescriptreact', name: 'TypeScript JSX', extensions: ['tsx'], support: () => javascript({ typescript: true, jsx: true }), lsp: ts('typescriptreact'), icon: icon('tsx', '#7DA6FF') },
  { id: 'csharp', name: 'C#', extensions: ['cs', 'csx'], support: () => csharpLanguage, lsp: { server: 'csharp', languageId: 'csharp' }, icon: icon('c#', '#C3A6FF') },
  { id: 'json', name: 'JSON', extensions: ['json', 'jsonc', 'code-workspace'], filenames: ['.prettierrc', '.babelrc', '.eslintrc'], support: () => json(), icon: icon('{}', '#C3A6FF') },
  { id: 'yaml', name: 'YAML', extensions: ['yml', 'yaml'], support: () => yaml(), lsp: { server: 'yaml', languageId: 'yaml' }, icon: icon('yml', '#FF8A75') },
  {
    id: 'dockerfile',
    name: 'Dockerfile',
    extensions: ['dockerfile', 'containerfile'],
    filenames: ['Dockerfile', 'Containerfile'],
    match: (base) => /^(Docker|Container)file[.-]/i.test(base),
    support: () => dockerfileLanguage,
    lsp: { server: 'dockerfile', languageId: 'dockerfile' },
    icon: icon('dk', '#7DA6FF'),
  },
  {
    id: 'dotenv',
    name: 'Environment Variables',
    extensions: ['env'],
    filenames: ['.env'],
    match: (base) => /^\.env\./.test(base),
    support: () => dotenvLanguage,
    icon: icon('env', '#F2B77E'),
  },
  // Queries: a query tab bound to a connection switches to its dialect (src/renderer/db/query.js).
  { id: 'sql', name: 'SQL', extensions: ['sql'], support: () => [sql({ dialect: StandardSQL, upperCaseKeywords: true }), autocompletion()], icon: icon('sql', '#6FD6C2') },
  // Redis commands, one per line: the consoles of Redis connections (src/renderer/db/query.js).
  { id: 'redis', name: 'Redis', extensions: ['redis'], support: () => redisSupport(), icon: icon('rd', '#FF8A75') },
  // Requests sent with httpyac (src/main/services/http.js, src/renderer/http/).
  { id: 'http', name: 'HTTP', extensions: ['http', 'rest'], support: () => [httpLanguage, httpEditorExtensions], icon: icon('⇄', '#6FD6C2') },
  { id: 'shellscript', name: 'Shell Script', extensions: ['sh', 'bash', 'zsh'], support: () => shellLanguage, icon: icon('sh', '#6FD6C2') },
  { id: 'diff', name: 'Diff', extensions: ['diff', 'patch'], support: () => diffLanguage, icon: icon('±', '#F2B77E') },
  // GitHub's Markdown (tables, task lists, strikethrough, autolinks); code blocks highlighted in their language.
  // A Markdown or Mermaid file opens in the preview (src/renderer/markdown/preview.js).
  {
    id: 'markdown',
    name: 'Markdown',
    extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn'],
    // Front matter (--- yaml --- at the top) is highlighted as YAML.
    support: () => yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: (info) => fenceLanguage(info) }) }),
    icon: icon('#', '#7DA6FF'),
    preview: true,
  },
  { id: 'mermaid', name: 'Mermaid', extensions: ['mmd', 'mermaid'], support: () => mermaidLanguage, icon: icon('mmd', '#6FD6C2'), preview: true },
];

export const languageById = (id) => LANGUAGES.find((l) => l.id === id) || null;

// A code block's info string (```ts, ```python, ```shell...) to a language of the registry.
const FENCE_ALIASES = { js: 'javascript', node: 'javascript', ts: 'typescript', py: 'python', python3: 'python', cs: 'csharp', 'c#': 'csharp', sh: 'shellscript', bash: 'shellscript', shell: 'shellscript', zsh: 'shellscript', console: 'shellscript', yml: 'yaml', jsonc: 'json', json5: 'json', docker: 'dockerfile', env: 'dotenv', patch: 'diff', md: 'markdown', mmd: 'mermaid', rest: 'http' };
const fenceLanguages = new Map();

/** The CodeMirror Language for a code block's info string, or null. */
export function fenceLanguage(info) {
  const name = String(info || '').trim().split(/[\s{]/)[0].toLowerCase();
  if (!name) return null;
  if (fenceLanguages.has(name)) return fenceLanguages.get(name);
  const id = FENCE_ALIASES[name] || name;
  const lang = LANGUAGES.find((l) => l.id === id || l.extensions.includes(name) || l.name.toLowerCase() === name);
  let language = null;
  if (lang && lang.id !== 'markdown') {
    const support = lang.support();
    const parts = Array.isArray(support) ? support.flat(Infinity) : [support];
    language = parts.map((p) => (p && p.language) || (p && p.parser ? p : null)).find(Boolean) || null;
  }
  fenceLanguages.set(name, language);
  return language;
}

export const PLAIN_TEXT = { id: 'plaintext', name: 'Plain Text', extensions: ['txt'], support: () => [], icon: null };

// Icons for common files that have no highlighting (yet).
const EXTRA_ICONS = {
  excalidraw: icon('◇', '#C3A6FF'),
  html: icon('<>', '#FF8A75'),
  css: icon('css', '#C3A6FF'),
  sln: icon('sln', '#C3A6FF'),
  csproj: icon('xml', '#C3A6FF'),
  xml: icon('<>', '#F2B77E'),
  toml: icon('{}', '#C3A6FF'),
  txt: icon('txt', '#8A90A0'),
  lock: icon('lk', '#8A90A0'),
  png: icon('img', '#6FD6C2'),
  jpg: icon('img', '#6FD6C2'),
  svg: icon('svg', '#F2B77E'),
  rs: icon('rs', '#F2B77E'),
  go: icon('go', '#6FD6C2'),
};

function extensionOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function languageForFile(name) {
  if (!name) return PLAIN_TEXT;
  const base = name.split(/[\\/]/).pop();
  const ext = extensionOf(base);
  return LANGUAGES.find((l) => l.filenames?.includes(base) || l.extensions.includes(ext) || l.match?.(base)) || PLAIN_TEXT;
}

export function iconForFile(name) {
  const lang = languageForFile(name);
  return lang.icon || EXTRA_ICONS[extensionOf(name)] || null;
}

/** Guess indentation (tabs vs spaces and size) from the text. */
export function detectIndentation(text, fallbackSize = 4) {
  const lines = text.slice(0, 100_000).split('\n', 1000);
  let tabLines = 0;
  let spaceLines = 0;
  let previous = 0;
  const deltas = { 2: 0, 4: 0, 8: 0 };
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line[0] === '\t') {
      tabLines++;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent > 0) spaceLines++;
    const delta = Math.abs(indent - previous);
    if (delta in deltas) deltas[delta]++;
    previous = indent;
  }
  if (tabLines > spaceLines) return { useTabs: true, size: fallbackSize };
  if (spaceLines === 0) return { useTabs: false, size: fallbackSize };
  const size = deltas[2] > deltas[4] && deltas[2] >= deltas[8] ? 2 : deltas[8] > deltas[4] ? 8 : 4;
  return { useTabs: false, size };
}
