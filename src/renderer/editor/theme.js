// Longhand's editor theme: the syntax colours and editor details of design/DESIGN.md
// (keywords lavender, functions blue, types teal, strings and numbers peach, comments muted
// italic; a soft current-line band, a glowing caret, quiet gutters). Colours come from the
// design tokens in styles/tokens.css, so the CSS and the editor stay in step.
import { EditorView } from '@codemirror/view';
import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const C = {
  keyword: '#C3A6FF',
  func: '#7DA6FF',
  type: '#6FD6C2',
  string: '#F2B77E',
  comment: '#8A90A0',
  plain: '#D3D7E2',
  strong: '#E6E8EF',
  pencil: '#FF8A75',
};

export const longhandHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.definitionKeyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.moduleKeyword, t.self], color: C.keyword, fontWeight: '600' },
  { tag: [t.bool, t.null, t.atom], color: C.keyword },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue, t.regexp], color: C.string },
  { tag: t.escape, color: C.string, fontWeight: '600' },
  { tag: [t.number, t.integer, t.float], color: C.string },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: C.comment, fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.function(t.propertyName), t.macroName], color: C.func },
  { tag: [t.className, t.typeName, t.namespace, t.definition(t.className), t.definition(t.typeName), t.tagName], color: C.type },
  { tag: [t.variableName, t.propertyName, t.definition(t.variableName), t.definition(t.propertyName), t.labelName], color: C.plain },
  { tag: t.special(t.variableName), color: C.func }, // template variables, like {{host}} in .http files
  { tag: [t.attributeName], color: C.func },
  { tag: [t.constant(t.variableName), t.standard(t.variableName)], color: C.type },
  { tag: [t.meta, t.annotation], color: C.comment },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket, t.angleBracket], color: C.plain },
  { tag: t.invalid, color: C.pencil },
  { tag: t.heading, color: C.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.link, color: C.func, textDecoration: 'underline' },
  { tag: t.url, color: C.func },
]);

// The band of the current line, drawn across the gutters and the text as one rounded shape.
const BAND = 'rgba(125, 166, 255, 0.09)';
const RING = 'rgba(125, 166, 255, 0.12)';

const floatingWidget = {
  position: 'absolute',
  top: '8px',
  left: 'auto',
  right: '88px',
  border: '1px solid var(--line-panel)',
  borderRadius: '12px',
  boxShadow: 'var(--shadow-float)',
  backgroundColor: 'var(--raised)',
};

