// file:// URIs, as language servers and Claude Code use them, to and from paths.
const isWindowsPath = (p) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');

export function pathToUri(path) {
  let p = path.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(p)) p = `/${p[0].toLowerCase()}${p.slice(1)}`;
  // Encode each segment (spaces, #, ?, %, non-ASCII...), but keep the drive colon.
  const encoded = p
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
    .replace(/^\/([a-z])%3A/i, '/$1:');
  return `file://${encoded}`;
}

export function uriToPath(uri) {
  if (!uri) return null;
  if (!/^file:/i.test(uri)) return uri.startsWith('/') || isWindowsPath(uri) ? uri : null;
  let p = decodeURIComponent(uri.replace(/^file:\/\/(localhost)?/i, ''));
  if (/^\/[A-Za-z]:/.test(p)) p = `${p[1].toUpperCase()}${p.slice(2)}`.replace(/\//g, '\\');
  return p;
}

/** Same file? (URIs from servers may encode or case drive letters differently.) */
export function sameUri(a, b) {
  if (a === b) return true;
  const pa = uriToPath(a);
  const pb = uriToPath(b);
  if (!pa || !pb) return false;
  return isWindowsPath(pa) ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}
