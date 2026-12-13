// Quick input: a box at the top of the window to pick from a filtered list
// (quickPick) or type a value (inputBox). Used for references, rename, debug
// configurations, the process picker, git revisions...
let current = null; // { close(value) }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function open({ title, placeholder, value = '', prompt }) {
  current?.close(null);
  const previousFocus = document.activeElement;
  const box = el('div', 'quick-input');
  box.setAttribute('role', 'dialog');
  if (title) box.append(el('div', 'quick-input-title', title));
  const input = el('input', 'quick-input-box');
  input.type = 'text';
  input.spellcheck = false;
  input.placeholder = placeholder || '';
  input.value = value;
  box.append(input);
  const message = el('div', 'quick-input-message', prompt || '');
  message.classList.toggle('hidden', !prompt);
  box.append(message);
  const list = el('div', 'quick-input-list');
  list.setAttribute('role', 'listbox');
  box.append(list);
  document.body.append(box);
  input.focus();
  input.select();

  let resolveFn;
  const promise = new Promise((resolve) => (resolveFn = resolve));
  const onPointer = (e) => {
    if (!box.contains(e.target)) handle.close(null);
  };
  const handle = {
    box,
    input,
    list,
    message,
    promise,
    close(result) {
      if (current !== handle) return;
      current = null;
      box.remove();
      window.removeEventListener('pointerdown', onPointer, true);
      if (previousFocus?.isConnected && previousFocus.focus) previousFocus.focus();
      resolveFn(result);
    },
  };
  setTimeout(() => window.addEventListener('pointerdown', onPointer, true));
  current = handle;
  return handle;
}

function matches(item, query, matchOnDescription) {
  if (!query) return true;
  const q = query.toLowerCase();
  return item.label.toLowerCase().includes(q) || (matchOnDescription && `${item.description || ''} ${item.detail || ''}`.toLowerCase().includes(q));
}

/**
 * Pick one of `items` ([{ label, description, detail, icon }], or a promise of them).
 * Resolves with the item, or null when dismissed.
 */
export function quickPick(items, { title, placeholder, matchOnDescription = true, activeIndex = 0 } = {}) {
  const ui = open({ title, placeholder });
  let all = [];
  let shown = [];
  let selected = 0;

  const render = () => {
    shown = all.filter((item) => matches(item, ui.input.value.trim(), matchOnDescription));
    selected = Math.min(selected, Math.max(shown.length - 1, 0));
    ui.list.replaceChildren(
      ...shown.slice(0, 500).map((item, index) => {
        const row = el('div', 'quick-input-item');
        row.setAttribute('role', 'option');
        row.classList.toggle('selected', index === selected);
        if (item.separator) row.classList.add('separator');
        if (item.icon) row.append(el('span', `codicon codicon-${item.icon}`));
        const text = el('div', 'quick-input-text');
        const first = el('div', 'quick-input-row');
        first.append(el('span', 'quick-input-label', item.label));
        if (item.description) first.append(el('span', 'quick-input-description', item.description));
        text.append(first);
        if (item.detail) text.append(el('div', 'quick-input-detail', item.detail));
        row.append(text);
        row.addEventListener('mousedown', (e) => {
          e.preventDefault();
          ui.close(item);
        });
        return row;
      })
    );
    if (!shown.length) ui.list.append(el('div', 'quick-input-empty', all.length ? 'No matching results' : 'Loading...'));
    ui.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  };

  ui.input.addEventListener('input', () => {
    selected = 0;
    render();
  });
  ui.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      ui.close(shown[selected] || null);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ui.close(null);
    }
  });

  render();
  Promise.resolve(items).then(
    (list) => {
      all = list || [];
      selected = Math.min(activeIndex, Math.max(all.length - 1, 0));
      if (!all.length) {
        ui.list.replaceChildren(el('div', 'quick-input-empty', 'No results'));
        return;
      }
      render();
    },
    (err) => ui.list.replaceChildren(el('div', 'quick-input-empty error', err.message))
  );
  return ui.promise;
}

/** Ask for a value. `validate(value)` returns an error message or null. Resolves null when dismissed. */
export function inputBox({ title, prompt, value = '', placeholder, validate } = {}) {
  const ui = open({ title, prompt, value, placeholder });
  ui.list.remove();
  const check = () => {
    const error = validate?.(ui.input.value) || null;
    ui.message.textContent = error || prompt || '';
    ui.message.classList.toggle('error', !!error);
    ui.message.classList.toggle('hidden', !error && !prompt);
    return !error;
  };
  ui.input.addEventListener('input', check);
  ui.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (check()) ui.close(ui.input.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ui.close(null);
    }
  });
  return ui.promise;
}

/** Close the open quick input, if any (e.g. when an agent takes over). */
export function closeQuickInput() {
  current?.close(null);
}

export const isQuickInputOpen = () => !!current;
