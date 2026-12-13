// Change marks in the editor's gutter: thin bars on the lines added (teal) or changed (blue)
// since the last commit, and a small notch where lines were deleted (pencil). The base text
// (the file at HEAD) is set per tab with setGitBase; the marks follow the text as you type.
import { gutter, GutterMarker, ViewPlugin } from '@codemirror/view';
import { StateField, StateEffect, RangeSet, Text } from '@codemirror/state';
import { Chunk } from '@codemirror/merge';

/** The text to compare with (a string), or null for no marks. */
export const setGitBase = StateEffect.define();
const setMarks = StateEffect.define();

const baseField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGitBase)) return e.value == null ? null : Text.of(String(e.value).replace(/\r\n?/g, '\n').split('\n'));
    return value;
  },
});

class ChangeMarker extends GutterMarker {
  constructor(kind) {
    super();
    this.kind = kind;
  }
  eq(other) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement('div');
    el.className = `lh-change lh-change-${this.kind}`;
    el.title = { added: 'Added line', modified: 'Changed line', deleted: 'Deleted lines here' }[this.kind];
    return el;
  }
}
const MARKERS = { added: new ChangeMarker('added'), modified: new ChangeMarker('modified'), deleted: new ChangeMarker('deleted') };

const marksField = StateField.define({
  create: () => RangeSet.empty,
  update(marks, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    for (const e of tr.effects) if (e.is(setGitBase) && e.value == null) return RangeSet.empty;
    return tr.docChanged ? marks.map(tr.changes) : marks;
  },
});

/** The marks of `doc` against `base`, one per line. */
export function computeMarks(base, doc) {
  const marks = [];
  // Chunks are whole lines: [fromB, toB) in the text, which may run one past its end.
  for (const chunk of Chunk.build(base, doc)) {
    if (chunk.toB <= chunk.fromB) {
      // Only deletions: a notch on the line where they were.
      const line = doc.lineAt(Math.min(chunk.fromB, doc.length));
      marks.push(MARKERS.deleted.range(line.from));
      continue;
    }
    const kind = chunk.toA <= chunk.fromA ? 'added' : 'modified';
    const first = doc.lineAt(Math.min(chunk.fromB, doc.length)).number;
    const last = doc.lineAt(Math.min(doc.length, Math.max(chunk.fromB, chunk.toB - 1))).number;
    for (let n = first; n <= last; n++) marks.push(MARKERS[kind].range(doc.line(n).from));
  }
  return RangeSet.of(marks, true);
}

const updater = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.timer = null;
      this.schedule(0);
    }
    update(update) {
      const baseChanged = update.startState.field(baseField) !== update.state.field(baseField);
      if (baseChanged) this.schedule(0);
      else if (update.docChanged) this.schedule(300);
    }
    schedule(delay) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        const { state } = this.view;
        const base = state.field(baseField);
        if (!base) return;
        if (state.doc.length > 2_000_000) return; // very large files: no marks
        this.view.dispatch({ effects: setMarks.of(computeMarks(base, state.doc)) });
      }, delay);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  }
);

export const gitGutter = [
  baseField,
  marksField,
  updater,
  gutter({
    class: 'lh-change-gutter',
    markers: (view) => view.state.field(marksField),
  }),
];

/** The marks of a state, for tests and agents: [{ line, kind }]. */
export function marksOf(state) {
  const out = [];
  const iter = state.field(marksField, false)?.iter();
  if (!iter) return out;
  for (; iter.value; iter.next()) out.push({ line: state.doc.lineAt(iter.from).number, kind: iter.value.kind });
  return out;
}
