// End-to-end smoke test: launches the real Electron app on a copy of the
// sample project and drives it with Playwright (keyboard shortcuts, explorer,
// editor, terminal, Run Without Debugging). Part of `npm test`, with languages.mjs,
// debug.mjs and agents.mjs. Screenshots go to test-results/.
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { emulateFocus } from './lib.mjs';

const appDir = path.resolve(import.meta.dirname, '..');
const resultsDir = path.join(appDir, 'test-results');
fs.mkdirSync(resultsDir, { recursive: true });

// Work on a temporary copy so the test can edit and save files.
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-ws-'));
fs.cpSync(path.join(appDir, 'test', 'fixtures', 'sample-project'), workspace, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-profile-'));
// Claude Code's IDE lock files go to a temporary folder, never the user's ~/.claude/ide.
const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-claude-'));
const toolsDir = process.env.LONGHAND_TOOLS_DIR || path.join(os.homedir(), '.cache', 'longhand-test-tools');

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const errors = [];
let passed = 0;

const app = await electron.launch({
  executablePath: electronPath,
  args: [appDir, workspace],
  env: { ...process.env, LONGHAND_USER_DATA: userData, CLAUDE_CONFIG_DIR: claudeDir, LONGHAND_TOOLS_DIR: toolsDir, LONGHAND_NO_FOCUS: '1' },
});
const page = await app.firstWindow();
await emulateFocus(page);
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.log(`  ✗ ${name}`);
    await page.screenshot({ path: path.join(resultsDir, 'failure.png') }).catch(() => {});
    console.error(err);
    await app.close();
    process.exit(1);
  }
}

const isVisible = (selector) => page.evaluate((s) => !!document.querySelector(s)?.checkVisibility(), selector);
const tokenColor = (text) =>
  page.evaluate((t) => {
    const span = [...document.querySelectorAll('.cm-content span')].find((s) => s.textContent === t);
    return span ? getComputedStyle(span).color : null;
  }, text);
const terminalText = () => page.evaluate(() => document.querySelector('.terminal-instance:not(.hidden)')?.screenText?.() || '');
async function waitFor(fn, message, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out: ${message}`);
}
const openFromExplorer = async (name) => {
  await page.click(`.tree-row[data-path$="${path.sep}${name}"]`);
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === name, `tab ${name} active`);
};

// The syntax colours of design/DESIGN.md.
const COLORS = {
  keyword: 'rgb(195, 166, 255)', // lavender #C3A6FF
  control: 'rgb(195, 166, 255)', // lavender too
  string: 'rgb(242, 183, 126)', // peach #F2B77E
  comment: 'rgb(138, 144, 160)', // muted #8A90A0, italic
  func: 'rgb(125, 166, 255)', // blue #7DA6FF
  type: 'rgb(111, 214, 194)', // teal #6FD6C2
  number: 'rgb(242, 183, 126)', // peach
};

console.log('Longhand smoke test');
await page.waitForSelector('body.ready', { timeout: 15000 });

await step('opens the folder passed on the command line in the explorer', async () => {
  assert.equal(await page.textContent('#explorer-folder-name'), path.basename(workspace));
  const names = await page.$$eval('#explorer-tree .tree-row .tree-label', (els) => els.map((e) => e.textContent));
  assert.deepEqual(names, ['src', 'app.ts', 'hello.py', 'package.json', 'Program.cs', 'README.md', 'util.js']);
  assert.ok(await isVisible('#watermark'), 'watermark shown with no editors');
});

await step('expands folders lazily', async () => {
  await page.click(`.tree-row[data-path$="${path.sep}src"]`);
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}models.py"]`);
  await page.click(`.tree-row[data-path$="${path.sep}utils"]`);
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}strings.ts"]`);
});

