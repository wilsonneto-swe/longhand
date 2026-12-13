// esbuild plugins for the drawing editor's bundle (out/renderer/excalidraw.js): the Excalidraw editor, with React,
// the way Excaliboard (the Excalidraw plugin for Obsidian, github.com/wilsonneto-swe/excaliboard-obsidian) bundles it.
// - FONTS: Excalidraw's fonts are embedded as data: URLs, so the editor never fetches them from its CDN.
// - NO-NETWORK: the places where Excalidraw 0.18.1 goes online by itself are made to stay offline.
// - FIGURES: the toolbar shows the system-design figures (src/renderer/excalidraw/figure-tools.tsx) in the places of
//   Excalidraw's diamond and ellipse.
// - CSP: Longhand's page runs no generated code (no 'unsafe-eval'), so the font subsetting (WebAssembly run through
//   new Function) is replaced, and lodash finds the global object without Function("return this").
// - SIZE: Excalidraw's translations are left out (its interface is in English).
// Each patch must match exactly as many times as expected, or the build fails: a newer Excalidraw needs them checked
// again (pin its version in package.json).
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const EXCALIDRAW_BUILD = /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]/;

/**
 * Excalidraw refers to each font by a relative path ("./fonts/<Family>/<file>.woff2") and fetches it from
 * window.EXCALIDRAW_ASSET_PATH or, failing that, from a CDN. The fonts of its font picker become data: URLs. Xiaolai
 * (the 12 MB CJK hand-drawn font) and Liberation Sans (kept for exports made on Excalidraw's servers; GPL) are left to
 * the system: their paths become "local:" and their metadata gets `local: true`, as Excalidraw marks its emoji font.
 */
const FONT_PATH = /"\.\/fonts\/([A-Za-z]+)\/([\w.-]+\.woff2)"/g;
const LEFT_TO_THE_SYSTEM = new Map([
  ['Xiaolai', 'Xiaolai'],
  ['Liberation', 'Liberation Sans'],
]);
const fontMetadata = (name) => new RegExp(`\\[[\\w$]+(\\.${name}|\\[${JSON.stringify(name)}\\])\\]:\\{metrics:\\{[^{}]*\\},`, 'g');

const OFFLINE = 'new Error("Longhand\'s drawing editor does not go online")';
const AI_PAGE =
  '<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:flex;align-items:center;' +
  'justify-content:center;padding:1em;box-sizing:border-box;font:14px sans-serif;color:#888;text-align:center">' +
  "A web page made by Excalidraw's AI tools. Longhand doesn't show it, since it would load content from the internet." +
  '</body>';

