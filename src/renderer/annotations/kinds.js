// Annotation kinds. Agents pick from this small fixed vocabulary instead of free colours,
// so a review always reads the same way: blue explains, teal says why, red flags a risk.
export const KINDS = {
  info: { label: 'Note', color: '#3794ff', icon: 'info' },
  rationale: { label: 'Why', color: '#4ec9b0', icon: 'lightbulb' },
  suggestion: { label: 'Suggestion', color: '#89d185', icon: 'sparkle' },
  warning: { label: 'Warning', color: '#cca700', icon: 'warning' },
  risk: { label: 'Risk', color: '#f14c4c', icon: 'flame' },
  question: { label: 'Question', color: '#c586c0', icon: 'question' },
  // Comments the user writes for the agent.
  user: { label: 'You', color: '#d7ba7d', icon: 'comment' },
};

export const AGENT_KINDS = ['info', 'rationale', 'suggestion', 'warning', 'risk', 'question'];
export const DEFAULT_KIND = 'info';

export const kindOf = (id) => KINDS[id] || KINDS[DEFAULT_KIND];
