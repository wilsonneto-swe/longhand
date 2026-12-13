// HTTP requests in the workbench: sends requests of .http files through httpyac (main process),
// keeps the last run (what the HTTP panel shows), the selected environment, and the results
// drawn next to each request in the editor.
const api = window.longhand;
const ENV_KEY = 'longhand.http.environment';

export class HttpService {
  /** host: { getRoot(), textOf(path) -> unsaved text or null } */
  constructor(host) {
    this.host = host;
    this.run = null; // { file, all, environment, duration, logs, startedAt }
    this.results = [];
    this.selected = 0;
    this.running = false;
    this.listeners = new Map();
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
    return () => this.listeners.get(event)?.delete(listener);
  }

  emit(event, value) {
    this.listeners.get(event)?.forEach((l) => l(value));
  }

  // --- environments (from .env files, http-client.env.json, httpyac.config.js...) ---------

  get environment() {
    try {
      return JSON.parse(localStorage.getItem(ENV_KEY) || '{}')[this.host.getRoot() || ''] || null;
    } catch {
      return null;
    }
  }

  setEnvironment(name) {
    let all = {};
    try {
      all = JSON.parse(localStorage.getItem(ENV_KEY) || '{}');
    } catch {
      /* start over */
    }
    all[this.host.getRoot() || ''] = name || null;
    localStorage.setItem(ENV_KEY, JSON.stringify(all));
    this.emit('environment', name || null);
  }

  options(file) {
    const content = this.host.textOf(file);
    return { file, root: this.host.getRoot() || undefined, ...(content != null ? { content } : {}) };
  }

  /** Requests and environments of a file (its unsaved text included). */
  requests(file) {
    return api.http.requests(this.options(file));
  }

  // --- sending ---------------------------------------------------------------------------

  /**
   * Send the request at `line` (or `index` / `name`), or every request of the file (`all`).
   * Resolves with the run; the HTTP panel shows it.
   */
  async send(file, { line, index, name, all = false, environment } = {}) {
    if (this.running) throw new Error('Requests are already running: wait for them, or cancel them.');
    this.running = true;
    this.emit('running', { file, all });
    try {
      const run = await api.http.send({ ...this.options(file), line, index, name, all, environment: environment === undefined ? this.environment : environment });
      this.run = { file, all, environment: run.environment, duration: run.duration, logs: run.logs, canceled: run.canceled, startedAt: Date.now() };
      this.results = run.results;
      this.selected = all ? Math.max(run.results.findIndex((r) => !r.ok), 0) : Math.max(run.results.length - 1, 0);
      this.emit('results', this.run);
      return run;
    } finally {
      this.running = false;
      this.emit('running', null);
    }
  }

  cancel() {
    return api.http.cancel();
  }

  select(index) {
    if (index < 0 || index >= this.results.length) return;
    this.selected = index;
    this.emit('select', index);
  }

  /** A request as cURL (variables replaced when they can be), without sending it. */
  async curl(file, { line, index, name, environment } = {}) {
    return api.http.curl({ ...this.options(file), line, index, name, environment: environment === undefined ? this.environment : environment });
  }

  /** Forget the variables of earlier responses (a new session). */
  reset(file) {
    return api.http.reset(file || null);
  }

  /** The last results of a file, by request line, for the editor's code lenses. */
  resultsByLine(file) {
    const map = new Map();
    if (this.run?.file !== file) return map;
    for (const r of this.results) map.set(r.line, { status: r.status, statusText: r.statusText, ok: r.ok, duration: r.duration, error: r.error ? r.error.split('\n')[0].slice(0, 80) : null });
    return map;
  }
}

/** A result for agents: the essentials, with bodies cut to `limit` characters. */
export function resultForAgent(r, limit = 20000) {
  const cut = (text) => (text && text.length > limit ? `${text.slice(0, limit)}… (${text.length - limit} more characters)` : text);
  return {
    index: r.index,
    ...(r.name ? { name: r.name } : {}),
    title: r.title,
    line: r.line,
    method: r.method,
    url: r.url,
    status: r.status,
    ...(r.statusText ? { statusText: r.statusText } : {}),
    ok: r.ok,
    ...(r.duration != null ? { durationMs: r.duration } : {}),
    ...(r.error ? { error: r.error } : {}),
    request: { headers: r.request.headers, ...(r.request.body ? { body: cut(r.request.body) } : {}) },
    ...(r.response ? { response: { headers: r.response.headers, contentType: r.response.contentType, size: r.response.size, body: cut(r.response.body) } } : {}),
    ...(r.tests.length ? { tests: r.tests } : {}),
    curl: r.curl,
  };
}
