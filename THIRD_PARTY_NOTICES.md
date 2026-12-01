# Third-party notices

Longhand is MIT-licensed (see [LICENSE](LICENSE)). It is built on the open-source projects below.
They are installed from npm and bundled into the app when it is built; their full license texts
ship inside each package in `node_modules`.

## Icons: Codicons

The icons in Longhand (the explorer, panel, tab and status bar icons) come from the
**Codicons** icon font by Microsoft Corporation, <https://github.com/microsoft/vscode-codicons>.

- The icons and font are licensed under the
  [Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- The code in that package is licensed under the MIT License, © Microsoft Corporation.

The icons are used unmodified.

## Libraries bundled into the app

| Project | Used for | License |
| --- | --- | --- |
| [Electron](https://github.com/electron/electron) | Desktop app runtime | MIT, © Electron contributors / GitHub Inc. |
| [CodeMirror 6](https://codemirror.net) (`@codemirror/*`, `@lezer/*`) | Text editor and syntax highlighting | MIT, © Marijn Haverbeke and others |
| [xterm.js](https://github.com/xtermjs/xterm.js) (`@xterm/xterm`, `@xterm/addon-fit`) | Terminal rendering | MIT, © The xterm.js authors |
| [node-pty](https://github.com/microsoft/node-pty) | Pseudo-terminals for the shell | MIT, © Microsoft Corporation and others |

## Development-only tools (not shipped with the app)

| Project | Used for | License |
| --- | --- | --- |
| [esbuild](https://github.com/evanw/esbuild) | Bundling the renderer | MIT |
| [Playwright](https://github.com/microsoft/playwright) (`playwright-core`) | End-to-end tests | Apache-2.0 |

## Colours

The default colour theme uses the colour values of Visual Studio Code's "Dark+" theme
(VS Code source is MIT-licensed, © Microsoft Corporation).

## Trademarks

Visual Studio Code and VS Code are trademarks of Microsoft Corporation. Longhand is an
independent project. It is not affiliated with, sponsored by, or endorsed by Microsoft.