/** NO-NETWORK (see Excaliboard's esbuild.config.mjs for what each one closes). */
const NETWORK_PATCHES = [
  {
    name: 'picture',
    pattern: /(\w+)=>new Promise\(\((\w+),(\w+)\)=>\{let (\w+)=new Image;\4\.onload=\(\)=>\{\2\(\4\)\},\4\.onerror=(\w+)=>\{\3\(\5\)\},\4\.src=\1\}\)/g,
    replace: `$1=>new Promise(($2,$3)=>{let $4=new Image;$4.onload=()=>{$2($4)},$4.onerror=$5=>{$3($5)},/^data:/i.test($1)?$4.src=$1:$3(${OFFLINE})})`,
  },
  { name: 'web page paste', pattern: /(\w+)&&\1\.startsWith\("http"\)&&(\w+)\.push\(\{type:"imageUrl"/g, replace: '!1&&$2.push({type:"imageUrl"' },
  {
    name: 'pasted picture',
    pattern: /try\{(\w+)=await fetch\(\w+\)\}catch\{throw new Error\("Error: failed to fetch image"/g,
    replace: `try{$1=await Promise.reject(${OFFLINE})}catch{throw new Error("Error: failed to fetch image"`,
  },
  { name: 'AI page', pattern: /if\((\w+)\.status==="done"\)\{let (\w+)=\1\.html;/g, replace: `if($1.status==="done"){let $2=${JSON.stringify(AI_PAGE)};` },
  { name: 'AI error', pattern: /(\w+)=\w+\.message\|\|"Generation failed"/g, replace: '$1="Generation failed"' },
  { name: 'SVG picture', pattern: /(\w+)\.setAttribute\("href",(\w+)\.dataURL\)/g, replace: '/^data:/i.test($2.dataURL)&&$1.setAttribute("href",$2.dataURL)' },
  { name: 'frame name', pattern: /style:\{background:this\.state\.viewBackgroundColor,/g, replace: 'style:{backgroundColor:this.state.viewBackgroundColor,' },
  {
    name: 'opacity',
    pattern: /opacity:(\w+)\.opacity==null\?(\w+)\.opacity:\1\.opacity/g,
    replace: 'opacity:$1.opacity==null||!Number.isFinite(+$1.opacity)?$2.opacity:+$1.opacity',
  },
  {
    name: 'opacity slider',
    pattern:
      /(\w+)\.style\.background=`linear-gradient\(to right, var\(--color-slider-track\) 0%, var\(--color-slider-track\) \$\{(\w+)\}%, var\(--button-bg\) \$\{\2\}%, var\(--button-bg\) 100%\)`/g,
    replace:
      '$1.style.background=`linear-gradient(to right, var(--color-slider-track) 0%, var(--color-slider-track) ${+$2||0}%, var(--button-bg) ${+$2||0}%, var(--button-bg) 100%)`',
  },
  {
    name: 'library preview',
    pattern: /(\w+)\.innerHTML=(\w+)\.outerHTML\),\(\)=>\{\1\.innerHTML=""\}/g,
    replace:
      '$1.replaceChildren(Object.assign(document.createElement("img"),{src:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent($2.outerHTML),draggable:!1}))),()=>{$1.innerHTML=""}',
  },
  {
    name: 'publish preview',
    pattern: /(\w+)\.innerHTML=(\w+)\.outerHTML\}\)\(\)/g,
    replace: '$1.replaceChildren(Object.assign(document.createElement("img"),{src:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent($2.outerHTML)}))})()',
  },
  { name: 'publish', pattern: /fetch\((`\$\{\w+\.VITE_APP_LIBRARY_BACKEND\}\/submit`)/g, replace: `((...request)=>Promise.reject(${OFFLINE}))($1` },
];

/** FIGURES: the toolbar asks the editor for buttons of its own (UIOptions.excaliboardShapes) before each shape's. */
const TOOLBAR_PATCH = {
  pattern: /if\(([\w$]+)\.tools\?\.\[([\w$]+)\]===!1\)return null;/g,
  replace: 'if($1.tools?.[$2]===!1)return null;{let excaliboardShape=$1.excaliboardShapes?.($2);if(excaliboardShape!==void 0)return excaliboardShape}',
};

/** CSP: the font subsetting modules become a stand-in that puts each font in whole, as Excalidraw does when it fails. */
const SUBSET_STAND_IN = `
export const Commands = { Subset: 'SUBSET' };
export const toBase64 = async (arrayBuffer) => {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return 'data:font/woff2;base64,' + btoa(binary);
};
export const subsetToBase64 = (arrayBuffer) => toBase64(arrayBuffer);
export const subsetToBinary = async (arrayBuffer) => arrayBuffer;
export const WorkerUrl = undefined;
`;

const substitute = (replace, match) => replace.replace(/\$(\d)/g, (_, i) => match[Number(i)]);

/** The plugins, and a check of the counts after the build. */
export function excalidrawPlugins() {
  const counts = { embedded: 0, local: 0, marked: [], network: new Map(), toolbar: 0, locales: 0, subset: 0, lodash: 0 };
  const reset = () => {
    Object.assign(counts, { embedded: 0, local: 0, marked: [], toolbar: 0, locales: 0, subset: 0, lodash: 0 });
    counts.network.clear();
  };

  const patchExcalidraw = {
    name: 'excalidraw-patches',
    setup(build) {
      build.onStart(reset);
      build.onLoad({ filter: /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/][^\\/]+\.js$/ }, async (args) => {
        let contents = (await readFile(args.path, 'utf8')).replace(FONT_PATH, (_, family, file) => {
          if (LEFT_TO_THE_SYSTEM.has(family)) {
            counts.local++;
            return '"local:"';
          }
          counts.embedded++;
          const font = readFileSync(path.join(path.dirname(args.path), 'fonts', family, file));
          return JSON.stringify(`data:font/woff2;base64,${font.toString('base64')}`);
        });
        for (const name of LEFT_TO_THE_SYSTEM.values())
          contents = contents.replace(fontMetadata(name), (entry) => {
            counts.marked.push(name);
            return `${entry}local:!0,`;
          });
        for (const { name, pattern, replace } of NETWORK_PATCHES)
          contents = contents.replace(pattern, (...match) => {
            counts.network.set(name, (counts.network.get(name) ?? 0) + 1);
            return substitute(replace, match);
          });
        contents = contents.replace(TOOLBAR_PATCH.pattern, (...match) => {
          counts.toolbar++;
          return substitute(TOOLBAR_PATCH.replace, match);
        });
        return { contents, loader: 'js' };
      });
      // SIZE: translations become empty modules (Excalidraw then shows its English text).
      build.onResolve({ filter: /^\.\/locales\/[\w-]+\.js$/ }, (args) => (EXCALIDRAW_BUILD.test(args.importer) ? { path: args.path, namespace: 'excalidraw-locale' } : undefined));
      build.onLoad({ filter: /.*/, namespace: 'excalidraw-locale' }, () => {
        counts.locales++;
        return { contents: 'export default {};', loader: 'js' };
      });
      // CSP: no WebAssembly font subsetting.
      build.onResolve({ filter: /^\.\/subset-(shared|worker)\.chunk\.js$/ }, (args) => (EXCALIDRAW_BUILD.test(args.importer) ? { path: args.path, namespace: 'excalidraw-subset' } : undefined));
      build.onLoad({ filter: /.*/, namespace: 'excalidraw-subset' }, () => {
        counts.subset++;
        return { contents: SUBSET_STAND_IN, loader: 'js' };
      });
      // CSP: lodash's Function("return this")() fallback.
      build.onLoad({ filter: /[\\/]node_modules[\\/]lodash\.(throttle|debounce)[\\/]index\.js$/ }, async (args) => {
        const contents = (await readFile(args.path, 'utf8')).replace(/Function\(['"]return this['"]\)\(\)/g, () => {
          counts.lodash++;
          return 'globalThis';
        });
        return { contents, loader: 'js' };
      });
      build.onEnd(async (result) => {
        if (result.errors.length) return;
        const js = await readFile(path.join(build.initialOptions.outdir, 'excalidraw.js'), 'utf8');
        const problem = /["']\.\/fonts\/[^"']+\.woff2["']/.test(js)
          ? 'A font path is left in excalidraw.js: Excalidraw would fetch it from its CDN.'
          : !counts.embedded
            ? 'No font was embedded: has Excalidraw changed how it refers to its fonts?'
            : ([...LEFT_TO_THE_SYSTEM.values()].find((name) => counts.marked.filter((m) => m === name).length !== 1) &&
                "Excalidraw's metadata for a font left to the system wasn't found once: has its build changed?") ||
              NETWORK_PATCHES.filter(({ name }) => counts.network.get(name) !== 1).map(({ name }) => `NO-NETWORK: Excalidraw's code for "${name}" wasn't found once.`)[0] ||
              (counts.toolbar !== 1 && "FIGURES: Excalidraw's toolbar code for its shapes' buttons wasn't found once.") ||
              (counts.subset !== 2 && "CSP: Excalidraw's two font subsetting modules weren't both replaced.") ||
              (counts.lodash !== 2 && 'CSP: lodash\'s Function("return this")() wasn\'t found in throttle and debounce once each.') ||
              (!counts.locales && "SIZE: no translation of Excalidraw's was left out.") ||
              (/\bnew Function\b|\beval\(/.test(js) && 'CSP: excalidraw.js runs generated code (eval, new Function).');
        if (problem) throw new Error(`Drawing editor bundle: ${problem}`);
      });
    },
  };
  return [patchExcalidraw];
}
