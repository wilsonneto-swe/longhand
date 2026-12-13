/**
 * What a link on a shape is (session.ts opens it). Excalidraw's link field keeps a link as it was typed.
 */

/** A link with a scheme (https:, mailto:, ...) opens outside the drawing; a dangerous one never opens. */
export const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
export const BLOCKED_SCHEME = /^(about|javascript|data|vbscript|file):/i;

/**
 * A web address typed without https://: www.example.com, example.com/docs, or a bare domain with a common ending. It
 * opens in the browser.
 */
export const WEB_ADDRESS =
  /^(www\.[\w-]+(\.[\w-]+)+|[\w-]+(\.[\w-]+)*\.[a-z]{2,}\/|[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|edu|gov)$)/i;
