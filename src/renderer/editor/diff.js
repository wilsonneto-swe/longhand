// Diff helpers on top of @codemirror/merge: line-based hunks (what agents anchor their
// explanations on) and the unified diff view used by compare tabs and by the changes
// Claude Code proposes (accepted or rejected chunk by chunk).
import { Text } from '@codemirror/state';
import { Chunk, unifiedMergeView } from '@codemirror/merge';

/** Normalise text the way the editor stores it: no BOM, "\n" line breaks. */
export const normalizeText = (text) => (text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');

const toDoc = (text) => Text.of(normalizeText(text).split('\n'));

// Line span of a chunk side. An empty side (pure insertion/deletion) is anchored at the
// line where the content would be, with a count of 0, like unified diff headers.
function span(doc, from, to) {
  if (to <= from) return { start: from > doc.length ? doc.lines + 1 : doc.lineAt(from).number, lines: 0 };
  const start = doc.lineAt(Math.min(from, doc.length)).number;
  const end = doc.lineAt(Math.min(to - 1, doc.length)).number;
  return { start, lines: end - start + 1 };
}

/** Changed regions between two texts, as 1-based line ranges in each version. */
export function computeHunks(original, modified) {
  const a = toDoc(original);
  const b = toDoc(modified);
  return Chunk.build(a, b).map((chunk) => {
    const oldSide = span(a, chunk.fromA, chunk.toA);
    const newSide = span(b, chunk.fromB, chunk.toB);
    return { oldStart: oldSide.start, oldLines: oldSide.lines, newStart: newSide.start, newLines: newSide.lines };
  });
}

export function diffStats(hunks) {
  return {
    additions: hunks.reduce((n, h) => n + h.newLines, 0),
    deletions: hunks.reduce((n, h) => n + h.oldLines, 0),
  };
}

function renderMergeControl(type, action) {
  const button = document.createElement('button');
  button.className = `lh-merge-button lh-merge-${type}`;
  button.textContent = type === 'accept' ? 'Accept' : 'Reject';
  button.title = type === 'accept' ? 'Accept this change' : 'Reject this change (keep the current text)';
  button.addEventListener('mousedown', action);
  return button;
}

/**
 * The editor shows `modified`; deleted lines of `original` appear as widgets between
 * lines. With `controls`, every change gets Accept/Reject buttons (suggestion review).
 */
export function diffExtensions({ original, controls = false }) {
  return unifiedMergeView({
    original: normalizeText(original),
    mergeControls: controls ? renderMergeControl : false,
    gutter: true,
    highlightChanges: true,
    syntaxHighlightDeletions: true,
  });
}
