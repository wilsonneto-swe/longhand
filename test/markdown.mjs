// Markdown and Mermaid end to end: a .md file opens in the preview, rendered as GitHub renders a README (tables with
// their alignment, task lists, alerts, footnotes, emoji, math, front matter, code highlighted like the editor); the
// view mode chosen is remembered for the next file; Split scrolls together and a double-click goes to the source;
// pictures from the folder and links; Mermaid diagrams (rendered, an error shown over the last version that rendered,
// the viewer); a .mmd file as its diagram; the outline of the headings; and nothing unsafe in the HTML.
// Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, mod, appDir } from './lib.mjs';

const FENCE = '```';
const NOTES = [
  '---',
  'title: Notes',
  '---',
  '',
  '# Bookshelf notes :books:',
  '',
  'A shelf of **books**, with ~~typos~~. See the [guide](GUIDE.md), [the site](https://example.com/shelf) or [tasks](#tasks).',
  '',
  '<img src="docs/logo.png" width="48" alt="logo">',
  '',
  '> [!TIP]',
  '> Press <kbd>⇧</kbd><kbd>⌘</kbd><kbd>V</kbd>.',
  '',
  '## Tasks',
  '',
  '- [x] Read *Dune*',
  '- [ ] Shelve *Hyperion*[^1]',
  '',
  '| Title | Year |',
  '| :---- | ---: |',
  '| Dune | 1965 |',
  '',
  '## Code',
  '',
  `${FENCE}ts`,
  'export const shelf: string[] = [];',
  FENCE,
  '',
  '## A diagram',
  '',
  `${FENCE}mermaid`,
  'sequenceDiagram',
  '  participant U as Reader',
  '  participant S as Shelf',
  '  U->>S: add(book)',
  '  S-->>U: book',
  FENCE,
  '',
  ...Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long section, to scroll.\n`),
  '## Math',
  '',
  'The mean is $\\bar{x} = \\frac{1}{n}\\sum_i x_i$, and $5 and $10 stay money.',
  '',
  '$$',
  "e^{i\\pi} + 1 = 0",
  '$$',
  '',
  '[^1]: After the move.',
  '',
].join('\n');

const lh = await launch({
  git: true,
  files: {
    'NOTES.md': NOTES,
    'GUIDE.md': '# Guide\n\nAnother page.\n',
    'flow.mmd': 'flowchart LR\n  A[Write by hand] --> B{Tests pass?}\n  B -- yes --> C[Ship it]\n',
  },
});
const { app, page, call, step, waitFor, workspace, file, openFromExplorer } = lh;
fs.mkdirSync(file('docs'), { recursive: true });
fs.copyFileSync(path.join(appDir, 'build', 'icon.png'), file('docs', 'logo.png'));

const preview = (selector = '') => `#markdown-preview .markdown-body ${selector}`;
const mode = () => page.evaluate(() => [...document.querySelectorAll('#markdown-mode button')].find((b) => b.classList.contains('active'))?.dataset.mode || null);
const activeTab = () => page.textContent('.tab.active .tab-label');
await app.evaluate(({ shell }) => {
  globalThis.openedLinks = [];
  shell.openExternal = async (url) => globalThis.openedLinks.push(url);
});

console.log('Longhand Markdown and Mermaid');

await step('a Markdown file opens in the preview, rendered as GitHub renders it', async () => {
  await openFromExplorer('NOTES.md');
  await waitFor(async () => (await mode()) === 'preview' && (await page.isVisible('#markdown-preview')), 'the preview');
  assert.ok(await page.evaluate(() => document.getElementById('editor-split').classList.contains('markdown-preview-only')), 'the editor steps aside');
  await waitFor(() => page.$(preview('table')), 'rendered');
  const doc = await page.evaluate(() => {
    const body = document.querySelector('#markdown-preview .markdown-body');
    const boxes = [...body.querySelectorAll('.task-list-item-checkbox')];
    return {
      h1: body.querySelector('h1').textContent,
      anchor: body.querySelector('h2').id,
      alert: body.querySelector('.markdown-alert-tip .markdown-alert-title')?.textContent,
      kbd: body.querySelectorAll('kbd').length,
      tasks: boxes.map((b) => `${b.checked}/${b.disabled}`),
      align: body.querySelector('th:last-child').getAttribute('align'),
      footnote: !!body.querySelector('.footnotes'),
      yaml: body.querySelector('pre[data-lang="yaml"]')?.textContent.trim(),
      code: body.querySelectorAll('pre[data-lang="ts"] span').length,
      math: body.querySelectorAll('.katex').length,
      money: body.textContent.includes('$5 and $10'),
      del: body.querySelector('s, del')?.textContent,
    };
  });
  assert.equal(doc.h1, 'Bookshelf notes 📚');
  assert.equal(doc.anchor, 'user-content-tasks');
  assert.equal(doc.alert, 'Tip');
  assert.equal(doc.kbd, 3);
  assert.deepEqual(doc.tasks, ['true/true', 'false/true']);
  assert.equal(doc.align, 'right');
  assert.ok(doc.footnote, 'footnotes');
  assert.equal(doc.yaml, 'title: Notes');
  assert.ok(doc.code > 2, 'code highlighted with the editor colours');
  assert.equal(doc.math, 2, 'inline and display math');
  assert.ok(doc.money, 'dollar amounts are not math');
  assert.equal(doc.del, 'typos');
});

await step('pictures come from the folder; links open files in Longhand, web links in the browser, anchors in place', async () => {
  await waitFor(async () => /^data:image\/png;base64,/.test((await page.getAttribute(preview('img'), 'src')) || ''), 'the picture');
  await page.click(preview('a[href="https://example.com/shelf"]'));
  await waitFor(() => app.evaluate(() => globalThis.openedLinks.includes('https://example.com/shelf')), 'the web link in the browser');
  await page.click(preview('a[href="#tasks"]'));
  await waitFor(() => page.evaluate(() => document.getElementById('markdown-preview').scrollTop > 0), 'scrolled to the anchor');
  await page.click(preview('a[href="GUIDE.md"]'));
  await waitFor(async () => (await activeTab()) === 'GUIDE.md', 'GUIDE.md opened');
  await waitFor(async () => (await page.textContent(preview('h1'))) === 'Guide', 'its preview');
  await page.click('.tab:has-text("NOTES.md")');
  await waitFor(async () => (await activeTab()) === 'NOTES.md', 'back to NOTES.md');
});

await step('a Mermaid diagram renders in the design; an error shows over the last version that rendered; the viewer', async () => {
  await waitFor(() => page.$(preview('.mermaid-block .mermaid-diagram svg')), 'the diagram', 30000);
  await page.click('#markdown-mode button[data-mode="split"]');
  await waitFor(async () => (await mode()) === 'split', 'split');
  await call('edit_file', { path: file('NOTES.md'), edits: [{ old_text: '  S-->>U: book', new_text: '  S-->>U: book\n  S ->> ->> oops' }] });
  await waitFor(() => page.$(preview('.mermaid-block .mermaid-error')), 'the error', 15000);
  assert.match(await page.textContent(preview('.mermaid-error')), /Mermaid: .*(Parse error|error)/i);
  assert.ok(await page.$(preview('.mermaid-diagram.stale svg')), 'the last version that rendered, dimmed');
  await call('edit_file', { path: file('NOTES.md'), edits: [{ old_text: '\n  S ->> ->> oops', new_text: '' }] });
  await waitFor(async () => !(await page.$(preview('.mermaid-error'))) && !!(await page.$(preview('.mermaid-diagram:not(.stale) svg'))), 'fixed');
  await page.click(preview('.mermaid-tools .codicon-screen-full'));
  await waitFor(() => page.$('.mermaid-viewer .mermaid-viewer-canvas svg'), 'the viewer');
  await page.click('.mermaid-viewer .codicon-zoom-in');
  assert.match(await page.textContent('.mermaid-viewer-zoom'), /^\d+%$/);
  await page.keyboard.press('Escape');
  await waitFor(async () => !(await page.$('.mermaid-viewer')), 'closed');
});

await step('Split scrolls the editor and the preview together; a double-click goes to the source line', async () => {
  await page.evaluate(() => {
    const scroller = document.querySelector('#editor-container .cm-scroller');
    scroller.scrollTop = scroller.scrollHeight;
  });
  await waitFor(() => page.evaluate(() => document.getElementById('markdown-preview').scrollTop > 200), 'the preview follows the editor');
  await page.dblclick(preview('h2:has-text("Math")'));
  const line = NOTES.split('\n').indexOf('## Math') + 1;
  await waitFor(async () => (await call('get_state')).activeFile?.selection?.startLine === line, `the cursor on line ${line}`);
});

await step('the mode chosen is remembered for the next file; ⇧⌘V switches between source and preview', async () => {
  fs.writeFileSync(file('LATER.md'), '# Later\n');
  await call('open_file', { path: file('LATER.md') });
  await waitFor(async () => (await activeTab()) === 'LATER.md', 'LATER.md');
  await waitFor(async () => (await mode()) === 'split', 'opens in Split, the mode last chosen');
  await page.keyboard.press(`${mod}+Shift+V`);
  await waitFor(async () => (await mode()) === 'source' && !(await page.isVisible('#markdown-preview')), 'the source');
  await page.keyboard.press(`${mod}+Shift+V`);
  await waitFor(async () => (await mode()) === 'preview', 'the preview');
  assert.equal(await page.evaluate(() => localStorage.getItem('longhand.markdown.viewMode')), 'preview');
});

await step('a .mmd file shows as its diagram', async () => {
  await call('open_file', { path: file('flow.mmd') });
  await waitFor(() => page.$(preview('.mermaid-diagram svg')), 'the diagram', 30000);
  assert.ok(await page.evaluate(() => document.querySelector('#markdown-preview .markdown-body').classList.contains('diagram-only')));
});

await step("the outline lists a Markdown file's headings; one shows its place in the preview", async () => {
  await page.click('.tab:has-text("NOTES.md")');
  await waitFor(async () => (await page.$$eval('#outline-list .outline-row', (rows) => rows.map((r) => r.textContent))).some((t) => t.includes('Math')), 'headings in the outline');
  const names = await page.$$eval('#outline-list .outline-row .symbol-glyph', (els) => els.map((e) => e.textContent));
  assert.ok(names.every((g) => g === '#'), 'heading glyphs');
  await page.click('#markdown-mode button[data-mode="preview"]');
  await page.evaluate(() => (document.getElementById('markdown-preview').scrollTop = 0));
  await page.click('#outline-list .outline-row:has-text("Math")');
  await waitFor(() => page.evaluate(() => document.getElementById('markdown-preview').scrollTop > 200), 'the preview at the heading');
});

await step('the HTML of a file is sanitized: no scripts, handlers, styles, frames or javascript: links', async () => {
  fs.writeFileSync(
    file('EVIL.md'),
    '# Evil\n\n<script>window.pwned = 1</script>\n\n<img src="x" onerror="window.pwned = 2">\n\n<iframe src="https://example.com"></iframe>\n\n<a href="javascript:window.pwned = 3">click</a>\n\n<p style="position:fixed;inset:0">styled</p>\n\n<svg><script>window.pwned = 4</script></svg>\n'
  );
  await call('open_file', { path: file('EVIL.md') });
  await waitFor(async () => (await page.textContent(preview('h1'))) === 'Evil', 'rendered');
  await page.click(preview('a:has-text("click")'));
  const result = await page.evaluate(() => {
    const body = document.querySelector('#markdown-preview .markdown-body');
    return {
      pwned: window.pwned ?? null,
      scripts: body.querySelectorAll('script').length,
      frames: body.querySelectorAll('iframe').length,
      handlers: [...body.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).length,
      styles: body.querySelectorAll('[style]').length,
      href: body.querySelector('a')?.getAttribute('href') ?? null,
    };
  });
  assert.deepEqual(result, { pwned: null, scripts: 0, frames: 0, handlers: 0, styles: 0, href: null });
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

console.log(`${lh.passed} checks passed.`);
await lh.close();
lh.cleanup();
