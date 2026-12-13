// Bundles the renderer (workbench) with esbuild into out/renderer.
// The main process and preload are plain CommonJS and run unbundled.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const outdir = 'out/renderer';

fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });
fs.copyFileSync('src/renderer/index.html', path.join(outdir, 'index.html'));

const ctx = await esbuild.context({
  entryPoints: { workbench: 'src/renderer/workbench.js' },
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  outdir,
  sourcemap: 'linked',
  minify: !watch,
  loader: { '.ttf': 'file', '.woff2': 'file', '.woff': 'file' },
  assetNames: '[name]',
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
