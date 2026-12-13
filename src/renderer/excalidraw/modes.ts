/**
 * MODES: the kinds of drawing the toolbar is made for (figure-tools.tsx), which the host keeps for the user: the
 * plugin in its settings (data.json), the web version in the browser. No Excalidraw here, so that the plugin's
 * settings tab can list the modes without loading the editor. A mode has:
 *  - its figures, in the order the toolbar's menu lists them;
 *  - its main ones (bar), which the toolbar shows in one bar after Excalidraw's rectangle, as many as fit.
 * The menu before Excalidraw's "More tools" has every other figure, the mode's own first, then the other modes'.
 * System design is the only mode so far. Another kind of drawing (UI/UX, say) is one more mode here, with its own
 * figures; with more than one, the toolbar ends with a button that switches them, and the settings have a dropdown.
 */
import type { FigureKind } from './figures';

export interface ToolbarModeSpec {
  title: string;
  /** The mode's figures, in the order the toolbar's menu lists them. */
  figures: readonly FigureKind[];
  /** Its main figures, which the toolbar shows, in its order. */
  bar: readonly FigureKind[];
}

export const TOOLBAR_MODES = {
  'system-design': {
    title: 'System design',
    // Data, messages, clients and AI.
    figures: [
      ...['database', 'table'],
      ...['message', 'event', 'queue', 'topic', 'stream'],
      ...['user', 'phone', 'browser'],
      ...['model', 'network', 'llm', 'agent', 'loop'],
    ],
    bar: ['database', 'message', 'event', 'queue', 'topic', 'user', 'phone', 'browser', 'llm', 'agent'],
  },
} as const satisfies Record<string, ToolbarModeSpec>;

export type ToolbarMode = keyof typeof TOOLBAR_MODES;
export const TOOLBAR_MODE_IDS = Object.keys(TOOLBAR_MODES) as ToolbarMode[];
export const DEFAULT_TOOLBAR_MODE: ToolbarMode = 'system-design';

export const isToolbarMode = (value: unknown): value is ToolbarMode =>
  typeof value === 'string' && Object.hasOwn(TOOLBAR_MODES, value);
