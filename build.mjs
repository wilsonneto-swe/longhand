// Bundles the renderer with esbuild into out/renderer. The main process and preload are plain CommonJS and run
// unbundled.
// - workbench.js: the app, loaded by index.html.
// - mermaid.js: Mermaid, for diagrams in the Markdown preview; loaded the first time a document has one.
// - excalidraw.js (+ .css): the drawing editor (Excalidraw with React), for .excalidraw files; loaded the first time
//   a drawing opens. scripts/excalidraw-esbuild.mjs keeps it offline and adds the system-design figures.
// Each is one classic script (the page is a file:// page with a strict CSP), so the big two stay out of startup.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { excalidrawPlugins } from './scripts/excalidraw-esbuild.mjs';

const watch = process.argv.includes('--watch');
const outdir = 'out/renderer';

fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });
fs.copyFileSync('src/renderer/index.html', path.join(outdir, 'index.html'));

const common = {
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  outdir,
  minify: !watch,
  loader: { '.ttf': 'file', '.woff2': 'file', '.woff': 'file' },
  assetNames: '[name]',
  logLevel: 'info',
};

const contexts = await Promise.all([
  esbuild.context({ ...common, entryPoints: { workbench: 'src/renderer/workbench.js' }, sourcemap: 'linked' }),
  esbuild.context({ ...common, entryPoints: { mermaid: 'src/renderer/markdown/mermaid-entry.js' }, logLevel: 'warning' }),
  esbuild.context({
    ...common,
    entryPoints: { excalidraw: 'src/renderer/excalidraw/entry.tsx' },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    conditions: ['production'],
    // Excalidraw's stylesheet refers to its interface font by relative URL: inlined, like the fonts the plugin embeds.
    loader: { ...common.loader, '.woff2': 'dataurl' },
    plugins: excalidrawPlugins(),
    logLevel: 'warning',
  }),
]);

if (watch) {
  await Promise.all(contexts.map((ctx) => ctx.watch()));
} else {
  try {
    await Promise.all(contexts.map((ctx) => ctx.rebuild()));
  } finally {
    await Promise.all(contexts.map((ctx) => ctx.dispose()));
  }
}
