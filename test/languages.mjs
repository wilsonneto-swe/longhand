// Language features end to end: real language servers behind the editor (TypeScript and
// JavaScript, Python, C#, YAML, Dockerfile) and Longhand's own .env checks. Part of `npm test`.
import assert from 'node:assert/strict';
import path from 'node:path';
import { launch, mod, has, resultsDir } from './lib.mjs';

const csproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net$(BundledNETCoreAppTargetFrameworkVersion)</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>
`;

const lh = await launch({
  files: {
    'types.ts': 'const count: number = "three";\nexport const total = count + 1;\n',
    'main.ts': 'import { shout } from "./src/utils/strings";\nconsole.log(shout("hi"), shout("there"));\n',
    'messy.ts': 'export function add( a:number,b :number ){return a+b}\n',
    'checks.py': 'import os\n\nprint(undefined_name)\n',
    'settings.schema.json': JSON.stringify({ type: 'object', properties: { name: { type: 'string' }, replicas: { type: 'integer' }, region: { enum: ['us', 'eu'] } }, additionalProperties: false }),
    'settings.yaml': '# yaml-language-server: $schema=./settings.schema.json\nname: demo\nreplica: 2\n',
    'broken.yaml': 'items:\n  - a\n  b: 1\n',
    Dockerfile: 'FROM node:22\nWORKDIR /app\nRUNN npm install\n',
    '.env': 'PORT=3000\nbad line\n1KEY=x\nPORT=4000\nQUOTED="never closed\n',
    '.env.example': 'PORT=\nDATABASE_URL=\n',
    'csapp/Cs.csproj': csproj,
    'csapp/Program.cs': 'var list = new List<int>();\nlist.Add("x");\nConsole.WriteLine(list.Count);\n',
  },
});
const { page, call, step, waitFor, open, completions, problems, file } = lh;
const ready = () => waitFor(() => page.$('.statusbar-item.lsp-status.ready'), 'language server ready', 60000);
const hasMatch = (list, re) => list.some((p) => re.test(p));

console.log('Longhand language features');

await step('TypeScript: type errors are underlined and listed', async () => {
  await open('types.ts');
  let list = [];
  await waitFor(async () => (list = await problems('types.ts')).length > 0, 'TypeScript diagnostics', 60000);
  assert.ok(hasMatch(list, /^1:7 error Type 'string' is not assignable to type 'number'/), list.join('\n'));
  await waitFor(() => page.$('.cm-lintRange-error'), 'squiggle in the editor');
});

await step('TypeScript: F12 goes to a definition in another file', async () => {
  await open('main.ts', { line: 2, column: 13 });
  await ready();
  await page.keyboard.press('F12');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'strings.ts', 'strings.ts opened by F12', 20000);
});

await step('TypeScript: Shift+F12 lists the references', async () => {
  await open('main.ts', { line: 2, column: 13 });
  await page.keyboard.press('Shift+F12');
  await waitFor(async () => (await page.$$('.quick-input-item')).length >= 3, 'references listed', 20000);
  const items = await page.$$eval('.quick-input-item', (els) => els.map((e) => e.textContent));
  assert.ok(items.some((t) => t.includes('strings.ts')) && items.some((t) => t.includes('main.ts')), items.join('\n'));
  await page.keyboard.press('Escape');
});

await step('TypeScript: F2 at the definition renames it in every file', async () => {
  await open('src/utils/strings.ts', { line: 1, column: 14 });
  await ready();
  await page.keyboard.press('F2');
  await page.waitForSelector('.quick-input-box');
  assert.equal(await page.inputValue('.quick-input-box'), 'shout');
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type('yell');
  await page.keyboard.press('Enter');
  await waitFor(async () => /export const yell/.test((await call('read_file', { path: file('src', 'utils', 'strings.ts') })).content), 'renamed at the definition', 20000);
  const main = (await call('read_file', { path: file('main.ts') })).content;
  assert.match(main, /import \{ yell \} from/, main);
  assert.match(main, /yell\("hi"\), yell\("there"\)/, main);
});

await step('TypeScript: hovering a symbol shows its type', async () => {
  await open('main.ts');
  const token = await page.waitForSelector('.cm-content .cm-line:nth-child(2) >> text=yell');
  await token.hover();
  await waitFor(() => page.$('.cm-tooltip-hover'), 'hover tooltip', 20000);
  assert.match(await page.textContent('.cm-tooltip-hover'), /yell\(s: string\): string/);
  await page.mouse.move(0, 0);
});

await step('TypeScript: Shift+Alt+F formats the document', async () => {
  await open('messy.ts');
  await ready();
  await page.keyboard.press('Shift+Alt+F');
  await waitFor(async () => (await call('read_file', { path: file('messy.ts') })).content.includes('add(a: number, b: number)'), 'formatted', 20000);
});

await step('Python: Pyright completes and reports undefined names', async () => {
  await open('checks.py');
  let list = [];
  await waitFor(async () => (list = await problems('checks.py')).length > 0, 'Python diagnostics', 60000);
  assert.ok(hasMatch(list, /"undefined_name" is not defined/), list.join('\n'));
  await open('checks.py', { line: 1 });
  await ready();
  await page.keyboard.press('End');
  await page.keyboard.type('\nos.pa');
  assert.ok((await completions()).includes('path'));
  await page.keyboard.press('Escape');
});

await step('YAML: syntax errors and schema checks; completion from the schema', async () => {
  await open('broken.yaml');
  let list = [];
  await waitFor(async () => (list = await problems('broken.yaml')).length > 0, 'YAML syntax diagnostics', 60000);
  assert.ok(hasMatch(list, /^3:\d+ error /), list.join('\n'));
  await open('settings.yaml');
  await waitFor(async () => (list = await problems('settings.yaml')).some((p) => /replica/.test(p)), 'schema diagnostics', 60000);
  assert.ok(hasMatch(list, /Property replica is not allowed/), list.join('\n'));
  await open('settings.yaml', { line: 2 });
  await page.keyboard.press('End');
  await page.keyboard.type('\nre');
  const labels = await completions();
  assert.ok(labels.includes('replicas') && labels.includes('region'), labels.join(','));
  await page.keyboard.press('Escape');
});

await step('Dockerfile: unknown instructions; completion of instructions', async () => {
  await open('Dockerfile');
  let list = [];
  await waitFor(async () => (list = await problems('Dockerfile')).length > 0, 'Dockerfile diagnostics', 60000);
  assert.ok(hasMatch(list, /^3:1 error Unknown instruction: RUNN/), list.join('\n'));
  await open('Dockerfile', { line: 2 });
  await page.keyboard.press('End');
  await page.keyboard.type('\nHEALTH');
  assert.ok((await completions()).some((l) => l.startsWith('HEALTHCHECK')));
  await page.keyboard.press('Escape');
});

await step('.env: Longhand checks the file and completes names from .env.example', async () => {
  await open('.env');
  const list = await problems('.env');
  assert.deepEqual(
    list.map((p) => p.split(' ').slice(0, 2).join(' ')),
    ['2:1 error', '3:1 error', '4:1 warning', '5:8 error'],
    list.join('\n')
  );
  await open('.env', { line: 5 });
  await page.keyboard.press('End');
  await page.keyboard.type('\nDA');
  assert.ok((await completions()).includes('DATABASE_URL'));
  await page.keyboard.press('Escape');
});

await step('C#: csharp-ls reports errors and completes members', async () => {
  if (!has('dotnet')) return 'dotnet not installed: skipped';
  await open('csapp/Program.cs');
  let list = [];
  // The first run installs csharp-ls (a dotnet tool) and loads the project.
  await waitFor(async () => (list = await problems('csapp/Program.cs')).length > 0, 'C# diagnostics', 240000);
  assert.ok(hasMatch(list, /^2:10 error .*cannot convert from 'string' to 'int'/), list.join('\n'));
  await open('csapp/Program.cs', { line: 3 });
  await ready();
  await page.keyboard.press('End');
  await page.keyboard.type('\nlist.Cou');
  assert.ok((await completions(60000)).includes('Count'));
  await page.keyboard.press('Escape');
  return undefined;
});

await step(`the Problems panel (${mod}+Shift+M) lists them; a click goes there`, async () => {
  await page.keyboard.press(`${mod}+Shift+m`);
  await page.waitForSelector('#problems-view .problem');
  const rows = await page.$$eval('#problems-view .problem .problem-message', (els) => els.map((e) => e.textContent));
  assert.ok(rows.some((r) => /Unknown instruction: RUNN/.test(r)), rows.join('\n'));
  await page.click('#problems-view .problem:has-text("Unknown instruction")');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'Dockerfile', 'Dockerfile opened from Problems');
  const errorsInStatus = Number((await page.textContent('#statusbar-left .problems-status')).trim().split(/\s+/)[0]);
  assert.ok(errorsInStatus >= 5, `status bar errors: ${errorsInStatus}`);
  await page.screenshot({ path: path.join(resultsDir, 'problems.png') });
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
lh.cleanup();
console.log(`\n${lh.passed} checks passed.`);
