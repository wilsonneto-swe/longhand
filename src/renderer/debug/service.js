// Debugging with open-source debug adapters (DAP):
//   .NET          netcoredbg (Samsung)          stdio
//   Python        debugpy (Microsoft)           stdio, or the port of `debugpy --listen`
//   JavaScript/TS js-debug (Microsoft)          a local DAP server, one connection per target
//
// Several sessions can run at once (a Python or JS client and the .NET API it calls, say),
// each with its own adapter. One of them is "focused": the toolbar, Variables, the Debug
// Console input and the current-line marker follow it, and a session that hits a breakpoint
// takes the focus. Breakpoints are kept per file and sent to every session whose language
// they are in. The UI (debug/view.js, console.js, editor.js) and the agent tools call in here.
import { DapSession } from './dap.js';
import { basename, dirname, isEqualOrParent } from '../platform/path.js';

const api = window.longhand;

export const ADAPTERS = {
  python: { adapter: 'debugpy', adapterID: 'debugpy', label: 'Python', files: /\.(py|pyw)$/i },
  node: { adapter: 'js-debug', adapterID: 'pwa-node', label: 'Node.js', files: /\.([cm]?[jt]s|[jt]sx)$/i },
  dotnet: { adapter: 'netcoredbg', adapterID: 'coreclr', label: '.NET', files: /\.(cs|fs|vb)$/i },
};

const OUTPUT_LIMIT = 5000;
let nextSessionId = 1;

/** One debug session: a launched or attached program and its adapter connection(s). */
class Session {
  constructor(config) {
    this.id = nextSessionId++;
    this.config = config;
    this.name = config.name;
    this.type = config.type;
    this.state = 'starting'; // starting | running | stopped | ended
    this.daps = []; // DAP connections: the root, then js-debug's child targets
    this.root = null;
    this.stopped = null; // { dap, threads, threadId, reason, description, frames, frameIndex }
    this.adapterPort = null;
    this.compound = config.compound || null; // { name, stopAll }
  }

  get live() {
    return this.state !== 'ended';
  }

  /** The connection to pause: the one that stopped last, else the newest target. */
  target() {
    if (this.stopped) return this.stopped.dap;
    const live = this.daps.filter((d) => !d.ended);
    return live[live.length - 1] || null;
  }
}

export class DebugService {
  /**
   * terminal: TerminalPanel (runInTerminal), getRoot(): the open folder,
   * pickProcess(type): Promise<{ pid, port? } | null> (a picker the workbench shows).
   */
  constructor({ terminal, getRoot, pickProcess }) {
    this.terminal = terminal;
    this.getRoot = getRoot;
    this.pickProcess = pickProcess;
    this.sessions = []; // live sessions
    this.focused = null;
    this.breakpoints = new Map(); // path -> [{ line, condition, enabled, verified, message }]
    this.output = []; // { category, text, session }
    this.currentLine = null; // { path, line, top }
    this.listeners = new Map();
    api.dap.onBuildOutput((text) => this.print('console', text, this.building));
  }

