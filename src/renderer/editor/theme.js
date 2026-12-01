// "Dark+" — VS Code's classic default dark theme, for CodeMirror.
import { EditorView } from '@codemirror/view';
import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

export const darkPlusHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.definitionKeyword, t.modifier, t.operatorKeyword, t.self, t.bool, t.null, t.atom, t.tagName], color: '#569CD6' },
  { tag: [t.controlKeyword, t.moduleKeyword], color: '#C586C0' },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], color: '#CE9178' },
  { tag: t.regexp, color: '#D16969' },
  { tag: t.escape, color: '#D7BA7D' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6A9955' },
  { tag: [t.number, t.integer, t.float], color: '#B5CEA8' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.function(t.propertyName), t.macroName], color: '#DCDCAA' },
  { tag: [t.className, t.typeName, t.namespace, t.definition(t.className), t.definition(t.typeName)], color: '#4EC9B0' },
  { tag: [t.variableName, t.propertyName, t.definition(t.variableName), t.definition(t.propertyName), t.special(t.variableName), t.attributeName, t.labelName], color: '#9CDCFE' },
  { tag: [t.constant(t.variableName), t.standard(t.variableName)], color: '#4FC1FF' },
  { tag: [t.meta, t.annotation], color: '#DCDCAA' },
  { tag: t.angleBracket, color: '#808080' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: '#D4D4D4' },
  { tag: t.invalid, color: '#F44747' },
  { tag: t.heading, color: '#569CD6', fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.link, textDecoration: 'underline' },
]);

const floatingWidget = {
  position: 'absolute',
  top: '0',
  left: 'auto',
  right: '20px',
  border: 'none',
  boxShadow: '0 0 8px 2px rgba(0, 0, 0, 0.36)',
  backgroundColor: '#252526',
};

export const darkPlusTheme = EditorView.theme(
  {
    '&': { color: '#D4D4D4', backgroundColor: '#1E1E1E', height: '100%' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'var(--editor-font-family)',
      fontSize: 'var(--editor-font-size)',
      lineHeight: 'var(--editor-line-height)',
    },
    '.cm-content': { caretColor: '#AEAFAD', padding: '0' },
    '.cm-line': { padding: '0 0 0 2px' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#AEAFAD', borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: '#264F78' },
    '.cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#3A3D41' },
    '.cm-activeLine': { backgroundColor: 'transparent', boxShadow: 'inset 0 0 0 1px #282828' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(173, 214, 255, 0.15)' },
    '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: 'rgba(0, 100, 0, 0.1)', outline: '1px solid #888888' },
    '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'transparent' },
    '.cm-searchMatch': { backgroundColor: 'rgba(234, 92, 0, 0.33)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#515C6A' },
    '.cm-specialChar': { color: '#F44747' },

    // Gutter: line numbers + folding chevrons (shown on hover, like VS Code).
    '.cm-gutters': { backgroundColor: '#1E1E1E', color: '#858585', border: 'none' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#C6C6C6' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 4px 0 18px', minWidth: '30px' },
    '.cm-foldGutter .cm-gutterElement': { width: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#C5C5C5' },
    '.cm-foldGutter .cm-gutterElement .codicon': { fontSize: '14px', opacity: '0', transition: 'opacity 0.1s', cursor: 'pointer' },
    '.cm-gutters:hover .cm-foldGutter .cm-gutterElement .codicon, .cm-foldGutter .cm-gutterElement .codicon-chevron-right': { opacity: '1' },
    '.cm-foldPlaceholder': { backgroundColor: 'transparent', border: 'none', color: '#808080', padding: '0 4px' },

    // Find / Go to line widgets float at the top right, VS Code style.
    '.cm-panels': { backgroundColor: 'transparent', color: '#CCCCCC' },
    '.cm-panels.cm-panels-top': { ...floatingWidget, borderBottom: 'none' },
    '.cm-panels.cm-panels-bottom': { ...floatingWidget, top: 'auto', bottom: '0', borderTop: 'none' },
    '.cm-panel.cm-search, .cm-panel.cm-gotoLine': {
      padding: '6px 28px 6px 8px',
      fontFamily: 'var(--ui-font-family)',
      fontSize: '13px',
      backgroundColor: '#252526',
      maxWidth: '460px',
      lineHeight: '26px',
    },
    '.cm-panel .cm-textfield': {
      backgroundColor: '#3C3C3C',
      color: '#CCCCCC',
      border: '1px solid transparent',
      borderRadius: '2px',
      padding: '3px 6px',
      fontSize: '13px',
      margin: '0 4px 0 0',
      width: '200px',
      outline: 'none',
      verticalAlign: 'middle',
    },
    '.cm-panel .cm-textfield:focus': { borderColor: '#007FD4' },
    '.cm-panel .cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'transparent',
      color: '#CCCCCC',
      border: 'none',
      borderRadius: '3px',
      padding: '3px 6px',
      margin: '0',
      fontSize: '12px',
      cursor: 'pointer',
    },
    '.cm-panel .cm-button:hover': { backgroundColor: 'rgba(90, 93, 94, 0.31)' },
    '.cm-panel.cm-search label': { fontSize: '12px', color: '#CCCCCC', display: 'inline-flex', alignItems: 'center', gap: '2px', margin: '0 2px' },
    '.cm-panel.cm-search [name=close], .cm-panel.cm-gotoLine [name=close]': {
      position: 'absolute',
      top: '6px',
      right: '6px',
      color: '#CCCCCC',
      fontSize: '16px',
      cursor: 'pointer',
      background: 'none',
      border: 'none',
    },
    '.cm-tooltip': { backgroundColor: '#252526', border: '1px solid #454545', color: '#CCCCCC' },
  },
  { dark: true }
);