await step('opens Python with line numbers and syntax highlighting', async () => {
  await openFromExplorer('hello.py');
  const lineNumbers = await page.$$eval('.cm-lineNumbers .cm-gutterElement', (els) => els.map((e) => e.textContent).filter(Boolean));
  assert.ok(lineNumbers.includes('1') && lineNumbers.includes('26'), `line numbers: ${lineNumbers.slice(0, 5)}...`);
  assert.equal(await tokenColor('def'), COLORS.keyword, 'def');
  assert.equal(await tokenColor('import'), COLORS.control, 'import');
  assert.equal(await tokenColor('"USER"'), COLORS.string, 'string');
  assert.equal(await tokenColor('# Build the greeting'), COLORS.comment, 'comment');
  assert.equal(await tokenColor('greet'), COLORS.func, 'function name');
  assert.equal(await tokenColor('3.14'), COLORS.number, 'number');
  // Then the language server's state (its name while it starts).
  assert.match(await page.textContent('#statusbar-right'), /^Ln 1, Col 1Spaces: 4UTF-8LFPython/);
  await page.screenshot({ path: path.join(resultsDir, 'python.png') });
});

await step('highlights C#', async () => {
  await openFromExplorer('Program.cs');
  assert.equal(await tokenColor('class'), COLORS.keyword, 'class');
  assert.equal(await tokenColor('Console'), COLORS.type, 'Console as type');
  assert.equal(await tokenColor('WriteLine'), COLORS.func, 'WriteLine as method');
  assert.equal(await tokenColor('"hello"'), COLORS.string, 'string');
  assert.equal(await tokenColor('// 42'), COLORS.comment, 'comment');
  assert.match(await page.textContent('#statusbar-right'), /C#/);
  await page.screenshot({ path: path.join(resultsDir, 'csharp.png') });
});

await step('highlights TypeScript and JavaScript', async () => {
  await openFromExplorer('app.ts');
  assert.equal(await tokenColor('interface'), COLORS.keyword, 'interface');
  assert.equal(await tokenColor('string'), COLORS.type, 'string type');
  assert.equal(await tokenColor('await'), COLORS.keyword, 'await');
  assert.equal(await tokenColor('return'), COLORS.control, 'return');
  assert.match(await page.textContent('#statusbar-right'), /Spaces: 2.*TypeScript/);
  await openFromExplorer('util.js');
  assert.equal(await tokenColor('function'), COLORS.keyword, 'function');
  assert.equal(await tokenColor('isWord'), COLORS.func, 'function name');
  assert.equal(await tokenColor('// Utility helpers'), COLORS.comment, 'comment');
  assert.match(await page.textContent('#statusbar-right'), /JavaScript/);
});

await step('completes from the TypeScript language server while typing', async () => {
  // The status bar shows when the file's language server is ready.
  await waitFor(() => page.$('.statusbar-item.lsp-status.ready'), 'TypeScript language server ready', 30000);
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type('\nconsole.lo');
  await waitFor(() => page.$('.cm-tooltip-autocomplete'), 'completion popup', 30000);
  const labels = await page.$$eval('.cm-tooltip-autocomplete .cm-completionLabel', (els) => els.map((e) => e.textContent));
  assert.ok(labels.includes('log'), `completions: ${labels}`);
  await page.keyboard.press('Escape');
  await waitFor(async () => !(await page.$('.cm-tooltip-autocomplete')), 'popup closed');
});

await step('marks the tab dirty and saves with Cmd/Ctrl+S', async () => {
  assert.ok(await page.$('.tab.active.dirty'), 'tab is dirty');
  await page.keyboard.press(`${mod}+s`);
  await waitFor(async () => !(await page.$('.tab.active.dirty')), 'tab clean after save');
  assert.match(fs.readFileSync(path.join(workspace, 'util.js'), 'utf8'), /console\.lo$/);
});

await step(`toggles the side bar with ${mod}+B`, async () => {
  assert.ok(await isVisible('#sidebar'));
  await page.keyboard.press(`${mod}+b`);
  assert.equal(await isVisible('#sidebar'), false);
  await page.keyboard.press(`${mod}+b`);
  assert.ok(await isVisible('#sidebar'));
});

await step('toggles the terminal with Ctrl+` and runs a command', async () => {
  assert.equal(await isVisible('#panel'), false);
  await page.keyboard.press('Control+Backquote');
  assert.ok(await isVisible('#panel'), 'panel visible');
  await page.waitForSelector('.terminal-instance .xterm');
  await waitFor(async () => (await terminalText()).trim().length > 0, 'shell prompt');
  await page.keyboard.type('echo longhand-$((40+2))\r');
  await waitFor(async () => (await terminalText()).includes('longhand-42'), 'command output in terminal');
  // A terminal's usual spacing (rows touch, for full-screen programs), drawn with WebGL when there is a GPU.
  const screen = await page.evaluate(() => {
    const el = document.querySelector('.terminal-instance:not(.hidden)');
    const rows = el.screenText().split('\n').length;
    return {
      row: el.querySelector('.xterm-screen').getBoundingClientRect().height / rows,
      canvas: !!el.querySelector('.xterm-screen canvas') && !el.querySelector('.xterm-rows'),
      webgl: !!document.createElement('canvas').getContext('webgl2'),
    };
  });
  assert.ok(screen.row > 13 && screen.row < 13 * 1.45, `row height ${screen.row}px for a 13px font`);
  if (screen.webgl) assert.ok(screen.canvas, 'drawn with WebGL');
  assert.ok(await page.evaluate(() => document.querySelector('#terminal-container').contains(document.activeElement)), 'terminal focused');
  await page.screenshot({ path: path.join(resultsDir, 'terminal.png') });
});

await step(`${mod}+B works while the terminal has focus`, async () => {
  await page.keyboard.press(`${mod}+b`);
  assert.equal(await isVisible('#sidebar'), false);
  await page.keyboard.press(`${mod}+b`);
  assert.ok(await isVisible('#sidebar'));
  assert.ok(!(await terminalText()).includes('^B'), 'shortcut not sent to shell');
});

await step('hides the terminal with Ctrl+` and returns focus to the editor', async () => {
  await page.keyboard.press('Control+Backquote');
  assert.equal(await isVisible('#panel'), false);
  assert.ok(await page.evaluate(() => document.querySelector('.cm-editor').contains(document.activeElement)), 'editor focused');
});

await step(`toggles the panel with ${mod}+J (terminal session survives)`, async () => {
  await page.keyboard.press(`${mod}+j`);
  assert.ok(await isVisible('#panel'));
  assert.ok((await terminalText()).includes('longhand-42'), 'same terminal session');
  await page.keyboard.press(`${mod}+j`);
  assert.equal(await isVisible('#panel'), false);
});

await step('creates a second terminal with Ctrl+Shift+`', async () => {
  await page.keyboard.press('Control+Shift+Backquote');
  await waitFor(async () => (await page.$$('.terminal-instance')).length === 2, 'two terminals');
  assert.ok(await isVisible('#terminal-select'), 'terminal picker visible');
  await page.keyboard.type('exit\r');
  await waitFor(async () => (await page.$$('.terminal-instance')).length === 1, 'exited terminal removed');
});

await step('shows the explorer with Shift+Cmd/Ctrl+E', async () => {
  await page.keyboard.press(`${mod}+b`);
  assert.equal(await isVisible('#sidebar'), false);
  await page.keyboard.press(`${mod}+Shift+e`);
  assert.ok(await isVisible('#sidebar'));
  assert.ok(await page.evaluate(() => document.activeElement.id === 'explorer-tree'), 'explorer focused');
});

await step('closes editors with Cmd/Ctrl+W', async () => {
  const before = (await page.$$('.tab')).length;
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+w`);
  assert.equal((await page.$$('.tab')).length, before - 1);
});

await step('reloads an open editor when the file changes on disk', async () => {
  await openFromExplorer('README.md');
  fs.appendFileSync(path.join(workspace, 'README.md'), 'Changed outside the editor.\n');
  await waitFor(async () => (await page.textContent('.cm-content')).includes('Changed outside the editor.'), 'reloaded content');
});

await step('shows new files created on disk in the explorer', async () => {
  fs.writeFileSync(path.join(workspace, 'new_module.py'), 'x = 1\n');
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}new_module.py"]`, { timeout: 5000 });
});

