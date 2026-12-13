// HTTP results in the workbench:
//  - HttpResultsPanel (a tab of the bottom panel): the requests of the last run, one per row
//    with status, time and the error or the failed tests; click one to see it and go to it;
//  - HttpResponsePane (next to the .http editor): the selected
//    request's Response (highlighted body), Headers, Request, Tests, Timings and cURL.
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { StreamLanguage, syntaxHighlighting, foldGutter } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { longhandTheme, longhandHighlightStyle } from '../editor/theme.js';

const TABS = ['Response', 'Headers', 'Request', 'Tests', 'Timings', 'cURL'];
const xmlLanguage = StreamLanguage.define(xml);
const WIDTH_KEY = 'longhand.http.responseWidth';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, title, onClick, icon) {
  const b = el('button', 'http-button');
  if (icon) b.append(el('span', `codicon codicon-${icon}`));
  if (label) b.append(document.createTextNode(label));
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

const size = (bytes) => (bytes == null ? '' : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const statusClass = (r) => (r.error || r.status >= 500 ? 'error' : r.status >= 400 || !r.ok ? 'warning' : 'ok');

/** Why a result is not ok, in a few words (shown under it in the list). */
function problem(r) {
  if (r.error) return r.error.split('\n')[0];
  const failed = r.tests.filter((t) => t.status !== 'SUCCESS');
  if (failed.length) return `${failed.length} of ${r.tests.length} tests failed: ${failed.map((t) => t.message).join(', ')}`;
  return '';
}

function headersTable(headers) {
  const table = el('div', 'http-headers');
  for (const [name, value] of Object.entries(headers || {})) {
    for (const v of [].concat(value)) {
      const row = el('div', 'http-header');
      row.append(el('span', 'http-header-name', name), el('span', 'http-header-value', String(v)));
      table.append(row);
    }
  }
  if (!table.childElementCount) table.append(el('div', 'http-empty', 'No headers.'));
  return table;
}

/** The bottom panel: the run's requests (navigation) and what went wrong. */
export class HttpResultsPanel {
  /** actions: { sendAll(), reveal(result), selectEnvironment(), cancel() } */
  constructor({ service, actions }) {
    this.service = service;
    this.actions = actions;
    this.root = document.getElementById('http-view');
    this.toolbar = el('div', 'http-toolbar');
    this.envButton = button('No Environment', 'Environment (variables from .env, http-client.env.json, httpyac config)', () => actions.selectEnvironment(), 'server-environment');
    this.sendAllButton = button('Send All', 'Send every request of the active .http file', () => actions.sendAll(), 'run-all');
    this.cancelButton = button('Cancel', 'Cancel the running requests', () => actions.cancel(), 'debug-stop');
    this.summary = el('span', 'http-summary');
    this.toolbar.append(this.envButton, this.sendAllButton, this.cancelButton, this.summary);
    this.list = el('div', 'http-list');
    this.list.tabIndex = 0;
    this.root.append(this.toolbar, this.list);
    this.list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      this.service.select(this.service.selected + (e.key === 'ArrowDown' ? 1 : -1));
      const r = this.service.results[this.service.selected];
      if (r) this.actions.reveal(r);
    });
    service.on('results', () => this.render());
    service.on('select', () => this.render());
    service.on('running', () => this.renderToolbar());
    service.on('environment', () => this.renderToolbar());
    this.render();
  }

  renderToolbar() {
    const env = this.service.environment;
    this.envButton.lastChild.textContent = env ? `Environment: ${env}` : 'No Environment';
    this.cancelButton.classList.toggle('hidden', !this.service.running);
    this.sendAllButton.disabled = this.service.running;
    const run = this.service.run;
    const results = this.service.results;
    if (this.service.running) this.summary.textContent = 'Sending...';
    else if (run) {
      const failed = results.filter((r) => !r.ok).length;
      this.summary.textContent = `${results.length} request${results.length === 1 ? '' : 's'} · ${results.length - failed} ok${failed ? ` · ${failed} failed` : ''} · ${run.duration} ms${run.canceled ? ' · canceled' : ''}`;
    } else this.summary.textContent = '';
  }

  render() {
    this.renderToolbar();
    const results = this.service.results;
    if (!results.length) {
      this.list.replaceChildren(el('div', 'http-empty', 'Open a .http or .rest file and click "▶ Send Request" above a request (⌥⌘R), or "Send All" to run the whole file. Responses open next to the file.'));
      return;
    }
    this.list.replaceChildren(
      ...results.map((r, i) => {
        const row = el('div', `http-item ${statusClass(r)}`);
        row.classList.toggle('selected', i === this.service.selected);
        const line = el('div', 'http-item-line');
        line.append(
          el('span', 'http-item-method', r.method),
          el('span', 'http-item-name', r.name || r.title || ''),
          el('span', 'http-item-url', r.url),
          el('span', `http-item-status ${statusClass(r)}`, r.error ? 'Error' : `${r.status} ${r.statusText || ''}`.trim()),
          el('span', 'http-item-time', r.duration != null ? `${r.duration} ms` : '')
        );
        row.append(line);
        const why = problem(r);
        if (why) row.append(el('div', 'http-item-problem', why));
        row.title = `${r.method} ${r.url}`;
        row.addEventListener('click', () => {
          this.service.select(i);
          this.actions.reveal(r);
        });
        return row;
      })
    );
    this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }
}

