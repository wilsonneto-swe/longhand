/**
 * What a link on a shape is, for the plugin's view (view.ts) and the web version (web/drawing.ts). Excalidraw's link
 * field keeps a link as it was typed.
 */

/** A link with a scheme (https:, mailto:, obsidian:, ...) opens outside the vault; a dangerous one never opens. */
export const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
export const BLOCKED_SCHEME = /^(about|javascript|data|vbscript|file):/i;

/**
 * A web address typed without https://: www.example.com, example.com/docs, or a bare domain with a common ending. In
 * the plugin it opens in the browser unless it names a file in the vault.
 */
export const WEB_ADDRESS =
  /^(www\.[\w-]+(\.[\w-]+)+|[\w-]+(\.[\w-]+)*\.[a-z]{2,}\/|[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|edu|gov)$)/i;
