# Third-party notices

Longhand is licensed under the PolyForm Noncommercial License 1.0.0 (see [LICENSE](LICENSE)). It is
built on the open-source projects below, which keep their own licenses.
They are installed from npm and bundled into the app when it is built; their full license texts
ship inside each package in `node_modules`.

## Icons: Codicons

The icons in Longhand (the explorer, panel, tab and status bar icons) come from the
**Codicons** icon font by Microsoft Corporation, <https://github.com/microsoft/vscode-codicons>.

- The icons and font are licensed under the
  [Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- The code in that package is licensed under the MIT License, © Microsoft Corporation.

The icons are used unmodified.

## Fonts

The interface font **Inter** (© The Inter Project Authors, <https://github.com/rsms/inter>) and the
code font **JetBrains Mono** (© The JetBrains Mono Project Authors,
<https://github.com/JetBrains/JetBrainsMono>) are bundled from the Fontsource packages
(`@fontsource/inter`, `@fontsource/jetbrains-mono`). Both are licensed under the
[SIL Open Font License 1.1](https://openfontlicense.org); the license text ships with each package.

## Libraries bundled into the app

| Project | Used for | License |
| --- | --- | --- |
| [Electron](https://github.com/electron/electron) | Desktop app runtime | MIT, © Electron contributors / GitHub Inc. |
| [CodeMirror 6](https://codemirror.net) (`@codemirror/*`, `@lezer/*`) | Text editor and syntax highlighting | MIT, © Marijn Haverbeke and others |
| [xterm.js](https://github.com/xtermjs/xterm.js) (`@xterm/xterm` and its fit, Unicode 11 and WebGL add-ons) | Terminal rendering | MIT, © The xterm.js authors |
| [node-pty](https://github.com/microsoft/node-pty) | Pseudo-terminals for the shell | MIT, © Microsoft Corporation and others |
| [@codemirror/lsp-client](https://github.com/codemirror/lsp-client), [@codemirror/merge](https://github.com/codemirror/merge) | Language server client, diffs | MIT, © Marijn Haverbeke and others |
| [ws](https://github.com/websockets/ws) | WebSocket server for Claude Code's IDE connection | MIT, © Einar Otto Stangvik and others |
| [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server) | JavaScript/TypeScript language server | Apache-2.0, © TypeFox and others |
| [TypeScript](https://github.com/microsoft/TypeScript) | The TypeScript compiler and tsserver | Apache-2.0, © Microsoft Corporation |
| [Pyright](https://github.com/microsoft/pyright) | Python language server | MIT, © Microsoft Corporation |
| [yaml-language-server](https://github.com/redhat-developer/yaml-language-server) | YAML language server | MIT, © Red Hat, Inc. |
| [dockerfile-language-server-nodejs](https://github.com/rcjsuen/dockerfile-language-server-nodejs) | Dockerfile language server | MIT, © Remy Suen |
| [httpyac](https://github.com/AnWeber/httpyac) | Sending the requests of .http / .rest files | MIT, © Andreas Weber |
| [node-postgres](https://github.com/brianc/node-postgres) (`pg`) | PostgreSQL connections | MIT, © Brian Carlson |
| [node-mssql](https://github.com/tediousjs/node-mssql) (`mssql`) and [Tedious](https://github.com/tediousjs/tedious) | SQL Server connections | MIT, © Patrik Simek and contributors; © Mike D Pilsbury |
| [yaml](https://github.com/eemeli/yaml) | Reading docker-compose files | ISC, © Eemeli Aro |
| [ioredis](https://github.com/redis/ioredis) | Redis connections | MIT, © Zihua Li |
| [codemirror-minimap](https://github.com/replit/codemirror-minimap), [codemirror-indentation-markers](https://github.com/replit/codemirror-indentation-markers) (`@replit/*`) | The editor's minimap and indent guides | MIT, © Brady Madden; © Sergei Chestakov |
| [SQLite](https://sqlite.org), through Node.js's built-in `node:sqlite` | SQLite databases | Public domain |
| [markdown-it](https://github.com/markdown-it/markdown-it) and its [footnote](https://github.com/markdown-it/markdown-it-footnote) and [emoji](https://github.com/markdown-it/markdown-it-emoji) plugins | The Markdown preview | MIT, © Vitaly Puzrin, Alex Kocharin |
| [markdown-it-task-lists](https://github.com/revin/markdown-it-task-lists) | Task lists in the preview | ISC, © Revin Guillen |
| [markdown-it-github-alerts](https://github.com/antfu/markdown-it-github-alerts) | Alerts (`> [!NOTE]`) in the preview | MIT, © Anthony Fu |
| [github-slugger](https://github.com/Flet/github-slugger) | Heading anchors as GitHub makes them | ISC, © Dan Flettre |
| [DOMPurify](https://github.com/cure53/DOMPurify) | Sanitizing the preview's HTML | Apache-2.0 or MPL-2.0, © Cure53 and other contributors |
| [KaTeX](https://github.com/KaTeX/KaTeX) | Math in the preview; its fonts are bundled too | MIT, © Khan Academy and other contributors |
| [Mermaid](https://github.com/mermaid-js/mermaid) and its dependencies (d3, dagre-d3-es, cytoscape, khroma, lodash-es, dayjs and others) | Diagrams in the preview | MIT, © Knut Sveidqvist and contributors; d3: ISC, © Mike Bostock; the others MIT or ISC |
| [@codemirror/lang-markdown](https://github.com/codemirror/lang-markdown) | Markdown highlighting | MIT, © Marijn Haverbeke and others |
| [Excalidraw](https://github.com/excalidraw/excalidraw) (`@excalidraw/excalidraw` 0.18.1) | The drawing editor (see below for its fonts and dependencies) | MIT, © Excalidraw |
| [React](https://github.com/facebook/react) (`react`, `react-dom`, `scheduler`) | The drawing editor's interface | MIT, © Meta Platforms, Inc. and affiliates |
| [Excaliboard](https://github.com/wilsonneto-swe/excaliboard-obsidian) | The drawing editor's code (its editor, system-design figures and scene handling, shared with the Obsidian plugin) | MIT, © Wilson Neto |

## The drawing editor's fonts and dependencies

The drawing editor's bundle (`out/renderer/excalidraw.js`) embeds the fonts Excalidraw 0.18.1 draws with, as data URLs:
**Excalifont** (© Excalidraw), **Virgil** (© Ellinor Rapp, Reserved Font Name Virgil), **Nunito** (© The Nunito Project
Authors), **Lilita One** (© Juan Montoreano), **Cascadia Code** (© Microsoft Corporation) and its interface font
**Assistant** (© The Assistant Project Authors; © The Source Sans Pro Authors), all under the
[SIL Open Font License 1.1](https://openfontlicense.org), and **Comic Shanns** (© Shannon Miwa, Jesus Gonzalez, Rodrigo
Batista de Moraes), under the MIT License. Xiaolai and Liberation Sans are left out (text in them uses a system font).

Excalidraw's own dependencies are bundled with it: icons from Font Awesome Free (CC BY 4.0, © Fonticons, Inc.) and
Tabler Icons (MIT), browser-fs-access and crc-32 (Apache-2.0), fractional-indexing (CC0 1.0), pako (MIT and zlib),
tslib (0BSD) and others under the MIT or ISC License. Excaliboard's
[THIRD-PARTY-NOTICES.md](https://github.com/wilsonneto-swe/excaliboard-obsidian/blob/main/THIRD-PARTY-NOTICES.md) lists
each one with its copyright lines and license text; Longhand bundles the same Excalidraw build.

KaTeX's fonts (`KaTeX_*`, in `out/renderer`) are under the MIT License with KaTeX.

## Downloaded on first use (not bundled)

Longhand downloads or installs these tools into its profile folder (`tools/`) the first time
they are needed, from their official releases:

| Project | Used for | License |
| --- | --- | --- |
| [netcoredbg](https://github.com/Samsung/netcoredbg) | .NET debugger | MIT, © Samsung Electronics Co., Ltd. |
| [debugpy](https://github.com/microsoft/debugpy) | Python debugger (installed with pip for the project's Python) | MIT, © Microsoft Corporation |
| [vscode-js-debug](https://github.com/microsoft/vscode-js-debug) | JavaScript/TypeScript debugger | MIT, © Microsoft Corporation |
| [csharp-ls](https://github.com/razzmatazz/csharp-language-server) | C# language server (a `dotnet tool`) | MIT, © Saulius Menkevičius |

## Development-only tools (not shipped with the app)

| Project | Used for | License |
| --- | --- | --- |
| [esbuild](https://github.com/evanw/esbuild) | Bundling the renderer | MIT |
| [Playwright](https://github.com/microsoft/playwright) (`playwright-core`) | End-to-end tests | Apache-2.0 |

## Design

Longhand's look (layout, colours, theme, icon) is its own: see [design/](design/DESIGN.md). The
names of the projects above are used only to credit them; they belong to their owners.
