// Markdown to HTML for the preview, as GitHub renders a README: GitHub Flavored Markdown (tables, task lists,
// strikethrough, autolinks), footnotes, alerts (> [!NOTE]), emoji shortcodes (:tada:), heading anchors, math ($…$,
// $$…$$ and ```math, typeset by KaTeX), Mermaid diagrams (```mermaid) and the HTML GitHub allows.
// - SAFE: the result is sanitized (DOMPurify): no scripts, event handlers, styles, frames or forms, whatever the file
//   holds. Math and diagrams are placeholders here, filled in by the preview from their text afterwards (KaTeX and
//   Mermaid write their own markup), so the sanitizer never has to let a style attribute through.
// - LINES: each block carries the line it starts on (data-source-line), for scrolling the editor and the preview
//   together and for a double-click that goes to the source.
// - CODE: code blocks are highlighted with the editor's own parsers and colours.
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import taskLists from 'markdown-it-task-lists';
import alerts from 'markdown-it-github-alerts';
import { full as emoji } from 'markdown-it-emoji';
import GithubSlugger from 'github-slugger';
import DOMPurify from 'dompurify';
import { highlightCode } from '@lezer/highlight';
import { longhandHighlightStyle } from '../editor/theme.js';
import { fenceLanguage } from '../editor/languages.js';

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Code highlighted with the editor's parsers and highlight classes, as HTML. */
export function highlight(code, info) {
  const language = fenceLanguage(info);
  if (!language) return escapeHtml(code);
  let html = '';
  try {
    highlightCode(
      code,
      language.parser.parse(code),
      longhandHighlightStyle,
      (text, classes) => (html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text)),
      () => (html += '\n')
    );
  } catch {
    return escapeHtml(code);
  }
  return html;
}

// --- math, as GitHub writes it -----------------------------------------------------------------------------------

/** Inline $…$ (not "$5 and $10": the closing $ follows a non-space and isn't followed by a digit) and $`…`$. */
function mathInline(state, silent) {
  const src = state.src;
  const start = state.pos;
  if (src[start] !== '$' || src[start + 1] === '$') return false;
  let content;
  let end;
  if (src[start + 1] === '`') {
    const close = src.indexOf('`$', start + 2);
    if (close < 0) return false;
    content = src.slice(start + 2, close);
    end = close + 2;
  } else {
    if (!src[start + 1] || /\s/.test(src[start + 1])) return false;
    let pos = start + 1;
    for (;;) {
      pos = src.indexOf('$', pos);
      if (pos < 0) return false;
      if (src[pos - 1] !== '\\' && !/\s/.test(src[pos - 1]) && !/\d/.test(src[pos + 1] || '')) break;
      pos++;
    }
    content = src.slice(start + 1, pos);
    end = pos + 1;
  }
  if (!content.trim()) return false;
  if (!silent) state.push('math_inline', 'span', 0).content = content;
  state.pos = end;
  return true;
}

/** A $$ … $$ block (on one line, or with the $$ on lines of their own). */
function mathBlock(state, startLine, endLine, silent) {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const first = state.src.slice(start, state.eMarks[startLine]).trim();
  if (!first.startsWith('$$')) return false;
  let content;
  let last = startLine;
  if (first.length > 4 && first.endsWith('$$')) content = first.slice(2, -2);
  else {
    const lines = first.length > 2 ? [first.slice(2)] : [];
    let found = false;
    for (last = startLine + 1; last < endLine; last++) {
      const text = state.src.slice(state.bMarks[last] + state.tShift[last], state.eMarks[last]);
      if (text.trim().endsWith('$$')) {
        lines.push(text.trim().slice(0, -2));
        found = true;
        break;
      }
      lines.push(text);
    }
    if (!found) return false;
    content = lines.join('\n');
  }
  if (silent) return true;
  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.content = content.trim();
  token.map = [startLine, last + 1];
  state.line = last + 1;
  return true;
}

// --- the renderer --------------------------------------------------------------------------------------------------

