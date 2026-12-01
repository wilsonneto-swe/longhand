// Layout service: visibility and size of the side bar and the panel, the
// draggable sashes between parts, and persistence of all of it.
const STORAGE_KEY = 'longhand.layout';
const DEFAULTS = { sidebarVisible: true, sidebarWidth: 260, panelVisible: false, panelHeight: 280, panelMaximized: false };
const SIDEBAR_MIN = 170;
const PANEL_MIN = 80;
const EDITOR_MIN = 80;

const $ = (sel) => document.querySelector(sel);

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export class Layout {
  constructor() {
    this.state = load();
    this.listeners = new Set();
    this.sidebar = $('#sidebar');
    this.sidebarSash = $('#sidebar-sash');
    this.panel = $('#panel');
    this.panelSash = $('#panel-sash');
    this.mainColumn = $('#main-column');
    this.activityExplorer = $('#activity-explorer');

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

  get panelVisible() {
    return this.state.panelVisible;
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
    this.activityExplorer.classList.toggle('active', s.sidebarVisible);
    root.setProperty('--sidebar-width', `${this.clampSidebar(s.sidebarWidth)}px`);

    this.panel.classList.toggle('hidden', !s.panelVisible);
    this.panelSash.classList.toggle('hidden', !s.panelVisible || s.panelMaximized);
    this.mainColumn.classList.toggle('panel-maximized', this.panelMaximized);
    root.setProperty('--panel-height', `${this.clampPanel(s.panelHeight)}px`);

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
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
