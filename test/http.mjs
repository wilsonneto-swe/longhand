// HTTP requests end to end: .http files run by httpyac against a local test server.
// Highlighting, "Send Request" above each request, sending one or all, the response next to
// the file (response, headers, request, tests, timings, cURL), the run's requests and errors
// in the bottom panel, copying as cURL, moving between requests, environments, and the agent
// tools. Part of `npm test`.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { launch, mod, resultsDir } from './lib.mjs';

// A small API: /login returns a token, /fail fails, everything else echoes the request.
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-echo', 'yes');
    if (req.url.startsWith('/login')) return res.end(JSON.stringify({ token: 'abc123' }));
    if (req.url.startsWith('/slow')) return setTimeout(() => res.end('{}'), 20000);
    if (req.url.startsWith('/fail')) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'boom' }));
    }
    return res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const apiHttp = `@host = http://127.0.0.1:${port}

### Login
# @name login
POST {{host}}/login
Content-Type: application/json

{ "user": "ada", "remember": true }

?? status == 200

### Get items
# @name items
GET {{host}}/items?limit=2
Authorization: Bearer {{login.token}}
Accept: application/json

?? status == 200
?? body url == /items?limit=2

### Greeting
# @name greet
GET {{host}}/greet
X-Greeting: {{greeting}}

### Broken
GET {{host}}/fail

?? status == 200
`;

const lh = await launch({
  files: {
    'api.http': apiHttp,
    'http-client.env.json': JSON.stringify({ dev: { greeting: 'hello-dev' }, prod: { greeting: 'hello-prod' } }),
    'slow.http': `GET http://127.0.0.1:${port}/slow\n`,
  },
});
const { app, page, call, step, waitFor, open, file } = lh;
const tokenColor = (text) =>
  page.evaluate((t) => {
    const span = [...document.querySelectorAll('.cm-content span')].find((s) => s.textContent === t);
    return span ? getComputedStyle(span).color : null;
  }, text);
const clipboard = () => app.evaluate(({ clipboard: c }) => c.readText());
const detail = () => page.textContent('#http-response');
const items = () =>
  page.$$eval('#http-view .http-item', (els) =>
    els.map((e) => ['.http-item-method', '.http-item-name', '.http-item-status'].map((s) => e.querySelector(s).textContent).join(' '))
  );
const problems = () => page.$$eval('#http-view .http-item-problem', (els) => els.map((e) => e.textContent));
const tab = async (name) => {
  await page.click(`#http-response .http-tab[data-tab="${name}"]`);
  return page.textContent('#http-response .http-content');
};
const box = (selector) => page.$eval(selector, (e) => e.getBoundingClientRect().toJSON());
const cursorLine = async () => (await call('get_state')).activeFile.selection.startLine;

console.log('Longhand HTTP requests');

await step('highlights .http files (httpyac syntax)', async () => {
  await open('api.http');
  assert.match(await page.textContent('#statusbar-right'), /HTTP/);
  // The design's colours: methods lavender, variables blue, names plain, titles bright.
  assert.equal(await tokenColor('POST'), 'rgb(195, 166, 255)', 'method');
  assert.equal(await tokenColor('{{host}}'), 'rgb(125, 166, 255)', 'variable');
  assert.equal(await tokenColor('Content-Type'), 'rgb(211, 215, 226)', 'header name');
  assert.equal(await tokenColor('### Login'), 'rgb(230, 232, 239)', 'request title');
  assert.equal(await tokenColor('"user"'), 'rgb(211, 215, 226)', 'JSON property');
  assert.equal(await tokenColor('true'), 'rgb(195, 166, 255)', 'JSON literal');
});

await step('shows "Send Request · Send All · Copy as cURL" above every request', async () => {
  const lenses = await page.$$eval('.lh-codelens', (els) => els.map((e) => `${e.dataset.line}:${e.textContent}`));
  assert.deepEqual(lenses, ['5:▶ Send Request | Send All | Copy as cURL', '14:▶ Send Request | Send All | Copy as cURL', '23:▶ Send Request | Send All | Copy as cURL', '27:▶ Send Request | Send All | Copy as cURL']);
});

await step('sends one request; the response opens next to the file', async () => {
  await page.click('.lh-codelens[data-line="5"] .lh-codelens-link:has-text("Send Request")');
  await waitFor(async () => (await items()).length === 1, 'one result');
  assert.deepEqual(await items(), ['POST login 200 OK']);
  assert.match(await detail(), /200 OK/);
  await waitFor(async () => /"token": "abc123"/.test(await page.textContent('#http-response .http-body')), 'response body shown');
  // Side by side: the .http file on the left, the response on the right.
  const [editorBox, responseBox] = [await box('#editor-container'), await box('#http-response')];
  assert.ok(responseBox.x >= editorBox.x + editorBox.width - 1 && Math.abs(responseBox.y - editorBox.y) < 2, `${JSON.stringify(editorBox)} ${JSON.stringify(responseBox)}`);
  await waitFor(async () => (await page.textContent('.lh-codelens[data-line="5"]')).includes('✓ 200 OK'), 'result next to the request');
});

