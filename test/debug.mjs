// Debugging end to end with the real adapters: debugpy (Python), js-debug (Node.js and
// TypeScript), netcoredbg (.NET). Launch from F5 and from longhand.json configurations,
// with and without the debugger, and attach to programs started in the terminal.
// Part of `npm test`; the adapters are downloaded on first use (see lib.mjs toolsDir).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, mod, has, sleep, toolsDir, resultsDir } from './lib.mjs';

const csproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net$(BundledNETCoreAppTargetFrameworkVersion)</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>
`;
const python = has('python3') ? 'python3' : 'python';
// A client and the API it calls, in the same repository, debugged together.
const apiProject = csproj.replace('Microsoft.NET.Sdk"', 'Microsoft.NET.Sdk.Web"').replace('    <OutputType>Exe</OutputType>\n', '');
const apiCode = 'var app = WebApplication.Create(args);\napp.MapGet("/add", (int a, int b) =>\n{\n    var sum = a + b;\n    return Results.Ok(new { sum });\n});\napp.Run("http://127.0.0.1:5197");\n';
const pyClient = 'import json\nimport time\nimport urllib.request\n\ndef add(a, b):\n    for _ in range(300):\n        try:\n            with urllib.request.urlopen(f"http://127.0.0.1:5197/add?a={a}&b={b}") as response:\n                return json.load(response)["sum"]\n        except OSError:\n            time.sleep(0.2)\n    raise RuntimeError("the API did not start")\n\ntotal = add(2, 3)\nprint("sum", total)\n';
const jsClient = 'async function add(a, b) {\n  for (let i = 0; i < 300; i++) {\n    try {\n      const response = await fetch(`http://127.0.0.1:5197/add?a=${a}&b=${b}`);\n      return (await response.json()).sum;\n    } catch {\n      await new Promise((resolve) => setTimeout(resolve, 200));\n    }\n  }\n  throw new Error("the API did not start");\n}\n\nconst total = await add(4, 5);\nconsole.log("sum", total);\n';

const lh = await launch({
  files: {
    'calc.ts': 'interface Item {\n  name: string;\n  price: number;\n}\n\nfunction total(items: Item[]): number {\n  let sum = 0;\n  for (const item of items) {\n    sum += item.price;\n  }\n  return sum;\n}\n\nconsole.log("total", total([{ name: "a", price: 2 }, { name: "b", price: 3 }]));\n',
    'args.py': 'import os\nimport sys\n\nprint(os.environ.get("GREETING", "?"), sys.argv[-1])\n',
    'loop.js': 'let count = 0;\nsetInterval(() => {\n  count++;\n}, 100);\n',
    'loop.py': 'import time\n\ncount = 0\nwhile True:\n    count += 1\n    time.sleep(0.1)\n',
    'dotnet-app/App.csproj': csproj,
    'dotnet-app/Program.cs': 'var items = new List<int> { 1, 2, 3 };\nvar total = 0;\nforeach (var item in items)\n{\n    total += item;\n}\nConsole.WriteLine($"total {total}");\n',
    'svc/Svc.csproj': csproj,
    'svc/Program.cs': 'var count = 0;\nwhile (true)\n{\n    count++;\n    Thread.Sleep(100);\n}\n',
    'api/Api.csproj': apiProject,
    'api/Program.cs': apiCode,
    'client.py': pyClient,
    'client.mjs': jsClient,
  },
});
const { page, call, step, waitFor, open, file, isVisible, terminalText } = lh;
const state = (wait = 0) => call('debug_state', { wait_seconds: wait });
const consoleText = () => page.textContent('.debug-console-output');
// While debugging, the status bar shows the session in a peach pill.
const debugPill = () => page.evaluate(() => document.querySelector('#statusbar .debug-status')?.textContent || null);
const stopped = async (seconds = 90) => {
  const s = await state(seconds);
  assert.equal(s.state, 'stopped', `debug state: ${JSON.stringify(s).slice(0, 600)}`);
  return s;
};
const inactive = () => waitFor(async () => (await state()).state === 'inactive', 'debug session ended', 30000);

console.log('Longhand debugging');