export const longhandTheme = EditorView.theme(
  {
    '&': { color: C.plain, backgroundColor: 'transparent', height: '100%' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'var(--editor-font-family)',
      fontSize: 'var(--editor-font-size)',
      lineHeight: 'var(--editor-line-height)',
      paddingTop: '6px',
    },
    '.cm-content': { caretColor: 'var(--blue)', padding: '0 0 24px' },
    '.cm-line': { padding: '0 0 0 4px' },
    // The caret: 2px of blue with a soft glow.
    '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--blue)', boxShadow: 'var(--glow-caret)', marginLeft: '-1px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'rgba(125, 166, 255, 0.26)' },
    '.cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'rgba(125, 166, 255, 0.16)' },
    '.cm-activeLine': { backgroundColor: BAND, boxShadow: `inset 0 1px 0 ${RING}, inset 0 -1px 0 ${RING}, inset -1px 0 0 ${RING}`, borderRadius: '0 7px 7px 0' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(125, 166, 255, 0.14)', borderRadius: '3px' },
    '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: 'rgba(125, 166, 255, 0.14)', outline: '1px solid rgba(125, 166, 255, 0.4)', borderRadius: '2px' },
    '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'transparent' },
    '.cm-searchMatch': { backgroundColor: 'rgba(242, 183, 126, 0.22)', borderRadius: '2px' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(242, 183, 126, 0.42)' },
    '.cm-specialChar': { color: C.pencil },
    '.cm-placeholder': { color: 'var(--text-muted)', fontStyle: 'italic' },

    // Gutters: 46px of line numbers (current one brighter), then the fold chevrons, which
    // show on hover. The band starts 8px from the panel's edge. Opaque, because long lines
    // scroll behind them.
    '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--text-muted)', border: 'none', paddingLeft: '8px' },
    '.cm-activeLineGutter': { backgroundColor: BAND, color: 'var(--text)' },
    '.cm-gutter:first-child .cm-activeLineGutter': { borderRadius: '7px 0 0 7px', boxShadow: `inset 1px 0 0 ${RING}, inset 0 1px 0 ${RING}, inset 0 -1px 0 ${RING}` },
    '.cm-gutter:not(:first-child) .cm-activeLineGutter': { boxShadow: `inset 0 1px 0 ${RING}, inset 0 -1px 0 ${RING}` },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 12px', minWidth: '46px', fontSize: '13px', fontVariantNumeric: 'tabular-nums' },
    '.cm-foldGutter .cm-gutterElement': { width: '16px', display: 'grid', gridTemplateRows: 'var(--editor-line-height)', placeItems: 'center', color: 'var(--text-muted)' },
    '.cm-foldGutter .cm-gutterElement .codicon': { fontSize: '13px', opacity: '0', transition: 'opacity 0.15s', cursor: 'pointer' },
    '.cm-gutters:hover .cm-foldGutter .cm-gutterElement .codicon, .cm-foldGutter .cm-gutterElement .codicon-chevron-right': { opacity: '1' },
    '.cm-foldPlaceholder': { backgroundColor: 'rgba(255, 255, 255, 0.06)', border: 'none', borderRadius: '6px', color: 'var(--text-muted)', padding: '0 6px', margin: '0 2px' },

    // Find and Go to line float at the top right.
    '.cm-panels': { backgroundColor: 'transparent', color: 'var(--text-2)' },
    '.cm-panels.cm-panels-top': { ...floatingWidget, borderBottom: '1px solid var(--line-panel)' },
    '.cm-panels.cm-panels-bottom': { ...floatingWidget, top: 'auto', bottom: '8px', borderTop: '1px solid var(--line-panel)' },
    '.cm-panel.cm-search, .cm-panel.cm-gotoLine': {
      padding: '8px 34px 8px 10px',
      fontFamily: 'var(--ui-font-family)',
      fontSize: '13px',
      backgroundColor: 'transparent',
      maxWidth: '480px',
      lineHeight: '28px',
    },
    '.cm-panel .cm-textfield': {
      backgroundColor: 'var(--track)',
      color: 'var(--text)',
      border: '1px solid var(--line-control)',
      borderRadius: '8px',
      padding: '3px 8px',
      fontSize: '13px',
      margin: '0 4px 0 0',
      width: '210px',
      outline: 'none',
      verticalAlign: 'middle',
    },
    '.cm-panel .cm-textfield:focus': { borderColor: 'rgba(125, 166, 255, 0.6)' },
    '.cm-panel .cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'transparent',
      color: 'var(--text-2)',
      border: 'none',
      borderRadius: '7px',
      padding: '3px 7px',
      margin: '0',
      fontSize: '12px',
      cursor: 'pointer',
    },
    '.cm-panel .cm-button:hover': { backgroundColor: 'rgba(255, 255, 255, 0.06)', color: 'var(--text)' },
    '.cm-panel.cm-search label': { fontSize: '12px', color: 'var(--text-2)', display: 'inline-flex', alignItems: 'center', gap: '3px', margin: '0 3px' },
    '.cm-panel.cm-search [name=close], .cm-panel.cm-gotoLine [name=close]': {
      position: 'absolute',
      top: '8px',
      right: '8px',
      color: 'var(--text-muted)',
      fontSize: '16px',
      cursor: 'pointer',
      background: 'none',
      border: 'none',
    },
    '.cm-tooltip': { backgroundColor: 'var(--raised)', border: '1px solid var(--line-control)', borderRadius: '10px', color: 'var(--text-2)', boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)', overflow: 'hidden' },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--editor-font-family)', padding: '4px' },
    '.cm-tooltip-autocomplete > ul > li': { borderRadius: '7px', padding: '2px 8px !important' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--row-selected)', color: 'var(--text-strong)' },
    '.cm-completionMatchedText': { color: 'var(--blue)', textDecoration: 'none', fontWeight: '600' },
    '.cm-completionDetail': { color: 'var(--text-muted)', fontStyle: 'normal' },
  },
  { dark: true }
);
