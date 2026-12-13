// Drawings end to end: a .excalidraw file opens in the drawing editor (Excalidraw with Excaliboard's system-design
// figures) and opening it writes nothing; an edit is saved 2 seconds later (the tab shows it until then), ⌘S at once,
// closing the tab saves a pending edit; a change on disk shows in the drawing; New Drawing creates one in the folder;
// a file that can't be read safely opens read-only and is never written. Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launch, mod, sleep } from './lib.mjs';

const element = (id, x, y) => ({
  id,
  type: 'rectangle',
  x,
  y,
  width: 160,
  height: 90,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: 1,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: null,
  updated: 1,
  link: null,
  locked: false,
});
const scene = (elements) => `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://excalidraw.com', elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} }, null, 2)}\n`;
const PLAN = scene([element('box-1', 100, 100)]);

const lh = await launch({ git: true, files: { 'plan.excalidraw': PLAN, 'broken.excalidraw': '{"type":"excalidraw","elements":"nope"}\n' } });
const { app, page, step, waitFor, file, openFromExplorer, workspace } = lh;
const read = (name) => fs.readFileSync(file(name), 'utf8');
const elementsOf = (name) => JSON.parse(read(name)).elements.filter((e) => !e.isDeleted);
const tabDirty = () => page.evaluate(() => document.querySelector('.tab.active')?.classList.contains('dirty'));

/**
 * Draws a rectangle with the mouse, from (dx, dy) of the canvas's centre (away from Excalidraw's panels: the shape's
 * properties on the left, the toolbar at the top, the zoom and help at the foot).
 */
async function drawRectangle(dx, dy) {
  const box = await page.locator('.excaliboard-view .excalidraw__canvas.interactive').boundingBox();
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(cx + box.width / 2 - 140, box.y + 130); // empty canvas: it takes the keyboard
  await page.keyboard.press('r');
  await page.mouse.move(cx + dx, cy + dy);
  await page.mouse.down();
  await page.mouse.move(cx + dx + 110, cy + dy + 60, { steps: 6 });
  await page.mouse.up();
}

console.log('Longhand drawings');

await step('a .excalidraw file opens in the drawing editor; opening it writes nothing', async () => {
  await openFromExplorer('plan.excalidraw');
  await waitFor(() => page.$('.excaliboard-view .excalidraw__canvas.interactive'), 'the drawing editor', 30000);
  await sleep(2500);
  assert.equal(read('plan.excalidraw'), PLAN, 'the file is as it was');
  assert.equal(await tabDirty(), false);
});

await step("the toolbar has Excaliboard's system-design figures", async () => {
  await page.click('.excaliboard-view .excaliboard-more-figures button');
  await waitFor(() => page.$('.excaliboard-more-figures__menu'), 'the figures menu');
  const names = await page.$$eval('.excaliboard-more-figures__menu .dropdown-menu-item__text', (els) => els.map((e) => e.textContent));
  for (const name of ['Database', 'Queue', 'Topic', 'LLM', 'Agent']) assert.ok(names.includes(name), `missing ${name} in ${names}`);
  await page.keyboard.press('Escape');
});

await step('an edit is saved 2 seconds later; the tab shows it until then', async () => {
  await drawRectangle(-170, -120);
  await waitFor(tabDirty, 'the tab shows the edit');
  await waitFor(() => elementsOf('plan.excalidraw').length === 2, 'saved', 8000);
  await waitFor(async () => !(await tabDirty()), 'the tab is clean');
  assert.equal(JSON.parse(read('plan.excalidraw')).type, 'excalidraw');
});

await step(`${mod}+S saves at once`, async () => {
  await drawRectangle(10, -120);
  await page.keyboard.press(`${mod}+s`);
  await waitFor(() => elementsOf('plan.excalidraw').length === 3, 'saved before the 2 seconds', 1500);
});

await step('a change on disk shows in the drawing', async () => {
  const fromDisk = JSON.parse(read('plan.excalidraw'));
  fromDisk.elements.push(element('from-disk', 600, 100));
  fs.writeFileSync(file('plan.excalidraw'), `${JSON.stringify(fromDisk, null, 2)}\n`);
  await sleep(1500); // the folder watcher
  await drawRectangle(-170, 40);
  await waitFor(() => elementsOf('plan.excalidraw').length === 5, 'saved with the change from disk', 8000);
  assert.ok(elementsOf('plan.excalidraw').some((e) => e.id === 'from-disk'), 'the element from disk is kept');
});

await step('closing the tab saves a pending edit', async () => {
  await drawRectangle(10, 40);
  await page.keyboard.press(`${mod}+w`);
  await waitFor(async () => !(await page.$('.excaliboard-view')), 'closed');
  await waitFor(() => elementsOf('plan.excalidraw').length === 6, 'saved on close', 4000);
});

await step('New Drawing creates a .excalidraw file in the folder and opens it', async () => {
  await page.keyboard.press(`${mod}+Shift+p`);
  await page.fill('.search-palette .quick-input-box', 'new drawing');
  await waitFor(async () => ((await page.$$eval('.search-palette .quick-input-item .quick-input-label', (els) => els.map((e) => e.textContent)))[0] || '').startsWith('File: New Drawing'), 'the command');
  await page.keyboard.press('Enter');
  await waitFor(async () => /^Drawing \d{4}-\d{2}-\d{2} \d{4}\.excalidraw$/.test((await page.textContent('.tab.active .tab-label')) || ''), 'the new drawing');
  const name = await page.textContent('.tab.active .tab-label');
  assert.deepEqual(JSON.parse(read(name)).elements, []);
  assert.ok(fs.existsSync(`${workspace}/${name}`));
  await waitFor(() => page.$('.excaliboard-view .excalidraw__canvas.interactive'), 'its editor', 30000);
});

await step("the explorer's menu: New Drawing… asks for the name and opens the drawing", async () => {
  // The menu is native: its answer comes from here, and the items it was given are kept to check.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('menu:context');
    ipcMain.handle('menu:context', (_e, items) => {
      globalThis.contextItems = items.map((i) => i.label).filter(Boolean);
      return 'newDrawing';
    });
  });
  await page.click(`#explorer-tree .tree-row[data-path="${file('src')}"]`, { button: 'right' });
  await waitFor(() => page.$('#explorer-tree .tree-input'), 'the name box');
  assert.ok((await app.evaluate(() => globalThis.contextItems)).includes('New Drawing...'));
  assert.equal(await page.inputValue('#explorer-tree .tree-input'), 'Untitled.excalidraw');
  assert.equal(await page.evaluate(() => window.getSelection().toString() || document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)), 'Untitled', 'the name is selected, not its extension');
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type('flows'); // the extension is added
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'flows.excalidraw', 'the drawing opened');
  await waitFor(() => page.$('.excaliboard-view .excalidraw__canvas.interactive'), 'its editor', 30000);
  const scene = JSON.parse(read('src/flows.excalidraw'));
  assert.equal(scene.type, 'excalidraw');
  assert.deepEqual(scene.elements, []);
});

await step("a file the editor can't read safely opens read-only and is never written", async () => {
  const before = read('broken.excalidraw');
  await openFromExplorer('broken.excalidraw');
  await waitFor(() => page.$('.excaliboard-view .excaliboard-error'), 'the read-only panel');
  assert.match(await page.textContent('.excaliboard-error'), /has not been changed/);
  await sleep(2500);
  assert.equal(read('broken.excalidraw'), before);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

console.log(`${lh.passed} checks passed.`);
await lh.close();
lh.cleanup();
