// Command registry + keybinding service: every action is
// a command id; keybindings, menus, and buttons all just run commands.
//
// Keybindings are dispatched in the capture phase on `window`, so they work no
// matter what has focus (CodeMirror, xterm.js, the explorer...). A `when`
// predicate can scope a binding (e.g. only when the terminal is focused).

export const isMac = /Mac/i.test(navigator.platform);

const commands = new Map();
const keybindings = [];
let lastKeybinding = { command: null, time: 0 };

export function registerCommand(id, handler) {
  commands.set(id, handler);
}

export function executeCommand(id, ...args) {
  const handler = commands.get(id);
  if (!handler) {
    console.warn(`[commands] unknown command: ${id}`);
    return undefined;
  }
  try {
    return handler(...args);
  } catch (err) {
    console.error(`[commands] ${id} failed`, err);
    return undefined;
  }
}

/**
 * key:  "mod+b", "ctrl+`", "ctrl+shift+`" ... `mod` is Cmd on macOS, Ctrl elsewhere.
 * mac:  optional macOS-specific key.
 * when: optional predicate; the binding only applies while it returns true.
 */
export function registerKeybinding({ key, mac, command, when, args }) {
  const k = isMac && mac ? mac : key;
  if (!k) return;
  keybindings.push({ key: normalize(k), command, when, args });
}

const MODIFIER_ORDER = ['ctrl', 'shift', 'alt', 'meta'];

function normalize(binding) {
  const mods = new Set();
  let key = '';
  for (const part of binding.toLowerCase().split('+')) {
    if (part === 'mod') mods.add(isMac ? 'meta' : 'ctrl');
    else if (part === 'cmd' || part === 'meta') mods.add('meta');
    else if (part === 'ctrl' || part === 'shift' || part === 'alt') mods.add(part);
    else key = part;
  }
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), key].join('+');
}

const CODE_KEYS = {
  Backquote: '`',
  Tab: 'tab',
  Escape: 'escape',
  Enter: 'enter',
  Space: 'space',
  Backspace: 'backspace',
  Delete: 'delete',
  Slash: '/',
  Backslash: '\\',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  BracketLeft: '[',
  BracketRight: ']',
};

// On a Mac, Option and a letter type a character. When people need that one (the same letter
// with an accent, like ⌥Z for "ż" on a Polish keyboard, or an ASCII symbol, like ">" on a
// Hungarian one), the key is text, not a shortcut.
function typesText(event) {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.key.length !== 1) return false;
  const [letter, accent] = event.key.normalize('NFD');
  return /[!-/:-@[-`{-~]/.test(event.key) || (!!accent && event.code === `Key${letter.toUpperCase()}`);
}

// Physical keys for punctuation (so Ctrl+Shift+` is not seen as "~"), the
// produced character for letters/digits (so non-QWERTY layouts work).
function keyOf(event) {
  if (CODE_KEYS[event.code]) return CODE_KEYS[event.code];
  const k = event.key;
  if (typesText(event)) return k;
  if (k.length === 1 && /[a-z0-9]/i.test(k)) return k.toLowerCase();
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(event.code)) return event.code.slice(5);
  return k.toLowerCase();
}

function eventToKey(event) {
  const mods = [];
  if (event.ctrlKey) mods.push('ctrl');
  if (event.shiftKey) mods.push('shift');
  if (event.altKey) mods.push('alt');
  if (event.metaKey) mods.push('meta');
  return [...mods, keyOf(event)].join('+');
}

window.addEventListener(
  'keydown',
  (event) => {
    if (event.isComposing || ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
    const key = eventToKey(event);
    // Later registrations win, like user keybindings overriding defaults.
    for (let i = keybindings.length - 1; i >= 0; i--) {
      const kb = keybindings[i];
      if (kb.key !== key || (kb.when && !kb.when())) continue;
      event.preventDefault();
      event.stopPropagation();
      lastKeybinding = { command: kb.command, time: performance.now() };
      executeCommand(kb.command, ...(kb.args || []));
      return;
    }
  },
  true
);

// Commands coming from the native menu. If the same command was just run by a
// keybinding (some platforms deliver both), run it only once.
window.longhand.menu.onCommand((id) => {
  if (lastKeybinding.command === id && performance.now() - lastKeybinding.time < 300) return;
  executeCommand(id);
});

const MAC_SYMBOLS = { ctrl: '⌃', shift: '⇧', alt: '⌥', meta: '⌘' };
const PC_NAMES = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Win' };
const KEY_LABELS = { '`': '`', tab: 'Tab', escape: 'Esc', enter: 'Enter', space: 'Space', backspace: '⌫', delete: 'Delete' };

/** Human readable label of the first keybinding for a command, e.g. "⌘B" or "Ctrl+B". */
export function keybindingLabel(command) {
  const kb = keybindings.find((k) => k.command === command);
  if (!kb) return '';
  const parts = kb.key.split('+');
  const key = parts.pop();
  const keyLabel = KEY_LABELS[key] || key.toUpperCase();
  return isMac ? parts.map((m) => MAC_SYMBOLS[m]).join('') + keyLabel : [...parts.map((m) => PC_NAMES[m]), keyLabel].join('+');
}