const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
md.use(footnote).use(taskLists, { enabled: false }).use(alerts).use(emoji);
md.inline.ruler.after('escape', 'math_inline', mathInline);
md.block.ruler.after('blockquote', 'math_block', mathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

// LINES: the first line of each block.
md.core.ruler.push('source_lines', (state) => {
  for (const token of state.tokens) {
    if (token.map && token.level === 0 && (token.nesting === 1 || token.type === 'fence' || token.type === 'code_block' || token.type === 'hr' || token.type === 'math_block' || token.type === 'html_block')) {
      token.attrSet('data-source-line', String(token.map[0] + 1));
    } else if (token.map && token.type === 'list_item_open') token.attrSet('data-source-line', String(token.map[0] + 1));
  }
});

// A table column's alignment as the align attribute GitHub writes (markdown-it writes a style, which isn't allowed).
md.core.ruler.push('table_align', (state) => {
  for (const token of state.tokens) {
    if (token.type !== 'th_open' && token.type !== 'td_open') continue;
    const align = /text-align:(left|center|right)/.exec(token.attrGet('style') || '')?.[1];
    if (!align) continue;
    token.attrs = token.attrs.filter(([name]) => name !== 'style');
    token.attrSet('align', align);
  }
});

// Heading anchors, as GitHub makes them (#getting-started; the element's id has GitHub's user-content- prefix).
md.core.ruler.push('heading_ids', (state) => {
  const slugger = new GithubSlugger();
  state.tokens.forEach((token, i) => {
    if (token.type !== 'heading_open') return;
    const text = (state.tokens[i + 1]?.children || [])
      .filter((t) => t.type === 'text' || t.type === 'code_inline' || t.type === 'emoji')
      .map((t) => t.content)
      .join('');
    token.attrSet('id', `user-content-${slugger.slug(text)}`);
  });
});

const lineAttr = (token) => {
  const line = token.attrGet('data-source-line');
  return line ? ` data-source-line="${line}"` : '';
};

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const info = token.info.trim();
  const lang = info.split(/\s+/)[0].toLowerCase();
  if (lang === 'mermaid') return `<div class="mermaid-block"${lineAttr(token)}><pre class="mermaid-source">${escapeHtml(token.content)}</pre></div>\n`;
  if (lang === 'math') return `<div class="math-display"${lineAttr(token)} data-tex="${escapeHtml(token.content.trim())}"></div>\n`;
  return `<pre class="code-block"${lineAttr(token)}${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${highlight(token.content, lang)}</code></pre>\n`;
};
md.renderer.rules.code_block = (tokens, idx) => `<pre class="code-block"${lineAttr(tokens[idx])}><code>${escapeHtml(tokens[idx].content)}</code></pre>\n`;
md.renderer.rules.math_inline = (tokens, idx) => `<span class="math-inline" data-tex="${escapeHtml(tokens[idx].content)}"></span>`;
md.renderer.rules.math_block = (tokens, idx) => `<div class="math-display"${lineAttr(tokens[idx])} data-tex="${escapeHtml(tokens[idx].content)}"></div>\n`;

// --- sanitizing ----------------------------------------------------------------------------------------------------

const PURIFY = {
  USE_PROFILES: { html: true, svg: true },
  ADD_TAGS: ['input'],
  FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'frameset', 'object', 'embed', 'link', 'meta', 'base', 'video', 'audio', 'source', 'track', 'dialog', 'template', 'foreignObject'],
  FORBID_ATTR: ['style', 'srcset', 'action', 'formaction', 'background', 'ping', 'autofocus'],
};
DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  // Only the checkboxes of task lists, which can't be ticked.
  if (data.tagName === 'input' && node.getAttribute?.('type') !== 'checkbox') node.remove();
});
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'INPUT') node.setAttribute('disabled', '');
  if (node.tagName === 'A') node.removeAttribute('target');
});

/**
 * Inline event handlers (onerror=…) taken out of the HTML's tags before it is parsed. The page's CSP would block them
 * and DOMPurify removes them, but the browser reports each one it meets while parsing, even in an inert document.
 */
const withoutHandlers = (html) => html.replace(/<[a-zA-Z][^>]*>/g, (tag) => tag.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''));

/** Front matter (--- yaml --- at the top) shows as a YAML block, on the same lines. */
function withFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return m ? text.replace(m[0], () => `\`\`\`yaml\n${m[1]}\n\`\`\`${m[2]}`) : text;
}

/**
 * The preview's HTML for a Markdown text, sanitized: { html, mermaid: number of diagrams, math: number of formulas }.
 * `diagram`: the whole text is one Mermaid diagram (a .mmd file).
 */
export function renderMarkdown(text, { diagram = false } = {}) {
  const source = diagram ? `\`\`\`\`mermaid\n${text}\n\`\`\`\`` : withFrontMatter(text);
  const html = DOMPurify.sanitize(withoutHandlers(md.render(source, {})), PURIFY);
  return { html, mermaid: (html.match(/class="mermaid-block"/g) || []).length, math: (html.match(/data-tex=/g) || []).length };
}