await step(`${mod}+Alt+R sends the request at the cursor (with variables from earlier responses)`, async () => {
  await open('api.http', { line: 15 });
  await page.keyboard.press(`${mod}+Alt+r`);
  await waitFor(async () => (await items())[0] === 'GET items 200 OK', 'items sent');
  assert.match(await tab('Request'), /^GET http:\/\/127\.0\.0\.1:\d+\/items\?limit=2.*authorizationBearer abc123/);
  assert.match(await tab('Headers'), /x-echoyes/);
  assert.match(await page.textContent('#http-response .http-tab[data-tab="Tests"]'), /Tests \(2\/2\)/);
  assert.match(await tab('Tests'), /status == 200url == \/items\?limit=2/);
  assert.match(await tab('Timings'), /total\d+ ms/);
  await tab('Response');
});

await step('sends every request of the file (Send All): failures are marked', async () => {
  await page.click('.lh-codelens[data-line="14"] .lh-codelens-link:has-text("Send All")');
  await waitFor(async () => (await items()).length === 4, 'four results');
  // No environment yet: {{greeting}} is undefined, so that request fails before it is sent.
  assert.deepEqual(await items(), ['POST login 200 OK', 'GET items 200 OK', 'GET greet Error', 'GET Broken 500 Internal Server Error']);
  assert.match(await page.textContent('#http-view .http-summary'), /^4 requests · 2 ok · 2 failed · \d+ ms$/);
  // What went wrong shows under each failed request in the list...
  assert.deepEqual(await problems(), ['greeting is not defined', '1 of 1 tests failed: status == 200']);
  // ...and the first failure is selected, with its error, next to the file.
  assert.match(await detail(), /greeting is not defined/);
  assert.match(await page.textContent('.lh-codelens[data-line="27"]'), /✗ 500 Internal Server Error/);
  await page.screenshot({ path: path.join(resultsDir, 'http.png') });
});

await step('clicking a result in the panel goes to its request and shows its response', async () => {
  await page.click('#http-view .http-item:has-text("login")');
  await waitFor(async () => (await cursorLine()) === 5, 'cursor at the login request');
  assert.match(await detail(), /200 OK/);
});

await step('the response hides with other files, and closes with ×', async () => {
  await open('util.js');
  await waitFor(async () => !(await lh.isVisible('#http-response')), 'hidden for another file');
  await open('api.http');
  await waitFor(() => lh.isVisible('#http-response'), 'back with the .http file');
  await page.click('#http-response .http-close');
  await waitFor(async () => !(await lh.isVisible('#http-response')), 'closed');
  await page.click('#http-view .http-item:has-text("login")');
  await waitFor(() => lh.isVisible('#http-response'), 'reopened from the list');
});

await step(`copies a request as cURL (${mod}+Alt+C and the panel)`, async () => {
  await open('api.http', { line: 14 });
  await page.keyboard.press(`${mod}+Alt+c`);
  const expected = `curl 'http://127.0.0.1:${port}/items?limit=2' -H 'Authorization: Bearer abc123' -H 'Accept: application/json'`;
  await waitFor(async () => (await clipboard()) === expected, 'cURL in the clipboard');
  await page.click('#http-view .http-item:has-text("login")');
  await page.click('#http-response .http-button:has-text("Copy as cURL")');
  await waitFor(async () => /^curl -X POST 'http:\/\/127\.0\.0\.1:\d+\/login' -H 'content-type: application\/json'.*--data-raw '\{ "user": "ada", "remember": true \}'$/.test(await clipboard()), 'cURL of the sent login');
});

