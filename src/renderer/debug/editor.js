// Debugging inside CodeMirror: the breakpoint gutter (click to toggle, red dots that move
// with the text), and the line where the program is stopped (yellow arrow and highlight).
// Each tab's state carries its own markers; the debug service keeps the truth per file.
import { StateField, StateEffect, RangeSet } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, Decoration } from '@codemirror/view';

/** Replace the breakpoints drawn in a state: [{ line, condition, enabled, verified, message }]. */
export const setBreakpointMarkers = StateEffect.define();
/** Show where the program is stopped: { line, top } or null. */
export const setDebugLine = StateEffect.define();

class BreakpointMarker extends GutterMarker {
  constructor(bp) {
    super();
    this.bp = bp;
  }
  eq(other) {
    const a = this.bp;
    const b = other.bp;
    return a.verified === b.verified && a.condition === b.condition && a.enabled === b.enabled && a.message === b.message;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'lh-breakpoint';
    if (this.bp.condition) el.classList.add('conditional');
    if (this.bp.verified === false || !this.bp.enabled) el.classList.add('unverified');
    el.title = this.bp.message || (this.bp.condition ? `Breakpoint (when ${this.bp.condition})` : 'Breakpoint');
    return el;
  }
}

class DebugLineMarker extends GutterMarker {
  constructor(top) {
    super();
    this.top = top;
  }
  eq(other) {
    return other.top === this.top;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = `lh-debug-arrow codicon codicon-${this.top ? 'debug-stackframe' : 'debug-stackframe-focused'}`;
    return el;
  }
}

const lineStart = (doc, line) => doc.line(Math.min(Math.max(line, 1), doc.lines)).from;

const breakpointField = StateField.define({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setBreakpointMarkers)) continue;
      const seen = new Set();
      const ranges = [];
      for (const bp of effect.value) {
        const from = lineStart(tr.state.doc, bp.line);
        if (seen.has(from)) continue;
        seen.add(from);
        ranges.push(new BreakpointMarker(bp).range(from));
      }
      set = RangeSet.of(ranges, true);
    }
    return set;
  },
});

const debugLineField = StateField.define({
  create: () => null, // { from, top }
  update(value, tr) {
    if (value && tr.docChanged) value = { ...value, from: tr.changes.mapPos(value.from) };
    for (const effect of tr.effects) {
      if (effect.is(setDebugLine)) value = effect.value ? { from: lineStart(tr.state.doc, effect.value.line), top: effect.value.top !== false } : null;
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => {
      if (!value) return Decoration.none;
      return Decoration.set([Decoration.line({ class: value.top ? 'lh-debug-line' : 'lh-debug-line other-frame' }).range(value.from)]);
    }),
});

/** Lines (1-based) of the breakpoints in a state, in order. */
export function breakpointLines(state) {
  const lines = [];
  const set = state.field(breakpointField, false);
  if (!set) return lines;
  for (let cursor = set.iter(); cursor.value; cursor.next()) lines.push(state.doc.lineAt(cursor.from).number);
  return lines;
}

/**
 * The extension: `onToggle(line)` when the gutter is clicked, `onMoved(lines)` when edits
 * moved the breakpoints of the active editor.
 */
export function debugExtensions({ onToggle, onMoved }) {
  return [
    breakpointField,
    debugLineField,
    gutter({
      class: 'lh-breakpoint-gutter',
      markers: (view) => {
        const current = view.state.field(debugLineField);
        const bps = view.state.field(breakpointField);
        return current ? RangeSet.join([bps, RangeSet.of([new DebugLineMarker(current.top).range(current.from)])]) : bps;
      },
      initialSpacer: () => new BreakpointMarker({}),
      domEventHandlers: {
        mousedown(view, line, event) {
          if (event.button !== 0) return false;
          onToggle(view.state.doc.lineAt(line.from).number);
          return true;
        },
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && update.state.field(breakpointField).size) onMoved(breakpointLines(update.state));
    }),
  ];
}
