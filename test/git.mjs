// Source control end to end, on a real repository: the Source Control view (staged and
// unstaged changes, staging, discarding, committing), the repository / branch / worktree pill
// and status bar, the explorer's status letters, the change marks in the editor's gutter,
// branches, and worktrees (adding one, opening it). Part of `npm test`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { launch, mod } from './lib.mjs';

const lh = await launch({ git: true });
const { app, page, call, step, waitFor, workspace } = lh;
const sh = (command, cwd = workspace) => execSync(command, { cwd, encoding: 'utf8' }).trim();
const file = (...parts) => path.join(workspace, ...parts);
const rows = (group) => page.$$eval(`#scm-view .scm-row[data-group="${group}"]`, (els) => els.map((e) => `${e.dataset.path} ${e.querySelector('.scm-letter').textContent}`));
const marks = () => page.$$eval('.cm-editor .lh-change', (els) => els.map((e) => e.className.replace('lh-change lh-change-', '')));
const pill = () => page.getAttribute('#repo-pill', 'aria-label');
const badge = () => page.evaluate(() => {
  const el = document.getElementById('scm-badge');
  return el.classList.contains('hidden') ? '' : el.textContent;
});
const rowAction = async (group, rel, name) => {
  const row = page.locator(`#scm-view .scm-row[data-group="${group}"][data-path="${rel}"]`);
  await row.hover();
  await row.locator(`[data-action="${name}"]`).click();
};
// Native dialogs: answer as the user would (the first button: Discard, Open...).
const answerDialogs = (response) => app.evaluate(({ dialog }, r) => (dialog.showMessageBox = async () => ({ response: r, checkboxChecked: false })), response);
const repoName = path.basename(workspace);

console.log('Longhand source control');

await step('shows the repository and branch in the title bar and the status bar', async () => {
  await waitFor(async () => /^Repository /.test((await pill()) || ''), 'the repository');
  assert.equal(await pill(), `Repository ${repoName}, branch main. Switch branch or worktree`);
  assert.equal(await page.isVisible('#worktree-chip'), false, 'not a worktree');
  assert.match(await page.textContent('#statusbar-left .repo-status'), new RegExp(`^${repoName} / main$`));
  assert.equal(await page.textContent('#explorer-branch-chip'), 'main');
  assert.equal(await badge(), '', 'a clean tree');
});

await step('lists staged and unstaged changes, with letters in the explorer and a count on the rail', async () => {
  fs.writeFileSync(file('util.js'), fs.readFileSync(file('util.js'), 'utf8').replace('PATTERN', 'WORD_PATTERN'));
  fs.writeFileSync(file('hello.py'), `${fs.readFileSync(file('hello.py'), 'utf8')}print("staged")\n`);
  fs.writeFileSync(file('notes.md'), '# Notes\n');
  sh('git add hello.py');
  await page.click('#activity-scm');
  await waitFor(async () => (await badge()) === '3', 'three changes');
  assert.deepEqual(await rows('staged'), ['hello.py M']);
  assert.deepEqual(await rows('changes'), ['util.js M', 'notes.md U']);
  assert.match(await page.textContent('#scm-view .scm-commit-button'), /Commit 1 staged/);
  await page.click('#activity-explorer');
  const letters = await page.$$eval('#explorer-tree .tree-row.git-changed', (els) => els.map((e) => `${e.querySelector('.tree-label').textContent}=${e.querySelector('.tree-git').textContent}`));
  assert.deepEqual(letters.sort(), ['hello.py=M', 'notes.md=U', 'util.js=M']);
});

