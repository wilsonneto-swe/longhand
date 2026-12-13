// The ⌘K search end to end: one palette for files (fuzzy), symbols (of the file in front and of
// the folder, from the language servers), text in the folder's files (case, whole word, regular
// expressions) and commands; the mode chips and prefixes; the Outline and the breadcrumb.
// Part of `npm test`.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { launch, mod } from './lib.mjs';

const lh = await launch({ git: true, files: { 'docs/guide.md': '# Guide\n\nCall isWord() to check a word.\n' } });
const { page, call, step, waitFor, workspace } = lh;
const items = () => page.$$eval('.search-palette .quick-input-item', (els) => els.map((e) => `${e.querySelector('.quick-input-label').textContent}${e.querySelector('.quick-input-description') ? ` · ${e.querySelector('.quick-input-description').textContent}` : ''}`));
const groups = () => page.$$eval('.search-palette .quick-input-group', (els) => els.map((e) => e.firstChild.textContent));
const activeMode = () => page.getAttribute('.search-palette .search-mode.active', 'data-mode');
const isOpen = () => page.isVisible('.search-palette');
const type = async (text) => {
  await page.fill('.search-palette .quick-input-box', text);
};
const cursor = async () => (await call('get_state')).activeFile?.selection;

console.log('Longhand search');

await step(`${mod}+K opens the palette (also from the title bar); Esc closes it`, async () => {
  await page.keyboard.press(`${mod}+k`);
  await waitFor(isOpen, 'the palette');
  assert.equal(await activeMode(), 'all');
  await page.keyboard.press('Escape');
  await waitFor(async () => !(await isOpen()), 'closed');
  await page.click('#search-pill');
  await waitFor(isOpen, 'opened from the pill');
  await page.keyboard.press('Escape');
});

await step('files: fuzzy names and paths; Enter opens the file', async () => {
  await page.keyboard.press(`${mod}+p`);
  await waitFor(isOpen, 'the palette');
  assert.equal(await activeMode(), 'files');
  await type('pkgjs');
  await waitFor(async () => (await items())[0] === 'package.json', 'package.json first');
  await type('utstr');
  await waitFor(async () => (await items())[0] === 'strings.ts · src/utils', 'a nested file');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'strings.ts', 'opened');
  assert.equal(await isOpen(), false);
});

await step('symbols of the file in front (@, or ⇧⌘O), from its language server', async () => {
  await call('open_file', { path: path.join(workspace, 'app.ts') });
  await page.keyboard.press(`${mod}+Shift+o`);
  await waitFor(isOpen, 'the palette');
  assert.equal(await activeMode(), 'symbols');
  await waitFor(async () => (await items()).some((i) => i.startsWith('UserStore')), 'the symbols of app.ts', 30000);
  await type('@load');
  await waitFor(async () => (await items())[0]?.startsWith('load · app.ts:16'), 'load()');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await cursor())?.startLine === 16, 'at line 16');
});

await step('symbols of the whole folder (#), across files', async () => {
  await page.keyboard.press(`${mod}+t`);
  await waitFor(isOpen, 'the palette');
  await type('#shou');
  await waitFor(async () => (await items()).some((i) => i.startsWith('shout · strings.ts:1')), 'a symbol of another file', 30000);
  await page.keyboard.press('Escape');
});

await step('text in the files (/ or ⇧⌘F): case, whole word and regular expressions', async () => {
  await page.keyboard.press(`${mod}+Shift+f`);
  await waitFor(isOpen, 'the palette');
  assert.equal(await activeMode(), 'text');
  await type('isword(');
  await waitFor(async () => (await items()).length === 3, 'three matches');
  assert.deepEqual(await items(), [
    'Call isWord() to check a word. · docs/guide.md:3',
    'export function isWord(value) { · util.js:4',
    'console.log(isWord("hello"), sum(1, 2, 3), null, undefined, true); · util.js:10',
  ]);
  await page.click('.search-palette .search-option[data-option="caseSensitive"]');
  await waitFor(async () => (await page.textContent('.search-palette .quick-input-list')).includes('No text matches'), 'no exact-case match');
  await page.click('.search-palette .search-option[data-option="caseSensitive"]');
  await page.click('.search-palette .search-option[data-option="regex"]');
  await type('PATTERN\\.\\w+');
  await waitFor(async () => (await items()).length === 1, 'the regular expression');
  assert.match((await items())[0], /PATTERN\.test\(value\).*util\.js:5/);
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'util.js' && (await cursor())?.startLine === 5, 'util.js at line 5');
  await page.keyboard.press(`${mod}+Shift+f`);
  await waitFor(isOpen, 'the palette');
  await page.click('.search-palette .search-option[data-option="regex"]');
  await page.keyboard.press('Escape');
});

await step('commands (>): with their shortcuts; Enter runs one', async () => {
  const visible = await page.isVisible('#panel');
  await page.keyboard.press(`${mod}+Shift+p`);
  await waitFor(isOpen, 'the palette');
  assert.equal(await activeMode(), 'commands');
  await type('toggle panel');
  await waitFor(async () => (await items())[0]?.startsWith('View: Toggle Panel'), 'the command');
  assert.match(await page.textContent('.search-palette .quick-input-item.selected .quick-input-key'), /J$/);
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.isVisible('#panel')) !== visible, 'the panel toggled');
});

await step('everything at once, grouped; Tab moves between kinds', async () => {
  await page.keyboard.press(`${mod}+k`);
  await waitFor(isOpen, 'the palette');
  await type('store');
  await waitFor(async () => (await groups()).join() === 'Symbols,Text', 'symbols and text');
  await page.keyboard.press('Tab');
  assert.equal(await activeMode(), 'files');
  await page.keyboard.press('Tab');
  assert.equal(await activeMode(), 'symbols');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await activeMode(), 'all');
  await page.keyboard.press('Escape');
});

await step('the Outline lists the symbols of the file; the breadcrumb follows the cursor', async () => {
  await call('open_file', { path: path.join(workspace, 'app.ts'), line: 13 });
  await page.click('#activity-explorer').catch(() => {});
  if (!(await page.isVisible('#explorer'))) await page.click('#activity-explorer');
  await waitFor(async () => (await page.$$eval('#outline .outline-row .outline-name', (els) => els.map((e) => e.textContent))).includes('UserStore'), 'the outline', 30000);
  await waitFor(async () => /app\.ts.*ƒ\s*add/.test(await page.textContent('#breadcrumb')), 'the breadcrumb at add()');
  assert.equal(await page.textContent('#outline .outline-row.current .outline-name'), 'add');
  await page.click('#outline .outline-row:has(.outline-name:text-is("load"))');
  await waitFor(async () => (await cursor())?.startLine === 16, 'went to load()');
  await waitFor(async () => /ƒ\s*load/.test(await page.textContent('#breadcrumb')), 'the breadcrumb at load()');
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
lh.cleanup();
console.log(`\n${lh.passed} checks passed.`);