await step('Python: F9 sets a breakpoint, F5 stops there (variables, call stack, current line)', async () => {
  if (!has(python)) return 'python not installed: skipped';
  await open('hello.py', { line: 13 });
  await page.keyboard.press('F9');
  await waitFor(() => page.$('.lh-breakpoint-gutter .lh-breakpoint'), 'red dot in the gutter');
  await page.keyboard.press('F5');
  const s = await stopped(180); // the first run installs debugpy
  assert.equal(s.reason, 'breakpoint');
  assert.equal(s.callStack[0].line, 13);
  assert.equal(s.callStack[0].name, 'greet');
  assert.ok(s.variables.Locals.some((v) => v.name === 'self' && /Greeter/.test(v.value)), JSON.stringify(s.variables));
  await waitFor(() => page.$('.cm-line.lh-debug-line'), 'current line highlighted');
  assert.ok(await isVisible('#debug-toolbar'), 'debug toolbar');
  await waitFor(async () => (await page.textContent('#debug-view')).includes('greet'), 'call stack in Run and Debug');
  assert.match(await page.textContent('#debug-view'), /self/);
  assert.match((await debugPill()) || '', /^Paused: /, 'the session in the status bar while debugging');
  await page.screenshot({ path: path.join(resultsDir, 'debug-python.png') });
  return undefined;
});

