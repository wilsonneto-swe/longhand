// Language registry: maps file names to a display name, a CodeMirror language
// (syntax highlighting only — no completion is ever enabled) and an explorer
// icon. Adding a language = adding an entry here.
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { StreamLanguage } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';

// The C# grammar is CodeMirror's legacy (stream) tokenizer. It does not tell
// method calls or types apart from other identifiers, so add a few cheap
// heuristics to get closer to VS Code's colouring.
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

const icon = (text, color) => ({ text, color });

export const LANGUAGES = [
  { id: 'python', name: 'Python', extensions: ['py', 'pyw', 'pyi'], support: () => python(), icon: icon('py', '#4B9CD3') },
  { id: 'javascript', name: 'JavaScript', extensions: ['js', 'mjs', 'cjs'], support: () => javascript({ jsx: true }), icon: icon('JS', '#CBCB41') },
  { id: 'javascriptreact', name: 'JavaScript JSX', extensions: ['jsx'], support: () => javascript({ jsx: true }), icon: icon('JSX', '#519ABA') },
  { id: 'typescript', name: 'TypeScript', extensions: ['ts', 'mts', 'cts'], support: () => javascript({ typescript: true }), icon: icon('TS', '#519ABA') },
  { id: 'typescriptreact', name: 'TypeScript JSX', extensions: ['tsx'], support: () => javascript({ typescript: true, jsx: true }), icon: icon('TSX', '#519ABA') },
  { id: 'csharp', name: 'C#', extensions: ['cs', 'csx'], support: () => csharpLanguage, icon: icon('C#', '#B180D7') },
  { id: 'json', name: 'JSON', extensions: ['json', 'jsonc', 'code-workspace'], filenames: ['.prettierrc', '.babelrc', '.eslintrc'], support: () => json(), icon: icon('{}', '#CBCB41') },
];

export const PLAIN_TEXT = { id: 'plaintext', name: 'Plain Text', extensions: ['txt'], support: () => [], icon: null };

// Icons for common files that have no highlighting (yet).
const EXTRA_ICONS = {
  md: icon('M↓', '#519ABA'),
  html: icon('<>', '#E37933'),
  css: icon('#', '#519ABA'),
  sln: icon('sln', '#B180D7'),
  csproj: icon('xml', '#B180D7'),
  xml: icon('xml', '#E37933'),
  yml: icon('yml', '#A074C4'),
  yaml: icon('yml', '#A074C4'),
  sh: icon('$', '#89E051'),
};

function extensionOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function languageForFile(name) {
  if (!name) return PLAIN_TEXT;
  const base = name.split(/[\\/]/).pop();
  const ext = extensionOf(base);
  return LANGUAGES.find((l) => l.filenames?.includes(base) || l.extensions.includes(ext)) || PLAIN_TEXT;
}

export function iconForFile(name) {
  const lang = languageForFile(name);
  return lang.icon || EXTRA_ICONS[extensionOf(name)] || null;
}

/** Guess indentation (tabs vs spaces and size) like VS Code's detectIndentation. */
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
