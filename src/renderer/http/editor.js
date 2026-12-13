// In .http files, a line of links above every request:
// "▶ Send Request · Send All · Copy as cURL", then the last result of that request.
import { StateField, StateEffect } from '@codemirror/state';
import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { scanRequests } from './language.js';

/** The last results, by request line: Map(line -> { status, statusText, ok, duration, error }). */
export const setHttpResults = StateEffect.define();

let actions = {};
export function setHttpActions(value) {
  actions = value;
}

function link(text, title, onClick) {
  const a = document.createElement('span');
  a.className = 'lh-codelens-link';
  a.textContent = text;
  a.title = title;
  a.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return a;
}

class CodeLensWidget extends WidgetType {
  constructor(request, result) {
    super();
    this.request = request;
    this.result = result;
  }
  eq(other) {
    return other.request.line === this.request.line && JSON.stringify(other.result) === JSON.stringify(this.result);
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'lh-codelens';
    wrap.dataset.line = String(this.request.line);
    const sep = () => {
      const s = document.createElement('span');
      s.className = 'lh-codelens-separator';
      s.textContent = ' | ';
      return s;
    };
    const line = this.request.line;
    wrap.append(
      link('▶ Send Request', 'Send this request (⌥⌘R / Ctrl+Alt+R)', () => actions.send?.(line)),
      sep(),
      link('Send All', 'Send every request of the file, in order', () => actions.sendAll?.()),
      sep(),
      link('Copy as cURL', 'Copy this request as a cURL command (variables replaced)', () => actions.copyCurl?.(line))
    );
    const r = this.result;
    if (r) {
      const status = document.createElement('span');
      status.className = `lh-codelens-status ${r.ok ? 'ok' : 'failed'}`;
      status.textContent = r.error ? `✗ ${r.error}` : `${r.ok ? '✓' : '✗'} ${r.status} ${r.statusText || ''}${r.duration != null ? ` · ${r.duration} ms` : ''}`;
      status.title = 'Last result: click to show it';
      status.addEventListener('mousedown', (e) => {
        e.preventDefault();
        actions.show?.(line);
      });
      wrap.append(status);
    }
    return wrap;
  }
  get estimatedHeight() {
    return 18;
  }
  ignoreEvent() {
    return true;
  }
}

function build(state, results) {
  const ranges = [];
  for (const request of scanRequests(state.doc)) {
    ranges.push(Decoration.widget({ widget: new CodeLensWidget(request, results.get(request.line) || null), block: true, side: -1 }).range(state.doc.line(request.line).from));
  }
  return Decoration.set(ranges, true);
}

const codeLensField = StateField.define({
  create: (state) => ({ results: new Map(), decorations: build(state, new Map()) }),
  update(value, tr) {
    let results = value.results;
    let changed = tr.docChanged;
    for (const effect of tr.effects) {
      if (effect.is(setHttpResults)) {
        results = effect.value;
        changed = true;
      }
    }
    // Edits move requests: results stay with the line they were for only until the text changes there.
    if (tr.docChanged && results.size) {
      const moved = new Map();
      for (const [line, r] of results) {
        const pos = tr.changes.mapPos(tr.startState.doc.line(Math.min(line, tr.startState.doc.lines)).from, -1);
        moved.set(tr.state.doc.lineAt(pos).number, r);
      }
      results = moved;
    }
    return changed ? { results, decorations: build(tr.state, results) } : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** The extension for .http editors. */
export const httpEditorExtensions = [codeLensField];