await step('moves between requests: Alt+] / Alt+[ and Go to Request (Shift+Cmd/Ctrl+O)', async () => {
  await open('api.http', { line: 1 });
  await page.keyboard.press('Alt+BracketRight');
  await waitFor(async () => (await cursorLine()) === 5, 'next request');
  await page.keyboard.press('Alt+BracketRight');
  await waitFor(async () => (await cursorLine()) === 14, 'next request again');
  await page.keyboard.press('Alt+BracketLeft');
  await waitFor(async () => (await cursorLine()) === 5, 'previous request');
  // Option+5 types "[" on a German Mac: the app leaves it alone (a key it takes types nothing).
  const taken = await page.evaluate(() => !document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'Digit5', altKey: true, bubbles: true, cancelable: true })));
  assert.equal(taken, false, '"[" is text');
  await page.keyboard.press(`${mod}+Shift+o`);
  await page.waitForSelector('.quick-input-item');
  assert.deepEqual(await page.$$eval('.quick-input-item .quick-input-label', (els) => els.map((e) => e.textContent)), ['POST {{host}}/login', 'GET {{host}}/items?limit=2', 'GET {{host}}/greet', 'GET {{host}}/fail']);
  await page.keyboard.type('greet');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await cursorLine()) === 23, 'went to the greet request');
});

await step('environments (http-client.env.json): pick one from the status bar', async () => {
  await page.click('#statusbar-right .http-env-status');
  await page.waitForSelector('.quick-input-item:has-text("dev")');
  await page.keyboard.type('prod');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await page.textContent('#statusbar-right')).includes('Env: prod'), 'environment shown');
  await page.keyboard.press(`${mod}+Alt+r`);
  await waitFor(async () => (await items())[0] === 'GET greet 200 OK', 'greet sent');
  assert.match(await tab('Request'), /x-greetinghello-prod/);
  await tab('Response');
});

await step('the response opens in an editor tab', async () => {
  await page.click('#http-response .http-button:has-text("Open in Editor")');
  await waitFor(async () => (await page.textContent('.tab.active .tab-label')) === 'Response 200.json', 'response tab');
  await page.keyboard.press(`${mod}+w`);
});

await step('agents list, send (on screen or not), read the panel and get cURL', async () => {
  const listed = await call('http_requests', { path: file('api.http') });
  assert.deepEqual(listed.requests.map((r) => `${r.index}:${r.name}:${r.method}:${r.line}`), ['0:login:POST:5', '1:items:GET:14', '2:greet:GET:23', '3:Broken:GET:27']);
  assert.deepEqual(listed.environments.sort(), ['dev', 'prod']);
  // Responses are kept per environment: log in in "prod" (selected above) first.
  const failed = await call('http_send', { path: file('api.http'), name: 'items' });
  assert.equal(failed.results[0].ok, false);
  assert.match(failed.results[0].error, /login/);
  await call('http_send', { path: file('api.http'), name: 'login', show: false });
  const sent = await call('http_send', { path: file('api.http'), name: 'items' });
  assert.equal(sent.results[0].status, 200);
  assert.equal(sent.results[0].request.headers.authorization, 'Bearer abc123');
  assert.equal(JSON.parse(sent.results[0].response.body).url, '/items?limit=2');
  assert.deepEqual(sent.results[0].tests.map((t) => t.status), ['SUCCESS', 'SUCCESS']);
  await waitFor(async () => (await items())[0] === 'GET items 200 OK', 'shown in the panel');
  const hidden = await call('http_send', { path: file('api.http'), all: true, show: false, environment: 'dev' });
  assert.deepEqual(hidden.results.map((r) => r.status), [200, 200, 200, 500]);
  assert.equal(JSON.parse(hidden.results[2].response.body).headers['x-greeting'], 'hello-dev');
  assert.deepEqual(await items(), ['GET items 200 OK'], 'show: false leaves the panel alone');
  const shown = await call('http_responses', { body_limit: 50 });
  assert.equal(shown.visible, true);
  assert.equal(shown.results[0].name, 'items');
  assert.ok(shown.results[0].response.body.length <= 50 + 40);
  const curl = await call('http_curl', { path: file('api.http'), name: 'greet', copy: true });
  assert.equal(curl.curl, `curl 'http://127.0.0.1:${port}/greet' -H 'X-Greeting: hello-prod'`);
  await waitFor(async () => (await clipboard()) === curl.curl, 'copied for the user');
});

await step('a slow server does not hold the agent, and Cancel stops the request', async () => {
  const pending = await call('http_send', { path: file('slow.http'), wait_seconds: 1 });
  assert.equal(pending.running, true);
  assert.equal((await call('http_responses', {})).running, true);
  await waitFor(() => page.isVisible('#http-view .http-button:has-text("Cancel")'), 'Cancel button while running');
  assert.equal((await call('http_cancel', {})).canceled, true);
  await waitFor(async () => (await call('http_responses', {})).running === false, 'canceled', 5000);
  assert.match(await page.textContent('#http-view .http-summary'), /canceled|cancellation/);
});

await step('no errors in the renderer', async () => {
  assert.deepEqual(lh.errors, []);
});

await lh.close();
lh.cleanup();
server.close();
console.log(`\n${lh.passed} checks passed.`);
