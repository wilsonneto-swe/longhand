// Agent annotations inside CodeMirror: tinted line ranges, short labels and comment
// cards (block widgets) under the lines they talk about. Every tab's EditorState
// carries its own annotations in a StateField, so they survive tab switches and move
// with edits (positions are mapped through changes). Card buttons call back into the
// review controller through setAnnotationActions().
//
// Annotation text comes from an agent: it is rendered as text nodes, never as HTML.
import { StateField, StateEffect } from '@codemirror/state';
import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { kindOf } from './kinds.js';

/** Replace the annotations shown in a state: an array of snapshots from the review store. */
export const setAnnotations = StateEffect.define();

let actions = {};
export function setAnnotationActions(value) {
  actions = value;
}
const call = (name, ...args) => actions[name]?.(...args);

// --- DOM helpers ------------------------------------------------------------------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Plain text with ```fenced blocks``` and `inline code`, as DOM nodes. */
export function richText(text) {
  const frag = document.createDocumentFragment();
  const inline = (s) => {
    for (const part of s.split(/(`[^`\n]+`)/)) {
      if (/^`[^`\n]+`$/.test(part)) frag.append(el('code', null, part.slice(1, -1)));
      else if (part) frag.append(document.createTextNode(part));
    }
  };
  const fence = /```[^\n`]*\n?([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = fence.exec(text))) {
    inline(text.slice(last, match.index));
    frag.append(el('pre', null, match[1].replace(/\n$/, '')));
    last = fence.lastIndex;
  }
  inline(text.slice(last));
  return frag;
}

function iconButton(icon, title, onClick) {
  const button = el('button', `lh-icon-button codicon codicon-${icon}`);
  button.title = title;
  button.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  return button;
}

function textButton(label, onClick, primary = false) {
  const button = el('button', primary ? 'lh-button primary' : 'lh-button', label);
  button.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  return button;
}

function composer({ placeholder, submitLabel, onSubmit, onCancel, autofocus = false }) {
  const wrap = el('div', 'lh-compose');
  const area = el('textarea');
  area.placeholder = placeholder;
  area.rows = 3;
  const submit = () => {
    const value = area.value.trim();
    if (value) onSubmit(value);
  };
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  });
  const row = el('div', 'lh-compose-actions');
  row.append(textButton(submitLabel, submit, true), textButton('Cancel', onCancel));
  wrap.append(area, row);
  // A new card is not in the document yet: focus as soon as CodeMirror has attached it
  // (before the next key press is handled), or on the next frame at the latest.
  if (autofocus) {
    queueMicrotask(() => {
      if (area.isConnected) area.focus();
      else requestAnimationFrame(() => area.focus());
    });
  }
  return wrap;
}

// --- widgets ---------------------------------------------------------------------

function renderCard(item, view) {
  const kind = kindOf(item.kind);
  const card = el('div', 'lh-card');
  card.dataset.annotationId = item.id;
  card.style.setProperty('--lh-ann', item.color || kind.color);
  card.classList.toggle('resolved', !!item.resolved);
  card.classList.toggle('current', !!item.current);
  card.classList.toggle('from-user', item.author === 'user');

  const head = el('div', 'lh-card-head');
  head.append(el('span', `lh-card-icon codicon codicon-${kind.icon}`));
  head.append(el('span', 'lh-card-kind', item.step ? `Step ${item.step.index} of ${item.step.total}` : kind.label));
  const heading = item.title || (item.resolved ? (item.text || '').split('\n')[0] : '');
  if (heading) {
    const title = el('span', 'lh-card-title');
    title.append(richText(heading));
    head.append(title);
  }
  head.append(el('span', 'lh-card-spacer'));
  if (item.resolved) head.append(el('span', 'lh-card-state', 'Resolved'));
  if (item.pending) head.append(el('span', 'lh-pending', 'Pending'));
  if (!item.draft) {
    if (item.author === 'user') head.append(iconButton('trash', 'Delete comment', () => call('remove', item.id)));
    head.append(iconButton(item.resolved ? 'discard' : 'check', item.resolved ? 'Reopen' : 'Resolve', () => call('toggleResolved', item.id)));
  }
  card.append(head);

  if (item.draft) {
    card.append(
      composer({
        placeholder: 'Comment for the agent… (⌘↵ to send, Esc to cancel)',
        submitLabel: 'Comment',
        onSubmit: (text) => call('submitDraft', item.id, text),
        onCancel: () => call('cancelDraft', item.id),
        autofocus: true,
      })
    );
    return card;
  }

  const body = el('div', 'lh-card-body');
  body.append(richText(item.text || ''));
  card.append(body);

  if (item.replies.length) {
    const list = el('div', 'lh-replies');
    for (const reply of item.replies) {
      const row = el('div', `lh-reply from-${reply.author}`);
      row.append(el('span', 'lh-reply-author', reply.author === 'user' ? 'You' : 'Agent'));
      const text = el('span', 'lh-reply-text');
      text.append(richText(reply.text));
      row.append(text);
      if (reply.pending) row.append(el('span', 'lh-pending', 'Pending'));
      list.append(row);
    }
    card.append(list);
  }

  const footer = el('div', 'lh-card-footer');
  const replyComposer = () =>
    composer({
      placeholder: 'Reply to the agent… (⌘↵ to send, Esc to cancel)',
      submitLabel: 'Reply',
      onSubmit: (text) => call('reply', item.id, text),
      onCancel: () => {
        compose.replaceWith(footer);
        view.requestMeasure();
      },
    });
  let compose = null;
  footer.append(
    textButton(item.author === 'user' ? 'Add to comment' : 'Reply', () => {
      compose = replyComposer();
      footer.replaceWith(compose);
      compose.querySelector('textarea').focus();
      view.requestMeasure();
    })
  );
  footer.append(el('span', 'lh-card-spacer'));
  if (item.step) {
    if (item.step.index > 1) footer.append(textButton('‹ Previous', () => call('step', item.id, -1)));
    footer.append(textButton(item.step.index < item.step.total ? 'Next ›' : 'Finish', () => call('step', item.id, 1), true));
  }
  card.append(footer);
  return card;
}