  // --- events ----------------------------------------------------------------------------

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
    return () => this.listeners.get(event)?.delete(listener);
  }

  emit(event, value) {
    this.listeners.get(event)?.forEach((l) => l(value));
  }

  /** inactive (no session), or the focused session's state: starting, running, stopped. */
  get state() {
    if (!this.sessions.length) return 'inactive';
    return this.focused?.state || 'running';
  }

  get active() {
    return this.sessions.length > 0;
  }

  /** Where the focused session is stopped (null while it runs). */
  get stopped() {
    return this.focused?.stopped || null;
  }

  /** The focused session's configuration. */
  get config() {
    return this.focused?.config || this.lastConfig || null;
  }

  changed() {
    this.emit('state', this.state);
  }

  focus(session) {
    if (session && !this.sessions.includes(session)) return;
    this.focused = session || null;
    this.emit('focus', this.focused);
    this.emit('stopped', this.stopped);
    this.selectFrame(this.stopped ? this.stopped.frameIndex : -1);
    this.changed();
  }

  /** A session by name (or id); the focused one when omitted. */
  session(nameOrId) {
    if (nameOrId === undefined || nameOrId === null || nameOrId === '') return this.focused;
    return this.sessions.find((s) => s.id === nameOrId || s.name === nameOrId) || this.sessions.find((s) => s.name.toLowerCase().includes(String(nameOrId).toLowerCase())) || null;
  }

  print(category, text, session = null) {
    if (!text) return;
    const item = { category, text, session: session?.name || null };
    this.output.push(item);
    if (this.output.length > OUTPUT_LIMIT) this.output.splice(0, this.output.length - OUTPUT_LIMIT);
    this.emit('output', item);
  }

  clearOutput() {
    this.output = [];
    this.emit('output', null);
  }

  outputTail(chars = 4000, sessionName = null) {
    const text = this.output
      .filter((o) => o.category !== 'telemetry' && (!sessionName || o.session === sessionName))
      .map((o) => o.text)
      .join('');
    return text.length > chars ? text.slice(-chars) : text;
  }

  // --- starting ------------------------------------------------------------------------------

  /**
   * Launch or attach with a resolved configuration (variables already substituted), next to
   * the sessions already running. Resolves with the session (null if cancelled).
   */
  async start(config) {
    const adapter = ADAPTERS[config.type];
    if (!adapter) throw new Error(`Unknown debug type "${config.type}".`);
    if (!this.active) this.clearOutput();
    const session = new Session(config);
    this.lastConfig = config;
    this.sessions.push(session);
    this.focus(session);
    this.emit('sessions', this.sessions);
    try {
      this.building = session;
      const args = config.request === 'attach' ? await this.attachArguments(config, session) : await this.launchArguments(config, session);
      this.building = null;
      if (!args) {
        this.endSession(session);
        return null;
      }
      this.print('console', `${config.request === 'attach' ? 'Attaching' : 'Starting'}: ${config.name} (${adapter.label})\n`, session);
      // `python -m debugpy --listen` already runs debugpy's adapter on that port: talk to it
      // directly; everything else starts its adapter here.
      const started = args.connect
        ? await api.dap.connect({ port: args.connect.port, host: args.connect.host })
        : await api.dap.start({ adapter: adapter.adapter, root: this.getRoot() || config.cwd, python: config.python });
      session.adapterPort = started.port || null;
      session.root = this.connect(session, started.id, null);
      await this.runConnection(session, session.root, config.request, args);
      if (session.state === 'starting') session.state = 'running';
      this.changed();
      return session;
    } catch (err) {
      this.building = null;
      this.print('stderr', `${err.message}\n`, session);
      await this.stop(session, { siblings: false });
      throw err;
    }
  }

  /** A DAP connection of a session (its root, or a js-debug child target). */
  connect(session, channelId, parent) {
    const dap = new DapSession(channelId, {
      name: session.name,
      type: session.type,
      parent,
      reverseRequests: {
        runInTerminal: (args) => this.runInTerminal(session, args),
        startDebugging: (args, d) => this.startChild(session, args, d),
      },
    });
    dap.session = session;
    dap.on('*', (event, body) => this.onEvent(session, dap, event, body));
    dap.on('_closed', ({ reason }) => this.onConnectionClosed(session, dap, reason));
    session.daps.push(dap);
    if (parent) parent.children.push(dap);
    return dap;
  }

  async runConnection(session, dap, request, args) {
    const adapter = ADAPTERS[session.type];
    const initialized = dap.waitFor('initialized', 120000);
    initialized.catch(() => {});
    dap.capabilities =
      (await dap.request('initialize', {
        clientID: 'longhand',
        clientName: 'Longhand',
        adapterID: adapter.adapterID,
        locale: 'en',
        pathFormat: 'path',
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsVariableType: true,
        supportsRunInTerminalRequest: true,
        supportsStartDebuggingRequest: true,
        supportsArgsCanBeInterpretedByShell: false,
      })) || {};
    // Some adapters answer "launch" only after the configuration is done: don't wait for it yet.
    // An attach that cannot reach its target must fail rather than hang.
    const launched = dap.request(request, args, request === 'attach' ? 30000 : 120000);
    await Promise.race([initialized, launched.then(() => initialized)]);
    await this.configure(session, dap);
    await launched;
  }

  async configure(session, dap) {
    for (const path of this.breakpoints.keys()) await this.sendBreakpoints(session, dap, path);
    const filters = dap.capabilities.exceptionBreakpointFilters;
    if (filters) await dap.request('setExceptionBreakpoints', { filters: filters.filter((f) => f.default).map((f) => f.filter) }).catch(() => {});
    dap.configured = true;
    if (dap.capabilities.supportsConfigurationDoneRequest) await dap.request('configurationDone', {});
  }

  /** js-debug runs every target (the program, its workers, child processes) as a child connection. */
  startChild(session, { request, configuration }, parent) {
    setTimeout(async () => {
      try {
        const { id } = await api.dap.connect({ port: session.adapterPort });
        const child = this.connect(session, id, parent);
        await this.runConnection(session, child, request, configuration);
      } catch (err) {
        if (session.live) this.print('stderr', `Could not start a child debug session: ${err.message}\n`, session);
      }
    });
    return {};
  }

  /** The adapter asks to start the program in a terminal (so it can read input). */
  async runInTerminal(session, { title, cwd, args = [], env = {} }) {
    if (!args.length) throw new Error('Nothing to run.');
    const inst = await this.terminal.create({
      cwd,
      name: session.name || title || 'Debug',
      focus: false,
      command: args[0],
      args: args.slice(1),
      env,
      keepOpen: true,
      isDebug: true,
    });
    if (inst.id == null) throw new Error('Could not start the program in a terminal.');
    return { processId: inst.pid };
  }

  // --- launch / attach arguments ---------------------------------------------------------------

  async launchArguments(config, session) {
    const common = { name: config.name, cwd: config.cwd, env: config.env || {} };
    if (config.type === 'python') {
      if (!config.program && !config.module) throw new Error('Set "program" (or "module") in the configuration.');
      return {
        type: 'python',
        request: 'launch',
        ...common,
        ...(config.module ? { module: config.module } : { program: config.program }),
        args: config.args || [],
        console: config.console || 'integratedTerminal',
        redirectOutput: true,
        justMyCode: config.justMyCode ?? true,
        stopOnEntry: !!config.stopOnEntry,
        ...(config.python ? { python: [config.python] } : {}),
      };
    }
    if (config.type === 'node') {
      if (!config.program) throw new Error('Set "program" in the configuration.');
      return {
        type: 'pwa-node',
        request: 'launch',
        ...common,
        program: config.program,
        args: config.args || [],
        runtimeExecutable: config.runtimeExecutable || 'node',
        runtimeArgs: config.runtimeArgs || [],
        console: config.console || 'integratedTerminal',
        skipFiles: config.skipFiles || ['<node_internals>/**'],
        sourceMaps: true,
        stopOnEntry: !!config.stopOnEntry,
        ...(config.outFiles ? { outFiles: config.outFiles } : {}),
      };
    }
    const program = await this.buildDotnet(config, session);
    return {
      type: 'coreclr',
      request: 'launch',
      ...common,
      program,
      args: config.args || [],
      stopAtEntry: !!config.stopAtEntry,
      console: 'internalConsole',
      justMyCode: config.justMyCode ?? true,
    };
  }

  async attachArguments(config, session) {
    let { processId, port } = config;
    if (processId === '${command:pickProcess}' || (processId == null && port == null)) {
      const picked = await this.pickProcess(config.type);
      if (!picked) return null;
      processId = picked.pid;
      if (picked.port) port = picked.port;
    }
    const common = { name: config.name };
    if (config.type === 'dotnet') {
      if (!processId) throw new Error('Set "processId" to attach to a .NET process.');
      return { type: 'coreclr', request: 'attach', ...common, processId: Number(processId), justMyCode: config.justMyCode ?? true };
    }
    if (config.type === 'node') {
      // Attaching by process id: turn its inspector on first (it then listens on 9229).
      if (!port) {
        this.print('console', `Turning on the inspector of process ${processId}...\n`, session);
        port = await api.dap.enableNodeInspector(Number(processId));
      }
      return {
        type: 'pwa-node',
        request: 'attach',
        ...common,
        port: Number(port),
        address: config.host || config.address || '127.0.0.1',
        skipFiles: config.skipFiles || ['<node_internals>/**'],
        continueOnAttach: true,
        ...(config.cwd ? { cwd: config.cwd } : {}),
      };
    }
    return {
      type: 'python',
      request: 'attach',
      ...common,
      ...(port ? { connect: { host: config.host || '127.0.0.1', port: Number(port) } } : { processId: Number(processId) }),
      justMyCode: config.justMyCode ?? true,
    };
  }

  /** Build a .NET project (or a single .cs file) and return the program to debug. */
  async buildDotnet(config, session) {
    if (config.program && /\.(dll|exe)$/i.test(config.program) && !config.project) return config.program;
    let project = config.project;
    if (project && !/\.(cs|fs|vb)proj$/i.test(project)) project = await findProjectIn(project);
    if (!project && config.program && /\.cs$/i.test(config.program)) project = (await findProjectFor(config.program, this.getRoot())) || config.program;
    if (!project) throw new Error('Set "project" (a .csproj) or "program" (a .dll) in the configuration.');
    const cwd = dirname(project);
    this.print('console', `Building ${basename(project)}...\n`, session);
    const build = await api.dap.dotnetBuild({ project, cwd });
    if (build.error) throw new Error(`Could not build: ${build.error}.`);
    if (build.code !== 0) throw new Error('The build failed: see the errors above.');
    if (config.program && /\.(dll|exe)$/i.test(config.program)) return config.program;
    return api.dap.dotnetTargetPath({ project, cwd });
  }

  // --- events from adapters ------------------------------------------------------------------

  onEvent(session, dap, event, body) {
    switch (event) {
      case 'output':
        if (body.category !== 'telemetry') this.print(body.category || 'console', body.output, session);
        break;
      case 'stopped':
        this.onStopped(session, dap, body);
        break;
      case 'continued':
        if (session.stopped?.dap === dap && (body.allThreadsContinued !== false || session.stopped.threadId === body.threadId)) this.resumed(session);
        break;
      case 'terminated':
        this.onTerminated(session, dap);
        break;
      case 'exited':
        this.print('console', `Process exited with code ${body.exitCode}.\n`, session);
        break;
      case 'breakpoint':
        this.onBreakpointEvent(body);
        break;
      default:
        break;
    }
  }

  async onStopped(session, dap, { reason, threadId, description, text }) {
    let threads = [];
    try {
      threads = (await dap.request('threads', {})).threads || [];
    } catch {
      /* keep going with the thread we know */
    }
    const tid = threadId ?? threads[0]?.id;
    let frames = [];
    try {
      const trace = await dap.request('stackTrace', { threadId: tid, startFrame: 0, levels: 50 });
      frames = (trace.stackFrames || []).map((f) => ({
        id: f.id,
        name: f.name,
        path: f.source?.path || null,
        source: f.source?.name || null,
        line: f.line,
        column: f.column,
        hint: f.presentationHint || f.source?.presentationHint || null,
      }));
    } catch {
      /* no stack */
    }
    if (!session.live) return;
    const first = frames.findIndex((f) => f.path && f.hint !== 'label' && f.hint !== 'deemphasize' && f.hint !== 'subtle');
    session.stopped = { dap, threads, threadId: tid, reason, description: description || text || reason, frames, frameIndex: Math.max(first, 0) };
    session.state = 'stopped';
    // The session that stopped takes the focus.
    this.focus(session);
  }

  selectFrame(index) {
    const s = this.stopped;
    if (!s || index < 0) {
      this.setCurrentLine(null);
      this.emit('frame', null);
      return;
    }
    s.frameIndex = index;
    const frame = s.frames[index];
    this.setCurrentLine(frame?.path ? { path: frame.path, line: frame.line, top: index === 0 } : null);
    this.emit('frame', frame || null);
  }

  setCurrentLine(value) {
    const same = value?.path === this.currentLine?.path && value?.line === this.currentLine?.line && value?.top === this.currentLine?.top;
    this.currentLine = value;
    if (!same) this.emit('currentLine', value);
  }

  resumed(session) {
    session.stopped = null;
    if (session.live) session.state = 'running';
    if (session === this.focused) {
      this.setCurrentLine(null);
      this.emit('stopped', null);
    }
    this.changed();
  }

  async onTerminated(session, dap) {
    if (dap === session.root || !session.root) {
      await this.stop(session);
      return;
    }
    // A child target ended (js-debug): close its connection; the root reports the end.
    try {
      await dap.request('disconnect', { restart: false }, 2000);
    } catch {
      /* already gone */
    }
    dap.close();
  }

  onConnectionClosed(session, dap, reason) {
    session.daps = session.daps.filter((d) => d !== dap);
    if (dap.parent) dap.parent.children = dap.parent.children.filter((c) => c !== dap);
    if (session.stopped?.dap === dap) this.resumed(session);
    if (reason && session.live) this.print('stderr', `${reason}\n`, session);
    if (dap === session.root && !session.stopping) this.stop(session);
  }

  onBreakpointEvent({ breakpoint }) {
    if (!breakpoint?.id) return;
    for (const [path, list] of this.breakpoints) {
      const bp = list.find((b) => b.id === breakpoint.id);
      if (!bp) continue;
      bp.verified = !!breakpoint.verified;
      if (breakpoint.message) bp.message = breakpoint.message;
      this.emit('breakpoints', path);
    }
  }

  // --- controlling ------------------------------------------------------------------------------

  async continue(session = this.focused) {
    const s = session?.stopped;
    if (!s) return;
    this.resumed(session);
    await s.dap.request('continue', { threadId: s.threadId }).catch((err) => this.print('stderr', `${err.message}\n`, session));
  }

  /** kind: next (step over), stepIn, stepOut. */
  async step(kind, session = this.focused) {
    const s = session?.stopped;
    if (!s) return;
    this.resumed(session);
    await s.dap.request(kind, { threadId: s.threadId }).catch((err) => this.print('stderr', `${err.message}\n`, session));
  }

  async pause(session = this.focused) {
    const dap = session?.target();
    if (!dap || session.state !== 'running') return;
    let threadId;
    try {
      threadId = (await dap.request('threads', {})).threads?.[0]?.id;
    } catch {
      /* the adapter picks */
    }
    await dap.request('pause', { threadId: threadId ?? 0 }).catch((err) => this.print('stderr', `${err.message}\n`, session));
  }

  async restart(session = this.focused) {
    if (!session) return null;
    const config = session.config;
    await this.stop(session, { siblings: false });
    return this.start(config);
  }

  /**
   * Stop a session (default: the focused one). A session started by a compound with
   * "stopAll" stops its siblings too.
   */
  async stop(session = this.focused, { siblings = true } = {}) {
    if (!session) return;
    const group = siblings && session.compound?.stopAll ? this.sessions.filter((s) => s.compound?.name === session.compound.name) : [session];
    await Promise.all(group.map((s) => this.stopOne(s)));
  }

  stopAll() {
    return Promise.all([...this.sessions].map((s) => this.stopOne(s)));
  }

  async stopOne(session) {
    if (session.stopping) return session.stopping;
    if (!session.live) return undefined;
    const terminate = session.config.request !== 'attach';
    session.stopping = (async () => {
      for (const dap of [...session.daps].reverse()) {
        if (dap.ended) continue;
        try {
          await dap.request('disconnect', { restart: false, terminateDebuggee: terminate }, 3000);
        } catch {
          /* adapter already gone */
        }
        dap.close();
      }
      this.endSession(session);
    })();
    return session.stopping;
  }

  endSession(session) {
    session.state = 'ended';
    session.stopped = null;
    this.sessions = this.sessions.filter((s) => s !== session);
    if (!this.sessions.length) for (const list of this.breakpoints.values()) for (const bp of list) bp.verified = null;
    this.emit('sessions', this.sessions);
    this.emit('breakpoints', null);
    if (this.focused === session) this.focus(this.sessions.find((s) => s.state === 'stopped') || this.sessions[this.sessions.length - 1] || null);
    else this.changed();
  }

  /**
   * Resolve when a session stops, or when all sessions ended, or after `ms`. Default: any
   * session. With nothing running yet (F5 was just pressed), first wait for one to start.
   */
  waitForStop(ms, session = null) {
    let seen = this.active;
    const settled = () => {
      if (session) return session.state === 'stopped' || !session.live;
      if (this.sessions.some((s) => s.state === 'stopped')) return true;
      if (this.active) {
        seen = true;
        return false;
      }
      return seen;
    };
    if (settled()) return Promise.resolve(this.state);
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        clearTimeout(idle);
        off();
        resolve(this.state);
      };
      const off = this.on('state', () => settled() && finish());
      const timer = setTimeout(finish, ms);
      // Nothing started after all (a failed start, a cancelled picker): don't wait for nothing.
      const idle = setTimeout(() => !seen && finish(), Math.min(ms, 10000));
    });
  }

  // --- inspecting -------------------------------------------------------------------------------

  async scopes(frame, session = this.focused) {
    if (!session?.stopped || !frame) return [];
    return (await session.stopped.dap.request('scopes', { frameId: frame.id })).scopes || [];
  }

  async variables(reference, session = this.focused) {
    if (!session?.stopped || !reference) return [];
    return (await session.stopped.dap.request('variables', { variablesReference: reference })).variables || [];
  }

  async evaluate(expression, { frameIndex, context = 'repl', session = this.focused } = {}) {
    const dap = session?.stopped?.dap || session?.target();
    if (!dap) throw new Error('No debug session.');
    const frame = session.stopped?.frames[frameIndex ?? session.stopped.frameIndex];
    return dap.request('evaluate', { expression, context, ...(frame ? { frameId: frame.id } : {}) });
  }

  /** A plain description of the sessions and of one in detail (default: the focused), for agents. */
  async describe({ frame = null, waitSeconds = 0, session: which = null } = {}) {
    let session = this.session(which);
    if (which && !session) throw new Error(`No debug session "${which}". Sessions: ${this.sessions.map((s) => s.name).join(', ') || 'none'}.`);
    if (waitSeconds > 0 && !this.sessions.some((s) => s.state === 'stopped')) await this.waitForStop(waitSeconds * 1000, which ? session : null);
    session = which ? session : this.focused;
    const result = {
      state: session?.live ? session.state : this.state,
      configuration: session?.name || this.lastConfig?.name || null,
      type: session?.type || this.lastConfig?.type || null,
    };
    if (this.sessions.length > 1 || which) {
      result.sessions = this.sessions.map((s) => {
        const top = s.stopped?.frames[s.stopped.frameIndex];
        return { name: s.name, type: s.type, state: s.state, ...(s === this.focused ? { focused: true } : {}), ...(top ? { stoppedAt: { path: top.path, line: top.line, function: top.name } } : {}) };
      });
    }
    const s = session?.stopped;
    if (s) {
      const index = frame ?? s.frameIndex;
      result.reason = s.reason;
      if (s.description && s.description !== s.reason) result.description = s.description;
      result.threadId = s.threadId;
      result.callStack = s.frames.slice(0, 30).map((f, i) => ({ index: i, name: f.name, path: f.path, line: f.line, column: f.column }));
      result.frame = index;
      const target = s.frames[index];
      if (target) {
        result.variables = {};
        for (const scope of (await this.scopes(target, session).catch(() => [])).filter((sc) => !sc.expensive).slice(0, 3)) {
          const vars = await this.variables(scope.variablesReference, session).catch(() => []);
          result.variables[scope.name] = vars.slice(0, 60).map((v) => ({ name: v.name, value: v.value, ...(v.type ? { type: v.type } : {}) }));
        }
      }
    }
    result.output = this.outputTail(4000, this.sessions.length > 1 && session ? session.name : null);
    result.breakpoints = this.listBreakpoints();
    return result;
  }

  // --- breakpoints ------------------------------------------------------------------------------

  listBreakpoints() {
    const list = [];
    for (const [path, bps] of this.breakpoints) {
      for (const bp of bps) list.push({ path, line: bp.line, ...(bp.condition ? { condition: bp.condition } : {}), enabled: bp.enabled, ...(bp.verified != null ? { verified: bp.verified } : {}) });
    }
    return list;
  }

  breakpointsFor(path) {
    return this.breakpoints.get(path) || [];
  }

  toggleBreakpoint(path, line) {
    const list = this.breakpointsFor(path).slice();
    const index = list.findIndex((b) => b.line === line);
    if (index >= 0) list.splice(index, 1);
    else list.push({ line, condition: null, enabled: true, verified: null });
    this.setBreakpoints(path, list);
  }

  addBreakpoint(path, line, condition = null) {
    const list = this.breakpointsFor(path).filter((b) => b.line !== line);
    list.push({ line, condition: condition || null, enabled: true, verified: null });
    this.setBreakpoints(path, list);
  }

  removeBreakpoint(path, line) {
    this.setBreakpoints(
      path,
      this.breakpointsFor(path).filter((b) => b.line !== line)
    );
  }

  clearBreakpoints() {
    for (const path of [...this.breakpoints.keys()]) this.setBreakpoints(path, []);
  }

  /** Lines moved with edits in the editor: keep conditions, follow the new lines. */
  moveBreakpoints(path, lines) {
    const old = this.breakpointsFor(path);
    if (old.length !== lines.length || old.every((b, i) => b.line === lines[i])) return;
    this.setBreakpoints(
      path,
      old.map((b, i) => ({ ...b, line: lines[i] })),
      { fromEditor: true }
    );
  }

  setBreakpoints(path, list, { fromEditor = false } = {}) {
    const sorted = [...list].sort((a, b) => a.line - b.line);
    if (sorted.length) this.breakpoints.set(path, sorted);
    else this.breakpoints.delete(path);
    // Edits in the editor moved them: the editor already shows them where they are.
    this.emit('breakpoints', fromEditor ? { path, fromEditor: true } : path);
    for (const session of this.sessions) for (const dap of session.daps) if (dap.configured && !dap.ended) this.sendBreakpoints(session, dap, path);
  }

  /** Send a file's breakpoints to a connection, if the file is in the session's language. */
  async sendBreakpoints(session, dap, path) {
    if (!ADAPTERS[session.type].files.test(path)) return;
    const list = this.breakpointsFor(path).filter((b) => b.enabled);
    let response;
    try {
      response = await dap.request('setBreakpoints', {
        source: { path, name: basename(path) },
        breakpoints: list.map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}) })),
        lines: list.map((b) => b.line),
        sourceModified: false,
      });
    } catch {
      return;
    }
    (response.breakpoints || []).forEach((r, i) => {
      if (!list[i]) return;
      // With several sessions of a language, a breakpoint is verified if one of them bound it.
      list[i].verified = !!r.verified || (list[i].verified && this.sessions.filter((s) => s.type === session.type).length > 1);
      list[i].id = r.id;
      list[i].message = r.message || null;
    });
    this.emit('breakpoints', path);
  }
}

// --- .NET projects ----------------------------------------------------------------------------------

async function findProjectIn(dir) {
  try {
    const entries = await api.fs.readDir(dir);
    const projects = entries.filter((e) => !e.isDirectory && /\.(cs|fs|vb)proj$/i.test(e.name));
    return projects.find((p) => p.name.replace(/\.\w+proj$/i, '') === basename(dir))?.path || projects[0]?.path || null;
  } catch {
    return null;
  }
}

/** The .csproj that a .cs file belongs to: the nearest one up the folder tree (inside root). */
async function findProjectFor(file, root) {
  let dir = dirname(file);
  for (let i = 0; i < 20; i++) {
    const project = await findProjectIn(dir);
    if (project) return project;
    const parent = dirname(dir);
    if (parent === dir || (root && !isEqualOrParent(parent, root))) return null;
    dir = parent;
  }
  return null;
}