await step('Python: F10 steps, the Debug Console evaluates, Shift+F5 stops', async () => {
  if (!has(python)) return 'python not installed: skipped';
  await page.keyboard.press('F10');
  await waitFor(async () => (await state()).callStack?.[0]?.line === 14, 'stopped at line 14', 15000);
  await page.keyboard.press(`${mod}+Shift+y`);
  await page.click('.debug-console-input input');
  await page.keyboard.type('message.upper()');
  await page.keyboard.press('Enter');
  await waitFor(async () => /'HELLO, /.test(await consoleText()), 'evaluated in the Debug Console', 15000);
  await page.keyboard.press('Shift+F5');
  await inactive();
  assert.equal(await page.$('.cm-line.lh-debug-line'), null);
  assert.equal(await debugPill(), null);
  await call('debug_breakpoints', { action: 'clear' });
  return undefined;
});

await step('Node.js: breakpoints in JavaScript and TypeScript (js-debug), step and continue', async () => {
  if (!has('node')) return 'node not installed: skipped';
  await call('debug_breakpoints', { action: 'add', path: file('util.js'), line: 5 });
  await open('util.js');
  await call('run', { debug: true });
  let s = await stopped(180); // the first run downloads js-debug
  assert.equal(s.callStack[0].name, 'isWord');
  assert.equal((await call('debug_evaluate', { expression: 'value' })).result, "'hello'");
  await call('debug_control', { action: 'continue' });
  await inactive();
  assert.match((await state()).output, /true 6 null undefined true/);
  await call('debug_breakpoints', { action: 'clear' });

  await call('debug_breakpoints', { action: 'add', path: file('calc.ts'), line: 9 });
  await open('calc.ts');
  await call('run', { debug: true });
  s = await stopped();
  assert.equal(s.callStack[0].path, file('calc.ts'));
  assert.ok(s.variables['Block: total'].some((v) => v.name === 'item'), JSON.stringify(s.variables));
  const stepped = await call('debug_control', { action: 'step_over' });
  assert.equal(stepped.state, 'stopped');
  await call('debug_breakpoints', { action: 'clear' });
  await call('debug_control', { action: 'continue' });
  await inactive();
  assert.match((await state()).output, /total 5/);
  return undefined;
});

await step('.NET: F5 builds the project, stops at the breakpoint, the program finishes', async () => {
  if (!has('dotnet')) return 'dotnet not installed: skipped';
  await open('dotnet-app/Program.cs', { line: 5 });
  await page.keyboard.press('F9');
  await page.keyboard.press('F5');
  const s = await stopped(240); // build, and the first run downloads netcoredbg
  assert.equal(s.callStack[0].line, 5);
  assert.ok(s.variables.Locals.some((v) => v.name === 'total' && v.value === '0'), JSON.stringify(s.variables));
  assert.match(await consoleText(), /Build succeeded/);
  await call('debug_breakpoints', { action: 'clear' });
  await page.keyboard.press('F5'); // continue
  await inactive();
  assert.match(await consoleText(), /total 6/);
  await page.screenshot({ path: path.join(resultsDir, 'debug-dotnet.png') });
  return undefined;
});

await step('longhand.json configurations: F5 debugs one, Ctrl+F5 runs it without the debugger', async () => {
  if (!has(python)) return 'python not installed: skipped';
  fs.writeFileSync(
    file('longhand.json'),
    JSON.stringify({
      configurations: [
        { name: 'Greeter', type: 'python', request: 'launch', program: '${workspaceFolder}/args.py', args: ['--name', 'Ada'], env: { GREETING: 'Hi' } },
        { name: 'Greeter (no debugger)', type: 'python', request: 'launch', program: 'args.py', args: ['Bo'], env: { GREETING: 'Yo' }, noDebug: true },
      ],
    })
  );
  await page.keyboard.press(`${mod}+Shift+d`);
  await waitFor(async () => (await page.$$eval('#debug-view .debug-select option', (os) => os.map((o) => o.value))).includes('Greeter'), 'configurations listed');
  await page.selectOption('#debug-view .debug-select', 'Greeter');
  await open('hello.py');
  await page.keyboard.press('F5');
  await waitFor(async () => /Hi Ada/.test(await consoleText()), 'debugged with args and env', 60000);
  await inactive();
  await page.keyboard.press('Control+F5');
  await waitFor(async () => (await terminalText()).includes('Hi Ada'), 'run without debugging in the terminal', 30000);
  await page.selectOption('#debug-view .debug-select', 'Greeter (no debugger)');
  await page.keyboard.press('F5');
  await waitFor(async () => (await terminalText()).includes('Yo Bo'), '"noDebug" runs without the debugger', 30000);
  assert.equal((await state()).state, 'inactive');
  fs.rmSync(file('longhand.json'));
  return undefined;
});

await step('a compound debugs the .NET API and its Python client together, end to end', async () => {
  if (!has('dotnet') || !has(python)) return 'dotnet or python not installed: skipped';
  fs.writeFileSync(
    file('longhand.json'),
    JSON.stringify({
      configurations: [
        { name: 'API', type: 'dotnet', request: 'launch', project: 'api/Api.csproj' },
        { name: 'Client', type: 'python', request: 'launch', program: 'client.py' },
        { name: 'JS Client', type: 'node', request: 'launch', program: 'client.mjs' },
      ],
      compounds: [{ name: 'API + Client', configurations: ['API', 'Client'], stopAll: true }],
    })
  );
  await call('debug_breakpoints', { action: 'add', path: file('api', 'Program.cs'), line: 4 });
  await call('debug_breakpoints', { action: 'add', path: file('client.py'), line: 15 });
  await waitFor(async () => (await page.$$eval('#debug-view .debug-select option', (os) => os.map((o) => o.value))).includes('API + Client'), 'compound listed');
  await page.selectOption('#debug-view .debug-select', 'API + Client');
  await open('client.py');
  await page.keyboard.press('F5');
  // The client calls the API, which stops at its breakpoint while the client waits for it.
  let s = await stopped(240);
  assert.equal(s.configuration, 'API');
  assert.deepEqual(s.sessions.map((x) => `${x.name}:${x.state}`), ['API:stopped', 'Client:running']);
  assert.equal(s.callStack[0].line, 4);
  assert.deepEqual(s.variables.Locals.filter((v) => v.name !== 'sum').map((v) => `${v.name}=${v.value}`), ['a=2', 'b=3']);
  await waitFor(async () => (await page.$$('#debug-view .debug-session')).length === 2, 'both sessions in Call Stack');
  assert.ok(await page.$('#debug-toolbar .debug-session-picker'), 'session picker in the toolbar');
  await page.screenshot({ path: path.join(resultsDir, 'debug-compound.png') });
  // Continue the API: the client gets the answer and stops at its own breakpoint.
  await page.keyboard.press('F5');
  s = await call('debug_state', { session: 'Client', wait_seconds: 30 });
  assert.equal(s.state, 'stopped');
  assert.equal(s.callStack[0].path, file('client.py'));
  assert.equal((await call('debug_evaluate', { expression: 'total', session: 'Client' })).result, '5');
  assert.equal((await state()).configuration, 'Client', 'the session that stopped has the focus');
  // "stopAll": stopping one stops both.
  await page.keyboard.press('Shift+F5');
  await inactive();
  return undefined;
});

await step('sessions started one by one run side by side (agent tools, Node.js client)', async () => {
  if (!has('dotnet') || !has('node')) return 'dotnet or node not installed: skipped';
  await call('debug_breakpoints', { action: 'clear' });
  await call('debug_breakpoints', { action: 'add', path: file('api', 'Program.cs'), line: 4 });
  await call('debug_breakpoints', { action: 'add', path: file('client.mjs'), line: 14 });
  await call('run', { debug: true, configuration: 'API' });
  await call('run', { debug: true, configuration: 'JS Client' });
  let s = await call('debug_state', { session: 'API', wait_seconds: 60 });
  assert.equal(s.state, 'stopped');
  assert.deepEqual(s.variables.Locals.filter((v) => v.name !== 'sum').map((v) => `${v.name}=${v.value}`), ['a=4', 'b=5']);
  const resumed = await call('debug_control', { action: 'continue', session: 'API' });
  assert.equal(resumed.session, 'API');
  s = await call('debug_state', { session: 'JS Client', wait_seconds: 30 });
  assert.equal(s.state, 'stopped');
  assert.equal((await call('debug_evaluate', { expression: 'total', session: 'JS Client' })).result, '9');
  await call('debug_control', { action: 'continue', session: 'JS Client' });
  await waitFor(async () => (await state()).sessions === undefined && (await state()).configuration === 'API', 'client finished, API still running', 30000);
  await call('debug_control', { action: 'stop', session: 'API' });
  await inactive();
  await call('debug_breakpoints', { action: 'clear' });
  fs.rmSync(file('longhand.json'));
  return undefined;
});

await step('attaches to a Node.js program started in the terminal (process picker)', async () => {
  if (!has('node')) return 'node not installed: skipped';
  await call('run_in_terminal', { command: `node "${file('loop.js')}"`, newTerminal: true, name: 'node loop', wait_seconds: 2 });
  const pid = (await call('list_processes', { filter: 'loop.js' })).processes.find((p) => p.name === 'node')?.pid;
  assert.ok(pid, 'node process found');
  await call('debug_breakpoints', { action: 'add', path: file('loop.js'), line: 3 });
  await page.click('#debug-view .debug-header .codicon-plug');
  await page.waitForSelector('.quick-input-item');
  await page.keyboard.type(String(pid));
  // The digits typed filter the list; another process whose id or command holds them too may stay in it, so pick
  // the program's own row (its description starts with its process id).
  const row = `.quick-input-item:has(.quick-input-description:text-matches("^${pid}( |$)"))`;
  await waitFor(() => page.$(row), 'the program, by its process id');
  await page.click(row);
  const s = await stopped(60);
  assert.equal(s.callStack[0].path, file('loop.js'));
  await call('debug_breakpoints', { action: 'clear' });
  await call('debug_control', { action: 'stop' });
  await inactive();
  assert.ok((await call('read_terminal', { terminal: 'node loop' })).busy, 'the program keeps running after the debugger detaches');
  await call('kill_terminal', { terminal: 'node loop' });
  return undefined;
});

await step('attaches to a .NET program started in the terminal (by process id)', async () => {
  if (!has('dotnet')) return 'dotnet not installed: skipped';
  await call('run_in_terminal', { command: `cd "${file('svc')}" && dotnet build -nologo -v q && dotnet bin/Debug/net*/Svc.dll`, newTerminal: true, name: 'svc', wait_seconds: 60 });
  let pid;
  await waitFor(async () => (pid = (await call('list_processes', { filter: 'Svc.dll' })).processes[0]?.pid), 'Svc running', 60000);
  await call('debug_breakpoints', { action: 'add', path: file('svc', 'Program.cs'), line: 4 });
  await call('debug_attach', { type: 'dotnet', processId: pid });
  const s = await stopped(60);
  assert.ok(s.variables.Locals.some((v) => v.name === 'count'), JSON.stringify(s.variables));
  await call('debug_breakpoints', { action: 'clear' });
  await call('debug_control', { action: 'stop' });
  await inactive();
  await call('kill_terminal', { terminal: 'svc' });
  return undefined;
});

await step('attaches to a Python program started with debugpy --listen', async () => {
  if (!has(python)) return 'python not installed: skipped';
  const dir = fs.readdirSync(path.join(toolsDir, 'debugpy')).find((d) => d.startsWith('py'));
  const debugpy = path.join(toolsDir, 'debugpy', dir);
  await call('run_in_terminal', { command: `PYTHONPATH="${debugpy}" ${python} -m debugpy --listen 127.0.0.1:5689 "${file('loop.py')}"`, newTerminal: true, name: 'py loop', wait_seconds: 3 });
  await sleep(1500);
  await call('debug_breakpoints', { action: 'add', path: file('loop.py'), line: 5 });
  await call('debug_attach', { type: 'python', port: 5689 });
  const s = await stopped(60);
  assert.equal(s.callStack[0].line, 5);
  await call('debug_breakpoints', { action: 'clear' });
  await call('debug_control', { action: 'stop' });
  await inactive();
  await call('kill_terminal', { terminal: 'py loop' });
  return undefined;
});

await step('breakpoints are listed in Run and Debug and survive a restart of the app', async () => {
  await call('debug_breakpoints', { action: 'add', path: file('util.js'), line: 8, condition: 'numbers.length > 2' });
  await waitFor(async () => (await page.textContent('#debug-view')).includes('numbers.length > 2'), 'conditional breakpoint listed');
  await sleep(300);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
{
  // Same profile and folder: the breakpoint is back.
  const again = await launch({ userData: lh.userData, workspace: lh.workspace });
  await again.step('restores breakpoints with the session', async () => {
    const list = (await again.call('debug_breakpoints', { action: 'list' })).breakpoints;
    assert.deepEqual(list.map((b) => [path.basename(b.path), b.line, b.condition]), [['util.js', 8, 'numbers.length > 2']]);
  });
  await again.close();
  fs.rmSync(again.claudeDir, { recursive: true, force: true });
}
lh.cleanup();
console.log(`\n${lh.passed + 1} checks passed.`);
