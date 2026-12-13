// Debug Adapter Protocol, client side. A DapSession talks to one adapter connection that
// the main process opened (src/main/services/dap.js): requests with responses, events,
// and the adapter's own requests to us ("reverse requests": runInTerminal, startDebugging).
const api = window.longhand;
const sessions = new Map(); // channel id -> session

api.dap.onMessage((id, json) => sessions.get(id)?.receive(json));
api.dap.onClosed((id, reason) => sessions.get(id)?.closed(reason));

export class DapSession {
  constructor(channelId, { name, type, parent = null, reverseRequests = {} }) {
    this.channelId = channelId;
    this.name = name;
    this.type = type;
    this.parent = parent;
    this.children = [];
    this.reverseRequests = reverseRequests;
    this.seq = 1;
    this.pending = new Map(); // seq -> { resolve, reject, command, timer }
    this.listeners = new Map(); // event -> Set
    this.capabilities = {};
    this.ended = false;
    sessions.set(channelId, this);
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
    return () => this.listeners.get(event)?.delete(listener);
  }

  emit(event, body) {
    this.listeners.get(event)?.forEach((l) => l(body, this));
    this.listeners.get('*')?.forEach((l) => l(event, body, this));
  }

  /** Resolves with the event body the next time `event` arrives (or rejects after `timeout` ms). */
  waitFor(event, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const off = this.on(event, (body) => {
        clearTimeout(timer);
        off();
        resolve(body);
      });
      const timer = setTimeout(() => {
        off();
        reject(new Error(`The debugger did not send "${event}" in time.`));
      }, timeout);
    });
  }

  send(message) {
    if (this.ended) return;
    api.dap.send(this.channelId, JSON.stringify(message));
  }

  request(command, args = {}, timeout = 30000) {
    if (this.ended) return Promise.reject(new Error('The debug session has ended.'));
    const seq = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = timeout
        ? setTimeout(() => {
            this.pending.delete(seq);
            reject(new Error(`The debugger did not answer "${command}" in time.`));
          }, timeout)
        : null;
      this.pending.set(seq, { resolve, reject, command, timer });
      this.send({ seq, type: 'request', command, arguments: args });
    });
  }

  respond(request, body, error) {
    this.send({
      seq: this.seq++,
      type: 'response',
      request_seq: request.seq,
      command: request.command,
      success: !error,
      ...(error ? { message: error } : {}),
      body: body || {},
    });
  }

  receive(json) {
    let message;
    try {
      message = JSON.parse(json);
    } catch {
      return;
    }
    if (message.type === 'response') {
      const p = this.pending.get(message.request_seq);
      if (!p) return;
      this.pending.delete(message.request_seq);
      clearTimeout(p.timer);
      if (message.success) p.resolve(message.body || {});
      else p.reject(new Error(message.body?.error?.format || message.message || `"${p.command}" failed.`));
    } else if (message.type === 'event') {
      this.emit(message.event, message.body || {});
    } else if (message.type === 'request') {
      const handler = this.reverseRequests[message.command];
      if (!handler) return this.respond(message, null, `Longhand does not support "${message.command}".`);
      Promise.resolve()
        .then(() => handler(message.arguments || {}, this))
        .then(
          (body) => this.respond(message, body),
          (err) => this.respond(message, null, err.message)
        );
    }
  }

  closed(reason) {
    if (this.ended) return;
    this.ended = true;
    sessions.delete(this.channelId);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason || 'The debug adapter closed the connection.'));
    }
    this.pending.clear();
    this.emit('_closed', { reason });
  }

  close() {
    if (!this.ended) api.dap.close(this.channelId);
    this.closed(null);
  }
}
