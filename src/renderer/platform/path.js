// Minimal path helpers for the renderer (which has no Node `path` module).
let sep = '/';

export function setSeparator(value) {
  sep = value;
}

export function basename(p) {
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

export function dirname(p) {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (i < 0) return p;
  const dir = p.slice(0, i);
  if (!dir) return sep; // "/foo" -> "/"
  return /^[A-Za-z]:$/.test(dir) ? dir + sep : dir; // "C:\foo" -> "C:\"
}

export function join(dir, name) {
  return dir.endsWith('/') || dir.endsWith('\\') ? dir + name : dir + sep + name;
}

export function isEqualOrParent(child, parent) {
  if (child === parent) return true;
  const prefix = parent.endsWith('/') || parent.endsWith('\\') ? parent : parent + sep;
  return child.startsWith(prefix);
}

export function relative(from, to) {
  if (!isEqualOrParent(to, from)) return to;
  return to.slice(from.length).replace(/^[\\/]/, '');
}

export function isAbsolute(p) {
  return p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Resolve `p` against `base` (unless it is absolute) and collapse "." and ".." segments. */
export function resolve(base, p) {
  const full = isAbsolute(p) || !base ? p : join(base, p);
  const drive = /^[A-Za-z]:/.exec(full)?.[0] || '';
  const rest = full.slice(drive.length);
  const parts = [];
  for (const part of rest.split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return drive + (/^[\\/]/.test(rest) ? sep : '') + parts.join(sep);
}
