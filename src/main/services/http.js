// HTTP requests from .http / .rest files, with the httpyac library (its format is shared by
// common HTTP client files). The renderer
// asks to list a file's requests, send one or all of them, or resolve one as a cURL command;
// this file runs httpyac and returns plain results (request, response, headers, timings,
// test results). Variables (responses of named requests like {{login.token}}) are kept per
// file and environment between sends.
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const shellEnv = require('./shell-env');

const MAX_BODY = 2 * 1024 * 1024; // larger bodies are cut for display
let engine = null;
let store = null;
const sessions = new Map(); // file -> Map(environment key -> variables)
let running = null; // { canceled }

/** httpyac, loaded on first use (it is large). */
function httpyac() {
  if (!engine) {
    engine = require('httpyac');
    engine.cli.initFileProvider();
    engine.io.log.options.level = engine.LogLevel.error;
    store = new engine.store.HttpFileStore();
  }
  return engine;
}

async function parse(file, content, root) {
  const h = httpyac();
  const text = typeof content === 'string' ? content : await fs.promises.readFile(file, 'utf8');
  return store.parse(file, text.replace(/^﻿/, ''), { workingDir: root || path.dirname(file) });
}

const requestsOf = (httpFile) => httpFile.httpRegions.filter((r) => !r.isGlobal() && r.request);

function describeRegion(region, index) {
  const requestLine = (region.symbol.children || []).find((c) => c.kind === 'requestLine');
  return {
    index,
    name: typeof region.metaData.name === 'string' ? region.metaData.name : null,
    title: engine.utils.getDisplayName(region),
    method: region.request?.method || 'GET',
    url: region.request?.url || '',
    line: (requestLine?.startLine ?? region.symbol.startLine) + 1,
    startLine: region.symbol.startLine + 1,
    endLine: region.symbol.endLine + 1,
  };
}

/** The request at `line` (1-based), or by `index` / `name`. */
function findRequest(httpFile, { line, index, name }) {
  const requests = requestsOf(httpFile);
  let region = null;
  if (typeof name === 'string' && name) region = requests.find((r) => r.metaData.name === name || engine.utils.getDisplayName(r) === name);
  else if (Number.isInteger(index)) region = requests[index];
  else if (Number.isInteger(line)) {
    region = requests.find((r) => line - 1 >= r.symbol.startLine && line - 1 <= r.symbol.endLine);
    // Between requests (a separator or a blank line): the next one, else the previous one.
    region ||= requests.find((r) => r.symbol.startLine >= line - 1) || requests[requests.length - 1];
  }
  if (!region) throw new Error(name ? `No request named "${name}".` : 'No request there.');
  return { region, index: requests.indexOf(region) };
}

function variablesFor(file, environment) {
  if (!sessions.has(file)) sessions.set(file, new Map());
  const byEnv = sessions.get(file);
  const key = environment || '';
  if (!byEnv.has(key)) byEnv.set(key, {});
  return byEnv.get(key);
}

const isTextual = (contentType) => !contentType || /json|xml|text|javascript|html|csv|yaml|x-www-form-urlencoded|graphql/i.test(contentType);