class CardWidget extends WidgetType {
  constructor(item) {
    super();
    this.item = item;
  }
  eq(other) {
    return other.item.id === this.item.id && other.item.version === this.item.version && other.item.current === this.item.current;
  }
  toDOM(view) {
    // Spacing comes from the wrapper's padding: CodeMirror measures block widgets
    // without their margins, and the gutter would drift.
    const wrap = el('div', 'lh-card-wrap');
    wrap.append(renderCard(this.item, view));
    return wrap;
  }
  get estimatedHeight() {
    return this.item.resolved ? 30 : 96;
  }
  ignoreEvent() {
    return true;
  }
}

class LabelWidget extends WidgetType {
  constructor(text, color) {
    super();
    this.text = text;
    this.color = color;
  }
  eq(other) {
    return other.text === this.text && other.color === this.color;
  }
  toDOM() {
    const label = el('span', 'lh-ann-label', this.text);
    label.style.setProperty('--lh-ann', this.color);
    return label;
  }
}

// --- state field -------------------------------------------------------------------

function place(item, doc, previous) {
  if (item.line == null) return { ...item, fileLevel: true, from: 0, to: 0 };
  // Keep the mapped position of an annotation we already show, so it follows edits.
  if (previous && !previous.fileLevel && previous.line === item.line && previous.endLine === item.endLine) {
    return { ...item, from: previous.from, to: previous.to };
  }
  const first = Math.min(Math.max(item.line, 1), doc.lines);
  const last = Math.min(Math.max(item.endLine ?? item.line, first), doc.lines);
  return { ...item, from: doc.line(first).from, to: doc.line(last).to };
}

function buildDecorations(items, doc) {
  const ranges = [];
  for (const item of items) {
    const color = item.color || kindOf(item.kind).color;
    if (item.fileLevel) {
      if (item.type === 'comment') ranges.push(Decoration.widget({ widget: new CardWidget(item), block: true, side: -1 }).range(0));
      continue;
    }
    const from = Math.min(item.from, doc.length);
    const to = Math.min(Math.max(item.to, from), doc.length);
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) {
      let cls = 'lh-ann-line';
      if (n === first) cls += ' lh-ann-first';
      if (item.resolved) cls += ' lh-ann-resolved';
      if (item.current) cls += ' lh-ann-current';
      ranges.push(Decoration.line({ class: cls, attributes: { style: `--lh-ann: ${color}` } }).range(doc.line(n).from));
    }
    if (item.label) ranges.push(Decoration.widget({ widget: new LabelWidget(item.label, color), side: 1 }).range(doc.line(first).to));
    if (item.type === 'comment') ranges.push(Decoration.widget({ widget: new CardWidget(item), block: true, side: 1 }).range(doc.line(last).to));
  }
  return Decoration.set(ranges, true);
}

export const annotationField = StateField.define({
  create: () => ({ items: [], decorations: Decoration.none }),
  update(value, tr) {
    let items = value.items;
    if (tr.docChanged && items.length) {
      items = items.map((it) => (it.fileLevel ? it : { ...it, from: tr.changes.mapPos(it.from, -1), to: tr.changes.mapPos(it.to, 1) }));
    }
    for (const effect of tr.effects) {
      if (!effect.is(setAnnotations)) continue;
      const previous = new Map(items.map((it) => [it.id, it]));
      items = effect.value.map((it) => place(it, tr.state.doc, previous.get(it.id)));
    }
    if (items === value.items) return value;
    return { items, decorations: buildDecorations(items, tr.state.doc) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** Current (edit-mapped) position of an annotation in a state, or null. */
export function annotationRange(state, id) {
  const item = state.field(annotationField, false)?.items.find((it) => it.id === id);
  return item ? { from: item.from, to: item.to, fileLevel: !!item.fileLevel } : null;
}

/** Briefly highlight a card (after navigating to it). */
export function flashCard(id) {
  const card = document.querySelector(`.lh-card[data-annotation-id="${CSS.escape(id)}"]`);
  if (!card) return;
  card.classList.remove('flash');
  void card.offsetWidth; // restart the animation
  card.classList.add('flash');
}