await step('dims what git ignores in the explorer: folders, files, and what is inside them', async () => {
  // .git/info/exclude ignores like a .gitignore without adding a change to the later steps.
  fs.mkdirSync(path.join(workspace, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(workspace, '.git', 'info', 'exclude'), '\nbuild/\n*.log\n');
  fs.mkdirSync(file('build'), { recursive: true });
  fs.writeFileSync(file('build', 'out.js'), 'console.log(1);\n');
  fs.writeFileSync(file('debug.log'), 'log\n');
  const row = (p) => `#explorer-tree .tree-row[data-path="${p}"]`;
  const ignored = (p) => page.$eval(row(p), (el) => el.classList.contains('git-ignored')).catch(() => null);
  await page.click('#activity-scm'); // reads the status again
  await page.click('#activity-explorer');
  await waitFor(async () => (await ignored(file('build'))) === true && (await ignored(file('debug.log'))) === true, 'ignored folder and file dimmed');
  assert.equal(await ignored(file('util.js')), false, 'a tracked file is not dimmed');
  assert.equal(await page.$eval(`${row(file('build'))} .tree-label`, (el) => getComputedStyle(el).color), 'rgb(138, 144, 160)');
  await page.click(row(file('build')));
  await waitFor(async () => (await ignored(file('build', 'out.js'))) === true, 'a file inside the ignored folder is dimmed');
  assert.equal(await badge(), '3', 'ignored files are not changes');
  await page.click(row(file('build')));
  fs.rmSync(file('build'), { recursive: true });
  fs.rmSync(file('debug.log'));
});

await step('marks the changed lines in the editor, and follows the edits', async () => {
  await call('open_file', { path: file('util.js') });
  await waitFor(async () => (await marks()).length === 1, 'one changed line');
  assert.deepEqual(await marks(), ['modified']);
  // A line added at the end (apart from the changed one: neighbouring changes form one block).
  await call('edit_file', { path: file('util.js'), edits: [{ old_text: 'null, undefined, true);', new_text: 'null, undefined, true);\n// a new line' }] });
  await waitFor(async () => (await marks()).join() === 'modified,added', 'the added line');
  // Lines deleted: a notch where they were.
  await call('edit_file', { path: file('util.js'), edits: [{ old_text: 'export const sum = (...numbers) => numbers.reduce((a, b) => a + b, 0);\n\n', new_text: '' }] });
  await waitFor(async () => (await marks()).join() === 'modified,deleted,added', 'the deleted lines');
  // Back to the file as it is on disk.
  await call('edit_file', { path: file('util.js'), content: fs.readFileSync(file('util.js'), 'utf8'), save: true });
  await waitFor(async () => (await marks()).join() === 'modified', 'as before');
});

await step('stages and unstages from the view; a change opens as a diff', async () => {
  sh('git checkout -- util.js');
  fs.writeFileSync(file('util.js'), fs.readFileSync(file('util.js'), 'utf8').replace('PATTERN', 'WORD_PATTERN'));
  await page.click('#activity-scm');
  await waitFor(async () => (await rows('changes')).includes('util.js M'), 'util.js changed');
  await rowAction('changes', 'util.js', 'stage');
  await waitFor(async () => (await rows('staged')).includes('util.js M'), 'staged');
  assert.equal(sh('git diff --cached --name-only').split('\n').sort().join(), 'hello.py,util.js');
  await rowAction('staged', 'util.js', 'unstage');
  await waitFor(async () => (await rows('changes')).includes('util.js M'), 'unstaged');
  await page.click('#scm-view .scm-row[data-group="changes"][data-path="util.js"]');
  await waitFor(async () => /util\.js/.test(await page.textContent('.tab.active .tab-label')) && (await page.$$('.cm-deletedChunk')).length > 0, 'the diff');
  assert.match(await page.textContent('.tab.active'), /Staged ↔ Working Tree/);
});

await step('discards a change after asking (the file is back as committed)', async () => {
  // (New files go to the Trash instead: not exercised here, to keep the Trash clean.)
  const original = fs.readFileSync(file('app.ts'), 'utf8');
  fs.writeFileSync(file('app.ts'), `${original}// scratch\n`);
  await waitFor(async () => (await rows('changes')).includes('app.ts M'), 'app.ts changed');
  await answerDialogs(0);
  await rowAction('changes', 'app.ts', 'discard');
  await waitFor(async () => !(await rows('changes')).includes('app.ts M'), 'app.ts discarded');
  assert.equal(fs.readFileSync(file('app.ts'), 'utf8'), original);
  fs.rmSync(file('notes.md'));
  await waitFor(async () => !(await rows('changes')).includes('notes.md U'), 'notes.md gone');
});

await step('commits what is staged, with ⌘↵ in the message box', async () => {
  await page.fill('#scm-view .scm-message', 'Say hello from Python');
  await page.press('#scm-view .scm-message', `${mod}+Enter`);
  await waitFor(async () => sh('git log -1 --format=%s') === 'Say hello from Python', 'the commit');
  assert.equal(sh('git show --name-only --format= HEAD'), 'hello.py');
  await waitFor(async () => (await rows('staged')).length === 0 && (await badge()) === '1', 'only util.js left');
  assert.equal(await page.inputValue('#scm-view .scm-message'), '');
});

await step('sees commits and branch switches made in the terminal', async () => {
  sh('git commit -qam "From the terminal"');
  await waitFor(async () => (await badge()) === '', 'the tree is clean again');
  sh('git switch -q -c from-terminal');
  await waitFor(async () => /branch from-terminal\./.test((await pill()) || ''), 'the new branch');
  sh('git switch -q main');
  await waitFor(async () => /branch main\./.test((await pill()) || ''), 'back on main');
});

await step('creates and switches branches from the repository pill', async () => {
  await page.click('#repo-pill');
  await page.waitForSelector('.quick-input-item');
  const items = await page.$$eval('.quick-input-item .quick-input-label', (els) => els.map((e) => e.textContent));
  assert.deepEqual(items.slice(0, 2), ['Create New Branch...', 'Add Worktree...']);
  assert.ok(items.includes('main') && items.includes('from-terminal'), items.join(', '));
  await page.click('.quick-input-item:has-text("Create New Branch...")');
  await page.waitForSelector('.quick-input-box');
  await page.fill('.quick-input-box', 'feature/pill');
  await page.keyboard.press('Enter');
  await waitFor(async () => sh('git branch --show-current') === 'feature/pill', 'switched');
  await waitFor(async () => /branch feature\/pill\./.test((await pill()) || ''), 'the pill');
  await page.click('#repo-pill');
  await page.waitForSelector('.quick-input-item');
  await page.fill('.quick-input-box', 'main');
  await page.click('.quick-input-item:has(.quick-input-label:text-is("main"))');
  await waitFor(async () => sh('git branch --show-current') === 'main', 'back on main');
});

const treePath = path.join(path.dirname(workspace), `${repoName}-soft-shadows`);
await step('adds a worktree on a new branch, lists it, and opens it in the window', async () => {
  await answerDialogs(1); // "Not Now": stay here
  await page.click('#repo-pill');
  await page.waitForSelector('.quick-input-item');
  await page.click('.quick-input-item:has-text("Add Worktree...")');
  await page.waitForSelector('.quick-input-box');
  await page.fill('.quick-input-box', 'soft-shadows');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.inputValue('.quick-input-box').catch(() => '')) === treePath, 'the suggested folder');
  await page.keyboard.press('Enter');
  await waitFor(() => fs.existsSync(path.join(treePath, 'util.js')), 'the worktree on disk');
  assert.match(sh('git worktree list'), /soft-shadows/);
  await waitFor(async () => (await page.$$eval('#scm-view .scm-row.worktree', (els) => els.map((e) => e.dataset.path))).includes(treePath), 'listed');
  await page.locator(`#scm-view .scm-row.worktree[data-path="${treePath}"]`).dblclick();
  await waitFor(async () => /checked out in a worktree/.test((await pill()) || ''), 'the worktree opened');
  assert.equal(await pill(), `Repository ${repoName}, branch soft-shadows, checked out in a worktree. Switch branch or worktree`);
  assert.equal(await page.isVisible('#worktree-chip'), true);
  assert.match(await page.textContent('#statusbar-left .worktree-status'), new RegExp(`Worktree.*${repoName}-soft-shadows`));
  assert.match(await page.textContent('#scm-view .scm-branch'), /soft-shadows.*Worktree/);
});

await step('a change in the worktree shows there, not in the main checkout', async () => {
  fs.writeFileSync(path.join(treePath, 'app.ts'), `${fs.readFileSync(path.join(treePath, 'app.ts'), 'utf8')}\n// shadows\n`);
  await waitFor(async () => (await rows('changes')).includes('app.ts M'), 'the change in the worktree');
  assert.equal(sh('git status --porcelain'), '', 'the main checkout is clean');
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
lh.cleanup();
fs.rmSync(treePath, { recursive: true, force: true });
console.log(`\n${lh.passed} checks passed.`);
