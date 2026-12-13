// Mermaid's text, highlighted: in .mmd and .mermaid files, and in ```mermaid blocks of a Markdown file. A small
// stream tokenizer (Mermaid has no Lezer grammar): diagram types and keywords, arrows and links, strings, labels in
// brackets, comments (%%) and directives (%%{ }%%), numbers.
import { StreamLanguage } from '@codemirror/language';

const DIAGRAMS = new Set([
  'graph', 'flowchart', 'sequenceDiagram', 'classDiagram', 'classDiagram-v2', 'stateDiagram', 'stateDiagram-v2',
  'erDiagram', 'journey', 'gantt', 'pie', 'quadrantChart', 'requirementDiagram', 'gitGraph', 'C4Context', 'C4Container',
  'C4Component', 'C4Dynamic', 'C4Deployment', 'mindmap', 'timeline', 'zenuml', 'sankey-beta', 'sankey', 'xychart-beta',
  'xychart', 'block-beta', 'block', 'packet-beta', 'packet', 'kanban', 'architecture-beta', 'architecture', 'radar-beta',
  'treemap-beta',
]);
const KEYWORDS = new Set([
  'subgraph', 'end', 'direction', 'TB', 'TD', 'BT', 'RL', 'LR', 'participant', 'actor', 'as', 'loop', 'alt', 'else',
  'opt', 'par', 'and', 'critical', 'break', 'rect', 'note', 'Note', 'over', 'left', 'right', 'of', 'activate',
  'deactivate', 'autonumber', 'box', 'class', 'classDef', 'style', 'linkStyle', 'click', 'callback', 'link', 'state',
  'title', 'section', 'dateFormat', 'axisFormat', 'excludes', 'includes', 'todayMarker', 'commit', 'branch', 'checkout',
  'merge', 'cherry-pick', 'id', 'type', 'tag', 'accTitle', 'accDescr', 'showData', 'x-axis', 'y-axis', 'quadrant-1',
  'quadrant-2', 'quadrant-3', 'quadrant-4', 'line', 'bar', 'columns', 'space', 'group', 'service', 'junction',
  'interface', 'enum', 'namespace', 'abstract', 'static', 'fork', 'join', 'choice', 'root', 'icon', 'requirement',
  'element', 'contains', 'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces', 'axis', 'curve', 'max',
  'min', 'showLegend',
]);
const ARROW = /^(<?[-=.~]{2,}[>xo]?|<?-\.+->?|[<]?[=-]+[>x)]+|\|[ox]?--?|[*o]--|--[*o]|[|}][|o]--?[|o][|{]|\.\.>|-->>|->>|--x|-x|--\)|-\))/;

export const mermaidLanguage = StreamLanguage.define({
  name: 'mermaid',
  startState: () => ({ inLabel: null }),
  token(stream) {
    if (stream.sol() && stream.match(/^\s*%%\{.*\}%%/)) return 'meta';
    if (stream.match(/^%%.*/)) return 'comment';
    if (stream.eatSpace()) return null;
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(/^`[^`]*`?/)) return 'string';
    if (stream.match(ARROW)) return 'operator';
    if (stream.match(/^\|[^|]*\|/)) return 'string'; // a link's label: -->|text|
    if (stream.match(/^[[({>]{1,2}[^\])}\n]*[\])}]{1,2}/)) return 'string'; // a node's text: [..] (..) {..} ((..))
    if (stream.match(/^:::?\w+/)) return 'typeName'; // :::className
    if (stream.match(/^\d+(\.\d+)?%?/)) return 'number';
    if (stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return 'number';
    const word = stream.match(/^[A-Za-z][\w-]*/);
    if (word) {
      const text = word[0];
      if (DIAGRAMS.has(text)) return 'keyword';
      if (KEYWORDS.has(text)) return 'keyword';
      if (stream.match(/^\s*\(/, false)) return 'variableName.function';
      return 'variableName';
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '%%' } },
});