function bodyText(value, contentType) {
  if (value === undefined || value === null) return '';
  if (Buffer.isBuffer(value)) return isTextual(contentType) ? value.toString('utf8') : `[binary data, ${value.length} bytes]`;
  if (Array.isArray(value)) return value.map((part) => (typeof part === 'string' ? part : Buffer.isBuffer(part) ? part.toString('utf8') : '<file or script>')).join('\n');
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const cut = (text) => (text.length > MAX_BODY ? { text: `${text.slice(0, MAX_BODY)}\n… (${text.length - MAX_BODY} more characters)`, truncated: true } : { text, truncated: false });

/** A request as a cURL command line (POSIX shell quoting). */
function toCurl(request) {
  if (!request?.url) return '';
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const method = String(request.method || 'GET').toUpperCase();
  const parts = ['curl'];
  const body = request.body === undefined || request.body === null ? '' : bodyText(request.body, headerValue(request.headers, 'content-type'));
  if (method !== 'GET' || body) parts.push('-X', method);
  parts.push(q(request.url));
  for (const [key, value] of Object.entries(request.headers || {})) {
    if (/^(content-length|accept-encoding)$/i.test(key)) continue;
    // httpyac's defaults that curl sends anyway (or that only identify httpyac).
    if (/^user-agent$/i.test(key) && value === 'httpyac') continue;
    if (/^accept$/i.test(key) && value === '*/*') continue;
    for (const v of [].concat(value)) if (v !== undefined && v !== null) parts.push('-H', q(`${key}: ${v}`));
  }
  if (body) parts.push('--data-raw', q(body));
  return parts.join(' ');
}

function headerValue(headers, name) {
  const key = Object.keys(headers || {}).find((k) => k.toLowerCase() === name);
  return key ? String(headers[key]) : '';
}

function result(processed, httpFile) {
  const requests = requestsOf(httpFile);
  const region = requests.find((r) => r.id === processed.id);
  const info = region ? describeRegion(region, requests.indexOf(region)) : { index: -1, name: null, title: processed.symbol?.name, line: (processed.symbol?.startLine ?? 0) + 1 };
  const response = processed.response;
  const request = response?.request || processed.request || region?.request || {};
  const tests = (processed.testResults || []).map((t) => ({ status: t.status, message: t.message }));
  // Errors (connection refused, unknown host...) come back as ERROR test results.
  const errorTest = tests.find((t) => t.status === 'ERROR');
  const contentType = response?.contentType?.mimeType || headerValue(response?.headers, 'content-type');
  const body = response ? cut(response.prettyPrintBody || bodyText(response.rawBody ?? response.body, contentType)) : { text: '', truncated: false };
  const requestBody = cut(bodyText(request.body, headerValue(request.headers, 'content-type')));
  return {
    ...info,
    method: request.method || info.method,
    url: request.url || info.url,
    status: response?.statusCode ?? null,
    statusText: response?.statusMessage || '',
    httpVersion: response?.httpVersion || null,
    ok: !!response && !tests.some((t) => t.status === 'FAILED' || t.status === 'ERROR'),
    duration: processed.duration != null ? Math.round(processed.duration) : null,
    timings: response?.timings || null,
    request: { method: request.method || info.method, url: request.url || info.url, headers: request.headers || {}, body: requestBody.text },
    response: response ? { headers: response.headers || {}, contentType: contentType || null, body: body.text, truncated: body.truncated, size: response.rawBody?.length ?? Buffer.byteLength(body.text) } : null,
    tests: tests.filter((t, i) => !(t.status === 'ERROR' && tests.findIndex((u) => u.message === t.message) !== i)),
    error: response ? null : errorTest?.message || (processed.disabled ? 'The request is disabled.' : 'No response.'),
    curl: toCurl(request),
  };
}

async function send({ file, content, root, line, index, name, all = false, environment = null }) {
  const h = httpyac();
  await shellEnv.ready;
  const httpFile = await parse(file, content, root);
  if (!requestsOf(httpFile).length) throw new Error('No requests in this file.');
  const processed = [];
  const logs = [];
  const log = (level) => (...args) => logs.push(`${level ? `${level}: ` : ''}${args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(' ')}`);
  // Cancel aborts requests in flight: httpyac registers a disconnect callback per request.
  const state = { canceled: false, listeners: new Set() };
  running = state;
  const context = {
    httpFile,
    processedHttpRegions: processed,
    variables: variablesFor(file, environment),
    activeEnvironment: environment ? [environment] : undefined,
    progress: {
      isCanceled: () => state.canceled,
      register: (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      report: () => {},
    },
    scriptConsole: { options: {}, info: log(''), log: log(''), warn: log('warn'), error: log('error'), debug: () => {}, trace: () => {}, logPriority: () => {}, clear: () => {} },
  };
  const started = Date.now();
  try {
    if (all) await h.send(context);
    else await h.send({ ...context, httpRegion: findRequest(httpFile, { line, index, name }).region });
  } finally {
    if (running === state) running = null;
  }
  return {
    file,
    all,
    environment,
    canceled: state.canceled,
    duration: Date.now() - started,
    results: processed.filter((p) => !p.isGlobal).map((p) => result(p, httpFile)),
    logs: logs.slice(-200),
  };
}

/** A request with its variables replaced, as cURL, without sending it. */
async function curl({ file, content, root, line, index, name, environment = null }) {
  const h = httpyac();
  const httpFile = await parse(file, content, root);
  const { region } = findRequest(httpFile, { line, index, name });
  const clone = region.clone();
  let captured = null;
  clone.hooks.onRequest.addHook('longhand-curl', (request) => {
    captured = { ...request, headers: { ...(request.headers || {}) } };
    return h.HookCancel;
  });
  try {
    await h.send({ httpFile, httpRegion: clone, processedHttpRegions: [], variables: { ...variablesFor(file, environment) }, activeEnvironment: environment ? [environment] : undefined });
  } catch {
    /* fall back to the request as written */
  }
  // Variables that could not be resolved (a response not fetched yet) stay as {{...}}.
  return { curl: toCurl(captured || region.request), resolved: !!captured };
}

function registerHttpService() {
  ipcMain.handle('http:requests', async (_e, { file, content, root }) => {
    const httpFile = await parse(file, content, root);
    const environments = await httpyac()
      .getEnvironments({ httpFile })
      .catch(() => []);
    return { requests: requestsOf(httpFile).map((r, i) => describeRegion(r, i)), environments: [...new Set(environments)].filter((e) => e && e !== '$shared') };
  });
  ipcMain.handle('http:send', (_e, options) => send(options));
  ipcMain.handle('http:curl', (_e, options) => curl(options));
  ipcMain.handle('http:cancel', () => {
    if (!running) return false;
    running.canceled = true;
    for (const listener of running.listeners) {
      try {
        listener();
      } catch {
        /* already finished */
      }
    }
    return true;
  });
  ipcMain.handle('http:reset', (_e, file) => (file ? sessions.delete(file) : sessions.clear()));
}

module.exports = { registerHttpService, toCurl };