await step('creates a file inline from the explorer header', async () => {
  await page.click('#explorer-tree');
  await page.click('#explorer-section-header [data-action="newFile"]');
  await page.waitForSelector('.tree-input');
  await page.keyboard.type('created.py');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'created.py', 'new file opened');
  assert.ok(fs.existsSync(path.join(workspace, 'src', 'utils', 'created.py')) || fs.existsSync(path.join(workspace, 'created.py')));
});

await step('toggles line comments with Cmd/Ctrl+/ (exactly once)', async () => {
  await openFromExplorer('hello.py');
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+Home`);
  await page.keyboard.press(`${mod}+Slash`);
  assert.equal(await page.evaluate(() => document.querySelector('.cm-line').textContent), '# import os');
  await page.keyboard.press(`${mod}+Slash`);
  assert.equal(await page.evaluate(() => document.querySelector('.cm-line').textContent), 'import os');
});

await step('opens find with Cmd/Ctrl+F', async () => {
  await page.keyboard.press(`${mod}+f`);
  await page.waitForSelector('.cm-search');
  await page.keyboard.type('self');
  await page.screenshot({ path: path.join(resultsDir, 'find.png') });
  await page.keyboard.press('Escape');
  assert.equal(await page.$('.cm-search'), null);
});

const isWrapped = (p) => p.evaluate(() => !!document.querySelector('.editor-container .cm-lineWrapping'));

await step('long lines scroll behind an opaque gutter, and wrap with Alt+Z', async () => {
  // Indented with spaces, and with a tab and a space (a row of a block comment).
  const words = 'words of a line much longer than the editor is wide '.repeat(8);
  fs.writeFileSync(path.join(workspace, 'long.js'), `if (true) {\n    f('${words}');\n}\n\t/*\n\t * ${words}\n\t */\n`);
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}long.js"]`, { timeout: 5000 });
  await openFromExplorer('long.js');
  const overflow = () => page.$eval('.editor-container .cm-scroller', (el) => el.scrollWidth - el.clientWidth);
  assert.ok((await overflow()) > 0, 'the lines run off to the right');
  // An alpha below 1 would show the text through the line numbers.
  assert.match(await page.$eval('.editor-container .cm-gutters', (el) => getComputedStyle(el).backgroundColor), /^rgb\(/);

  // Where the text of each long line starts, row by row.
  const rowStarts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.editor-container .cm-line')]
        .filter((line) => line.textContent.includes('words of'))
        .map((line) => {
          const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          while (texts.nextNode() && !texts.currentNode.data.trim());
          const range = document.createRange();
          range.setStart(texts.currentNode, texts.currentNode.data.search(/\S/));
          range.setEndAfter(line.lastChild);
          const rows = new Map();
          for (const { top, left } of range.getClientRects()) rows.set(Math.round(top), Math.min(left, rows.get(Math.round(top)) ?? Infinity));
          return [...rows.values()];
        })
    );
  const before = await rowStarts();
  await page.keyboard.press('Alt+z');
  await waitFor(() => isWrapped(page), 'word wrap on');
  assert.equal(await overflow(), 0, 'nothing off to the right');
  const after = await rowStarts();
  assert.equal(after.length, 2);
  after.forEach((rows, i) => {
    assert.ok(rows.length > 2, `rows: ${rows}`);
    // The first row stays where it was; the next ones start under its text, not at the edge.
    assert.ok(rows.every((left) => Math.abs(left - before[i][0]) < 1), `unwrapped at ${before[i][0]}, rows at ${rows}`);
  });
  await page.screenshot({ path: path.join(resultsDir, 'word-wrap.png') });

  await openFromExplorer('hello.py');
  assert.ok(await isWrapped(page), 'on in the other tabs too');
  await page.keyboard.press('Alt+z');
  await waitFor(async () => !(await isWrapped(page)), 'word wrap off');
});

