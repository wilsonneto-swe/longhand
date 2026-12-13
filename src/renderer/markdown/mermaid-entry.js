// Mermaid's bundle (out/renderer/mermaid.js, built by build.mjs): loaded the first time the Markdown preview shows a
// diagram, it hands the preview a renderer on window.LonghandMermaid. Diagrams take the design's colours and fonts.
// securityLevel "strict": no click handlers or scripts in a diagram, and its labels are sanitized.
import mermaid from 'mermaid';

const FONT = "Inter, -apple-system, 'Segoe UI', sans-serif";

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  fontFamily: FONT,
  themeVariables: {
    darkMode: true,
    fontFamily: FONT,
    fontSize: '14px',
    background: '#14151b',
    // nodes: the design's blue; second and third kinds of node: teal and lavender
    primaryColor: '#1c2232',
    primaryBorderColor: '#7da6ff',
    primaryTextColor: '#e6e8ef',
    secondaryColor: '#17262a',
    secondaryBorderColor: '#6fd6c2',
    secondaryTextColor: '#e6e8ef',
    tertiaryColor: '#221e2e',
    tertiaryBorderColor: '#c3a6ff',
    tertiaryTextColor: '#e6e8ef',
    mainBkg: '#1c2232',
    nodeBorder: '#7da6ff',
    nodeTextColor: '#e6e8ef',
    textColor: '#d3d7e2',
    titleColor: '#e6e8ef',
    lineColor: '#8a90a0',
    defaultLinkColor: '#8a90a0',
    edgeLabelBackground: '#14151b',
    clusterBkg: '#181a21',
    clusterBorder: '#3a3d4a',
    // notes and sequence diagrams
    noteBkgColor: '#2a2219',
    noteBorderColor: '#f2b77e',
    noteTextColor: '#e6e8ef',
    actorBkg: '#1c2232',
    actorBorder: '#7da6ff',
    actorTextColor: '#e6e8ef',
    actorLineColor: '#3a3d4a',
    signalColor: '#b4b9c6',
    signalTextColor: '#d3d7e2',
    labelBoxBkgColor: '#1c2232',
    labelBoxBorderColor: '#7da6ff',
    labelTextColor: '#e6e8ef',
    loopTextColor: '#d3d7e2',
    activationBkgColor: '#23252f',
    activationBorderColor: '#7da6ff',
    sequenceNumberColor: '#0b0c10',
    // pies, git graphs, timelines take the accents in turn
    pie1: '#7da6ff',
    pie2: '#6fd6c2',
    pie3: '#c3a6ff',
    pie4: '#f2b77e',
    pie5: '#ff8a75',
    pie6: '#a9c3ff',
    pie7: '#8fe3d3',
    pieStrokeColor: '#14151b',
    pieOuterStrokeColor: '#14151b',
    pieTitleTextColor: '#e6e8ef',
    pieSectionTextColor: '#0b0c10',
    pieLegendTextColor: '#d3d7e2',
    git0: '#7da6ff',
    git1: '#6fd6c2',
    git2: '#c3a6ff',
    git3: '#f2b77e',
    git4: '#ff8a75',
    errorBkgColor: '#2e1b1a',
    errorTextColor: '#ff8a75',
  },
});

let next = 0;

window.LonghandMermaid = {
  /** { svg } for a diagram, or { error } (Mermaid's message: the line and what it expected). */
  async render(code) {
    const id = `longhand-mermaid-${++next}`;
    try {
      const { svg } = await mermaid.render(id, code);
      return { svg };
    } catch (err) {
      // Mermaid leaves its own error drawing in the page when a diagram fails.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
      return { error: String(err?.message || err).trim() };
    }
  },
};
