// Word wrap: a long line continues on the next row instead of running off to the right. The
// rows after the first keep the line's indentation, so code still reads as code and the
// indent guides stay clear of the text.
import { EditorView, ViewPlugin, Decoration } from '@codemirror/view';
import { RangeSetBuilder, countColumn } from '@codemirror/state';

const decorations = new Map(); // columns of indentation -> the decoration of such a line

function hanging(columns) {
  if (!decorations.has(columns)) decorations.set(columns, Decoration.line({ class: 'lh-hanging', attributes: { style: `--lh-hang: ${columns}` } }));
  return decorations.get(columns);
}

function hangingIndents(view) {
  const { doc, tabSize } = view.state;
  const builder = new RangeSetBuilder();
  let last = 0; // a very long line can be in several visible ranges
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const spaces = /^[ \t]*/.exec(line.text)[0];
      if (spaces && line.number !== last) builder.add(line.from, line.from, hanging(countColumn(spaces, tabSize)));
      last = line.number;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const hangingIndent = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = hangingIndents(view);
    }
    update(update) {
      if (update.docChanged || update.viewportChanged || update.startState.tabSize !== update.state.tabSize) this.decorations = hangingIndents(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations }
);

// The indentation, up to half of the editor (deeper code still needs room for its text).
const HANG = 'min(var(--lh-hang) * 1ch, 50cqw)';

const wrapTheme = EditorView.theme({
  '.cm-scroller': { containerType: 'inline-size' },
  // Padding for every row, taken back from the first one, whose own spaces indent it.
  '.cm-line.lh-hanging': { paddingLeft: `calc(${HANG} + 4px)`, textIndent: `calc(-1 * ${HANG})` },
  '.cm-line.lh-hanging > *': { textIndent: '0' },
});

export const wordWrap = [EditorView.lineWrapping, hangingIndent, wrapTheme];
