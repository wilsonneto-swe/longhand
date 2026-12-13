// Layout service: visibility and size of the side bar and the panel, which view each
// shows (side bar: Explorer, Source Control, Run and Debug or Database; panel: Terminal,
// Problems, Debug Console or HTTP), the draggable sashes between parts (the 8px gaps between
// the panels), and persistence of all of it.
const STORAGE_KEY = 'longhand.layout';
const DEFAULTS = { sidebarVisible: true, sidebarWidth: 260, panelVisible: false, panelHeight: 212, panelMaximized: false, panelView: 'terminal' };
const SIDEBAR_MIN = 170;
const PANEL_MIN = 80;
const EDITOR_MIN = 80;

const $ = (sel) => document.querySelector(sel);

function load() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    /* defaults */
  }
  const state = { ...DEFAULTS, ...saved, sidebarView: 'explorer' };
  if (!['terminal', 'debug', 'problems', 'http'].includes(state.panelView)) state.panelView = 'terminal';
  return state;
}

const VIEW_TITLES = { explorer: 'Explorer', scm: 'Source Control', debug: 'Run and Debug', db: 'Database' };

export class Layout {
  constructor() {
    this.state = load();
    this.listeners = new Set();
    this.sidebar = $('#sidebar');
    this.sidebarSash = $('#sidebar-sash');
    this.panel = $('#panel');
    this.panelSash = $('#panel-sash');
    this.mainColumn = $('#main-column');
    this.sidebarTitle = $('#sidebar-title');
    this.activity = { explorer: $('#activity-explorer'), scm: $('#activity-scm'), debug: $('#activity-debug'), db: $('#activity-db') };
    this.views = { explorer: $('#explorer'), scm: $('#scm-view'), debug: $('#debug-view'), db: $('#db-view') };
    this.panelViews = { terminal: $('#terminal-container'), debug: $('#debug-console'), problems: $('#problems-view'), http: $('#http-view') };
    this.panelTabs = { terminal: $('#panel-tab-terminal'), debug: $('#panel-tab-debug'), problems: $('#panel-tab-problems'), http: $('#panel-tab-http') };
    this.terminalActions = $('#terminal-actions');

    this.installSash(this.sidebarSash, 'x', () => this.state.sidebarWidth, (v) => (this.state.sidebarWidth = v), DEFAULTS.sidebarWidth);
    this.installSash(this.panelSash, 'y', () => this.state.panelHeight, (v) => (this.state.panelHeight = v), DEFAULTS.panelHeight);
    window.addEventListener('resize', () => this.apply(false));
    this.apply(false);
  }

  onDidChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get sidebarVisible() {
    return this.state.sidebarVisible;
  }

  /** 'explorer', 'scm', 'debug' or 'db': the view shown in the side bar. */
  get sidebarView() {
    return this.state.sidebarView;
  }

  showView(view) {
    this.state.sidebarView = view;
    this.state.sidebarVisible = true;
    this.apply();
  }

  get panelVisible() {
    return this.state.panelVisible;
  }

  /** 'terminal', 'debug' (Debug Console), 'problems' or 'http'. */
  get panelView() {
    return this.state.panelView;
  }

  showPanel(view) {
    this.state.panelView = view;
    this.state.panelVisible = true;
    this.apply();
  }

  get panelMaximized() {
    return this.state.panelVisible && this.state.panelMaximized;
  }

  setSidebarVisible(visible) {
    this.state.sidebarVisible = visible;
    this.apply();
  }

  setPanelVisible(visible) {
    this.state.panelVisible = visible;
    if (!visible) this.state.panelMaximized = false;
    this.apply();
  }

  toggleMaximizedPanel() {
    this.state.panelMaximized = !this.state.panelMaximized;
    this.apply();
  }

  clampSidebar(width) {
    return Math.round(Math.max(SIDEBAR_MIN, Math.min(width, window.innerWidth * 0.7)));
  }

  clampPanel(height) {
    const available = this.mainColumn.clientHeight || window.innerHeight;
    return Math.round(Math.max(PANEL_MIN, Math.min(height, available - EDITOR_MIN)));
  }

  apply(persist = true) {
    const s = this.state;
    const root = document.documentElement.style;
    this.sidebar.classList.toggle('hidden', !s.sidebarVisible);
    this.sidebarSash.classList.toggle('hidden', !s.sidebarVisible);
    for (const [name, element] of Object.entries(this.views)) element.classList.toggle('hidden', name !== s.sidebarView);
    this.sidebarTitle.textContent = VIEW_TITLES[s.sidebarView];
    for (const [name, element] of Object.entries(this.activity)) element.classList.toggle('active', s.sidebarVisible && s.sidebarView === name);
    document.getElementById('toggle-sidebar-button')?.classList.toggle('active', s.sidebarVisible);
    document.getElementById('toggle-panel-button')?.classList.toggle('active', s.panelVisible);
    root.setProperty('--sidebar-width', `${this.clampSidebar(s.sidebarWidth)}px`);

    this.panel.classList.toggle('hidden', !s.panelVisible);
    this.panelSash.classList.toggle('hidden', !s.panelVisible || s.panelMaximized);
    this.mainColumn.classList.toggle('panel-maximized', this.panelMaximized);
    for (const [name, element] of Object.entries(this.panelViews)) element.classList.toggle('hidden', name !== s.panelView);
    for (const [name, element] of Object.entries(this.panelTabs)) element.classList.toggle('active', name === s.panelView);
    this.terminalActions.classList.toggle('hidden', s.panelView !== 'terminal');
    root.setProperty('--panel-height', `${this.clampPanel(s.panelHeight)}px`);

    if (persist) {
      try {
        const { sidebarView, ...saved } = s;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      } catch {
        /* storage unavailable: layout just won't persist */
      }
    }
    this.listeners.forEach((l) => l(s));
  }

  // Drag to resize; double-click to restore the default size.
  installSash(sash, axis, get, set, defaultSize) {
    sash.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      sash.setPointerCapture(e.pointerId);
      const start = axis === 'x' ? e.clientX : e.clientY;
      const startSize = axis === 'x' ? this.clampSidebar(get()) : this.clampPanel(get());
      document.body.classList.add(axis === 'x' ? 'sash-dragging-x' : 'sash-dragging-y');
      sash.classList.add('active');

      const move = (ev) => {
        const delta = (axis === 'x' ? ev.clientX : ev.clientY) - start;
        // The sidebar grows to the right; the panel grows upwards.
        set(axis === 'x' ? this.clampSidebar(startSize + delta) : this.clampPanel(startSize - delta));
        this.apply(false);
      };
      const up = () => {
        sash.removeEventListener('pointermove', move);
        sash.removeEventListener('pointerup', up);
        sash.removeEventListener('pointercancel', up);
        sash.classList.remove('active');
        document.body.classList.remove('sash-dragging-x', 'sash-dragging-y');
        this.apply();
      };
      sash.addEventListener('pointermove', move);
      sash.addEventListener('pointerup', up);
      sash.addEventListener('pointercancel', up);
    });
    sash.addEventListener('dblclick', () => {
      set(defaultSize);
      this.apply();
    });
  }
}