/** Next to the .http editor: the selected request and its response. */
export class HttpResponsePane {
  /** actions: { resend(result), copy(text, what), openInEditor(result), close() } */
  constructor({ service, actions }) {
    this.service = service;
    this.actions = actions;
    this.tab = 'Response';
    this.root = document.getElementById('http-response');
    this.sash = document.getElementById('http-response-sash');
    this.bodyEl = el('div', 'http-body');
    // The body viewer: a read-only editor (highlighting, folding, selection, Cmd+F).
    this.bodyView = new EditorView({ parent: this.bodyEl, state: this.bodyState('', null) });
    this.installSash();
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved > 0) this.root.style.width = `${saved}px`;
    service.on('results', () => this.render());
    service.on('select', () => this.render());
  }

  bodyState(text, contentType) {
    const language = /json/i.test(contentType || '') ? json() : /xml|html/i.test(contentType || '') ? xmlLanguage : [];
    return EditorState.create({
      doc: text,
      extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(), foldGutter(), syntaxHighlighting(longhandHighlightStyle), longhandTheme, language, EditorView.lineWrapping],
    });
  }

  setVisible(visible) {
    this.root.classList.toggle('hidden', !visible);
    this.sash.classList.toggle('hidden', !visible);
    if (visible) requestAnimationFrame(() => this.bodyView.requestMeasure());
  }

  installSash() {
    this.sash.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.sash.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startWidth = this.root.getBoundingClientRect().width;
      const max = () => this.root.parentElement.getBoundingClientRect().width - 200;
      document.body.classList.add('sash-dragging-x');
      const move = (ev) => {
        const width = Math.round(Math.min(Math.max(startWidth - (ev.clientX - startX), 240), max()));
        this.root.style.width = `${width}px`;
      };
      const up = () => {
        this.sash.removeEventListener('pointermove', move);
        this.sash.removeEventListener('pointerup', up);
        document.body.classList.remove('sash-dragging-x');
        localStorage.setItem(WIDTH_KEY, String(Math.round(this.root.getBoundingClientRect().width)));
        this.bodyView.requestMeasure();
      };
      this.sash.addEventListener('pointermove', move);
      this.sash.addEventListener('pointerup', up);
    });
  }

  render() {
    const r = this.service.results[this.service.selected];
    if (!r) {
      this.root.replaceChildren();
      return;
    }
    const head = el('div', 'http-detail-head');
    const status = el('span', `http-status ${statusClass(r)}`, r.error ? 'Error' : `${r.status} ${r.statusText || ''}`.trim());
    const meta = el('span', 'http-meta', [r.duration != null ? `${r.duration} ms` : '', r.response ? size(r.response.size) : ''].filter(Boolean).join(' · '));
    const close = button('', 'Close the response', () => this.actions.close(), 'close');
    close.classList.add('http-close');
    head.append(status, meta, el('span', 'http-spacer'), close);
    const url = el('div', 'http-url', `${r.method} ${r.url}`);
    url.title = url.textContent;
    const actions = el('div', 'http-actions');
    actions.append(
      button('Resend', 'Send this request again', () => this.actions.resend(r), 'refresh'),
      button('Copy as cURL', 'Copy the request as a cURL command', () => this.actions.copy(r.curl, 'cURL'), 'copy'),
      button('Copy Body', 'Copy the response body', () => this.actions.copy(r.response?.body || '', 'body'), 'clippy'),
      button('Open in Editor', 'Open the response body in an editor tab', () => this.actions.openInEditor(r), 'go-to-file')
    );

    const tabs = el('div', 'http-tabs');
    for (const name of TABS) {
      const count = name === 'Tests' && r.tests.length ? ` (${r.tests.filter((t) => t.status === 'SUCCESS').length}/${r.tests.length})` : name === 'Headers' && r.response ? ` (${Object.keys(r.response.headers).length})` : '';
      const tab = el('button', 'http-tab', `${name}${count}`);
      tab.dataset.tab = name;
      tab.classList.toggle('active', name === this.tab);
      if (name === 'Tests' && r.tests.some((t) => t.status !== 'SUCCESS')) tab.classList.add('failed');
      tab.addEventListener('click', () => {
        this.tab = name;
        this.render();
      });
      tabs.append(tab);
    }

    const content = el('div', 'http-content');
    content.dataset.tab = this.tab;
    if (this.tab === 'Response') {
      if (r.error && !r.response) content.append(el('div', 'http-error', r.error));
      else {
        this.bodyView.setState(this.bodyState(r.response?.body || '', r.response?.contentType));
        content.append(this.bodyEl);
        requestAnimationFrame(() => this.bodyView.requestMeasure());
      }
    } else if (this.tab === 'Headers') content.append(r.response ? headersTable(r.response.headers) : el('div', 'http-empty', 'No response.'));
    else if (this.tab === 'Request') {
      content.append(el('div', 'http-request-line', `${r.request.method} ${r.request.url}`), headersTable(r.request.headers));
      if (r.request.body) content.append(el('pre', 'http-pre', r.request.body));
    } else if (this.tab === 'Tests') {
      if (!r.tests.length) content.append(el('div', 'http-empty', 'No tests. Add lines like "?? status == 200" or "?? body id == 1" after a request.'));
      for (const t of r.tests) {
        const row = el('div', `http-test ${t.status === 'SUCCESS' ? 'ok' : 'failed'}`);
        row.append(el('span', `codicon codicon-${t.status === 'SUCCESS' ? 'pass' : t.status === 'SKIPPED' ? 'circle-slash' : 'error'}`), el('span', null, t.message));
        content.append(row);
      }
    } else if (this.tab === 'Timings') {
      const table = el('div', 'http-headers');
      for (const [name, value] of Object.entries(r.timings || {})) {
        if (value == null) continue;
        const row = el('div', 'http-header');
        row.append(el('span', 'http-header-name', name), el('span', 'http-header-value', `${Math.round(value)} ms`));
        table.append(row);
      }
      if (!table.childElementCount) table.append(el('div', 'http-empty', 'No timings.'));
      content.append(table);
    } else if (this.tab === 'cURL') {
      content.append(el('pre', 'http-pre', r.curl || ''), button('Copy', 'Copy the cURL command', () => this.actions.copy(r.curl, 'cURL'), 'copy'));
    }
    this.root.replaceChildren(head, url, actions, tabs, content);
  }
}