await step('Option+Z on a Mac: a shortcut, unless the keyboard types a Z with an accent or an ASCII symbol', async () => {
  // Whether the app takes the key (a key it leaves alone types its character).
  const takes = (key) => page.evaluate((k) => !document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'KeyZ', altKey: true, bubbles: true, cancelable: true })), key);
  assert.equal(await takes('ż'), false, 'Polish');
  assert.equal(await takes('<'), false, 'Lithuanian');
  assert.equal(await isWrapped(page), false);
  assert.equal(await takes('Ω'), true, 'most keyboards');
  assert.ok(await isWrapped(page));
  assert.equal(await takes('Ω'), true);
});

// --- Run Without Debugging (Ctrl+F5; F5 debugs, see debug.mjs) ---------------------

const runOutput = (text, timeout = 15000) => waitFor(async () => (await terminalText()).includes(text), `run output "${text}"`, timeout);
const writeConfig = (content, dir = workspace) =>
  fs.writeFileSync(path.join(dir, 'longhand.json'), typeof content === 'string' ? content : JSON.stringify(content));

await step('Ctrl+F5 saves and runs the current Python file in a "Run" terminal', async () => {
  await openFromExplorer('hello.py');
  await page.click('.cm-content');
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type('\nprint("edited-" + str(6 * 7))');
  assert.ok(await page.$('.tab.active.dirty'));
  await page.keyboard.press('Control+F5');
  await runOutput('edited-42');
  assert.ok(!(await page.$('.tab.active.dirty')), 'saved before running');
  const terminals = await page.$$eval('#terminal-select option', (os) => os.map((o) => o.textContent));
  assert.ok(terminals.some((t) => t.endsWith(': Run')), `terminals: ${terminals}`);
  assert.ok(await page.evaluate(() => document.querySelector('.cm-editor').contains(document.activeElement)), 'focus stays in the editor');
});

await step('Ctrl+F5 runs JavaScript and TypeScript files with node', async () => {
  await openFromExplorer('util.js');
  await page.keyboard.press('Control+F5');
  await runOutput('true 6 null undefined true');
  await openFromExplorer('app.ts');
  await page.keyboard.press('Control+F5');
  await runOutput('ts-ok true');
});

await step('Ctrl+F5 runs a single C# file with dotnet', async () => {
  if (spawnSync('dotnet', ['--version']).status !== 0) return console.log('    (dotnet not installed: skipped)');
  fs.writeFileSync(path.join(workspace, 'Hello.cs'), 'Console.WriteLine($"cs-{6 * 7}");\n');
  await page.waitForSelector(`.tree-row[data-path$="${path.sep}Hello.cs"]`);
  await openFromExplorer('Hello.cs');
  await page.keyboard.press('Control+F5');
  await runOutput('cs-42', 90000);
});

await step('ignores a longhand.json that is not at the folder root', async () => {
  writeConfig({ run: { command: 'echo nested-$((1+1))' } }, path.join(workspace, 'src'));
  await openFromExplorer('hello.py');
  await page.keyboard.press('Control+F5');
  await runOutput('edited-42');
  assert.ok(!(await terminalText()).includes('nested-2'));
});

await step('a root longhand.json replaces the default (comments, variables, cwd)', async () => {
  writeConfig(
    [
      '{',
      '  // run the "project" instead of the current file',
      '  "run": {',
      '    "command": "echo project:${workspaceFolderBasename}:$((6*7)) cwd=$(basename \\"$PWD\\")",',
      '    "cwd": "src",',
      '  },',
      '}',
    ].join('\n')
  );
  await page.keyboard.press('Control+F5');
  await runOutput(`project:${path.basename(workspace)}:42 cwd=src`);
});

await step('per-language commands in the config win over "command"', async () => {
  writeConfig({ run: { command: 'echo all-$((2+2))', languages: { python: 'echo python-$((3+3))' } } });
  await page.keyboard.press('Control+F5');
  await runOutput('python-6');
  await openFromExplorer('util.js');
  await page.keyboard.press('Control+F5');
  await runOutput('all-4');
});

await step('Ctrl+F5 interrupts a program that is still running; Shift+F5 stops it', async () => {
  writeConfig({ run: 'sleep 30' });
  await page.keyboard.press('Control+F5');
  await page.waitForTimeout(800);
  writeConfig({ run: 'echo after-$((2+3))' });
  await page.keyboard.press('Control+F5');
  await runOutput('after-5', 5000);

  writeConfig({ run: 'sleep 30' });
  await page.keyboard.press('Control+F5');
  await page.waitForTimeout(800);
  await page.keyboard.press('Shift+F5');
  await page.click('.terminal-instance:not(.hidden) .xterm');
  await page.keyboard.type('echo stopped-$((3+4))\r');
  await runOutput('stopped-7', 5000);
});

await step('the Run button in the editor title runs the file', async () => {
  fs.rmSync(path.join(workspace, 'longhand.json'));
  fs.rmSync(path.join(workspace, 'src', 'longhand.json'));
  await openFromExplorer('util.js');
  await page.click('#run-button');
  await runOutput('true 6 null undefined true');
});

if (!(await isVisible('#panel'))) await page.keyboard.press('Control+Backquote');
await openFromExplorer('Program.cs');
await waitFor(() => isVisible('#panel'), 'panel visible for screenshot');
await page.screenshot({ path: path.join(resultsDir, 'workbench.png') });
await page.keyboard.press('Alt+z'); // word wrap, for the next launch to restore

await step('no errors in the renderer', async () => {
  assert.deepEqual(errors, []);
});

await app.close();

// --- second launch, same profile, no folder argument: session is restored ---
async function launch(profile, args = []) {
  const a = await electron.launch({ executablePath: electronPath, args: [appDir, ...args], env: { ...process.env, LONGHAND_USER_DATA: profile, CLAUDE_CONFIG_DIR: claudeDir, LONGHAND_TOOLS_DIR: toolsDir, LONGHAND_NO_FOCUS: '1' } });
  const p = await a.firstWindow();
  await emulateFocus(p);
  p.on('pageerror', (err) => errors.push(err.message));
  await p.waitForSelector('body.ready', { timeout: 15000 });
  return [a, p];
}

{
  const [app2, page2] = await launch(userData);
  await step('restores the last folder, editors and layout on restart', async () => {
    assert.equal(await page2.textContent('#explorer-folder-name'), path.basename(workspace));
    const tabs = await page2.$$eval('.tab .tab-label', (els) => els.map((e) => e.textContent));
    assert.ok(tabs.includes('Program.cs') && tabs.includes('hello.py'), `tabs: ${tabs}`);
    assert.equal(await page2.textContent('.tab.active .tab-label'), 'Program.cs');
    assert.ok(await page2.evaluate(() => !!document.querySelector('#panel')?.checkVisibility()), 'panel restored');
    assert.ok(await isWrapped(page2), 'word wrap restored');
  });
  await app2.close();
}

// --- fresh profile, no folder: empty state ---
{
  const freshProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'longhand-profile-'));
  const [app3, page3] = await launch(freshProfile);
  await step('starts empty with no folder (Open Folder button, the watermark, no repository)', async () => {
    assert.ok(await page3.evaluate(() => document.querySelector('#explorer-empty').checkVisibility()));
    assert.ok(await page3.evaluate(() => document.querySelector('#watermark').checkVisibility()));
    assert.equal(await page3.getAttribute('#repo-pill', 'aria-label'), 'No folder open. Switch branch or worktree');
    await page3.screenshot({ path: path.join(resultsDir, 'empty.png') });
  });
  await app3.close();
  fs.rmSync(freshProfile, { recursive: true, force: true });
}

fs.rmSync(workspace, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
fs.rmSync(claudeDir, { recursive: true, force: true });
console.log(`\n${passed} checks passed. Screenshots in ${path.relative(process.cwd(), resultsDir)}/`);
