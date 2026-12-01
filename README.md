<p align="center"><img src="build/icon.png" width="128" alt="Longhand icon"></p>

# Longhand

A deliberately tiny code editor for writing code **by hand**, with no autocomplete and no AI.
It looks and feels like VS Code: a file explorer, a tabbed editor with line numbers and syntax
highlighting, an integrated terminal, and `F5` to run your code. It's built with Electron.

![Longhand](docs/screenshot.png)

## Run it locally (from source)

Requirements: [Node.js](https://nodejs.org) 20+ (23.6+ if you want to run TypeScript files with `F5`).

```sh
git clone git@github.com:wilsonneto-swe/longhand.git
cd longhand
npm install
npm start                       # reopens the last folder (or starts empty)
npm start -- ~/code/my-project  # opens a specific folder
```

Electron downloads its own binary the first time you run `npm start`. On macOS and Windows the
terminal backend (`node-pty`) ships prebuilt binaries. On Linux it compiles during `npm install`,
which needs Python and a C++ toolchain (`build-essential`).

## Run it as an app (the binary)

Build a standalone app once; after that you don't need npm, a terminal, or the source folder.

```sh
npm run dist
```

**macOS:** this creates `dist/mac-arm64/Longhand.app` (`dist/mac/` on Intel Macs).

- Drag `Longhand.app` into **Applications**, then launch it from Launchpad or Spotlight, or
  keep it in the Dock.
- To open a folder, drag it onto the Dock icon, or use **File → Open Folder** (`⌘O`).
- From a terminal:

  ```sh
  open -a Longhand ~/code/my-project                               # like `code .` in VS Code
  /Applications/Longhand.app/Contents/MacOS/Longhand ~/code/my-project  # the binary itself
  ```

  Tip: add `alias lh='open -a Longhand'` to your `~/.zshrc` to get `lh .`.

The build is ad-hoc signed, which is enough to run it on the Mac that built it. If you copy it to
another Mac, Gatekeeper will block it the first time, because it isn't signed with an Apple
Developer ID. Right-click the app and choose **Open** to allow it.

**Windows / Linux** (not tested yet): the same command builds an installer in `dist/` (NSIS
`.exe` on Windows, `.AppImage` on Linux). Run it with the folder as an argument:
`Longhand.exe C:\code\my-project` or `./Longhand-*.AppImage ~/code/my-project`.

## Features

- **Explorer** (left side bar): lazy-loaded file tree of the opened folder, folders first, live
  updates when files change on disk, keyboard navigation (arrows, Enter, F2, Delete), inline
  *New File / New Folder / Rename*, and a right-click menu (Reveal in Finder/Explorer, Open in
  Integrated Terminal, Copy Path, Rename, Delete → Trash).
- **Editor**: tabs, line numbers, Dark+ syntax highlighting for **Python, C#, JavaScript,
  TypeScript (incl. JSX/TSX)** and JSON. Also: bracket matching and auto-closing, code folding,
  find/replace, go to line, multi-cursor, toggle comment, and indentation detection. Line endings
  (LF/CRLF) and UTF-8 BOMs are preserved, and editors reload when their file changes on disk.
- **Run** (`F5` or the ▷ button): saves, then runs the current file in a dedicated *Run*
  terminal. You can set your own command, such as running the whole project, in a
  [`longhand.json`](#running-code) at the folder root.
- **Terminal** (bottom panel): your real login shell via `node-pty` + `xterm.js`, multiple
  terminals, kill/clear, maximize. The panel hides when the last shell exits, like VS Code.
- **Workbench**: resizable side bar and panel (drag the edges; double-click to reset), status
  bar (cursor position, indentation, encoding, EOL, language, git branch), and an unsaved-changes
  prompt on close. Layout, open folder, and open editors are restored on restart.

## Keyboard shortcuts

These are the same as VS Code's defaults.

| Action                     | macOS   | Windows / Linux  |
| -------------------------- | ------- | ---------------- |
| Toggle side bar            | `⌘B`    | `Ctrl+B`         |
| Show Explorer              | `⇧⌘E`   | `Ctrl+Shift+E`   |
| Toggle terminal            | `` ⌃` `` | `` Ctrl+` ``     |
| Toggle panel               | `⌘J`    | `Ctrl+J`         |
| New terminal               | `` ⌃⇧` `` | `` Ctrl+Shift+` `` |
| Clear terminal (focused)   | `⌘K`    | —                |
| Open folder                | `⌘O`    | `Ctrl+O`         |
| New file                   | `⌘N`    | `Ctrl+N`         |
| Save / Save As / Save All  | `⌘S` / `⇧⌘S` / `⌥⌘S` | `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Alt+S` |
| Close editor               | `⌘W`    | `Ctrl+W`         |
| Next / previous editor     | `⌃Tab` / `⌃⇧Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Find / Replace             | `⌘F` / `⌥⌘F` | `Ctrl+F` / `Ctrl+H` |
| Go to line                 | `⌃G`    | `Ctrl+G`         |
| Toggle line comment        | `⌘/`    | `Ctrl+/`         |
| Run (save + run)           | `F5` or `⌃F5` | `F5` or `Ctrl+F5` |
| Stop the running program   | `⇧F5`   | `Shift+F5`       |

Shortcuts work wherever the focus is, including inside the terminal. On Windows/Linux,
`Ctrl+S/W/N/O` go to the shell while the terminal has focus, as in VS Code.

## Running code

`F5` saves your files and runs the active file in a terminal named **Run**. Each run reuses that
terminal and clears it first. If the previous program is still running (an infinite loop, or a
program waiting for input), `F5` interrupts it before starting again. `Shift+F5` just stops it.
Focus stays in the editor; click the terminal to type input.

Default commands:

| Language                 | Command                                   | Needs              |
| ------------------------ | ----------------------------------------- | ------------------ |
| Python                   | `python3 "${file}"` (`python` on Windows) | Python 3           |
| JavaScript               | `node "${file}"`                          | Node.js            |
| TypeScript               | `node "${file}"`                          | Node.js 23.6+      |
| C#                       | `dotnet run "${file}"`                    | .NET 10+ SDK       |

To run something else, put a **`longhand.json` in the root of the opened folder**. The editor
ignores copies of this file in subfolders. Comments and trailing commas are allowed.

```jsonc
{
  "run": {
    // Used for every file, e.g. run the project instead of the current file:
    "command": "dotnet run --project App/App.csproj",

    // Optional working directory, absolute or relative to the folder root (default: the root).
    "cwd": "${workspaceFolder}",

    // Optional per-language commands; these win over "command".
    // Ids: python, javascript, typescript, csharp, javascriptreact, typescriptreact, json
    "languages": {
      "python": "python3 -m myapp"
    }
  }
}
```

`"run": "npm start"` is a shorthand for `{ "command": "npm start" }`. Commands can use VS Code's
variables: `${workspaceFolder}`, `${workspaceFolderBasename}`, `${file}`, `${relativeFile}`,
`${fileBasename}`, `${fileBasenameNoExtension}`, `${fileDirname}`, and `${fileExtname}`.

**Run → Open Run Configuration** opens the file, creating it if it doesn't exist. A new file gets
a suggested command: `dotnet run --project …` if there is a `.csproj`, `npm start` if
`package.json` has a start script, otherwise the current language's default.

## How it is built (and how it maps to VS Code)

```
src/
  main/                     Electron main process ("electron-main" in VS Code)
    main.js                 window, lifecycle (unsaved-changes veto), context menus
    menu.js                 native menu, which only sends command ids to the renderer
    services/files.js       file system + folder watcher, exposed over IPC
    services/terminal.js    node-pty processes (VS Code's "pty host", kept in-process here)
  preload/preload.js        sandboxed bridge: the only API the renderer gets (window.longhand)
  renderer/                 the workbench (bundled with esbuild into out/renderer)
    workbench.js            creates the parts, registers commands + keybindings, restores session
    platform/commands.js    command registry + keybinding service (capture-phase dispatch)
    parts/layout.js         part visibility, sashes, persisted sizes
    parts/explorer.js       Explorer view (file tree)
    parts/editor.js         editor group: tabs + one CodeMirror view, one EditorState per file
    parts/terminal.js       Terminal panel (xterm.js), including the reusable "Run" terminal
    run/config.js           F5: default commands, longhand.json (JSONC) and variables
    editor/languages.js     language registry: file extensions → highlighter, icon
    editor/theme.js         Dark+ colours for CodeMirror
```

The design follows a few VS Code principles:

- **Everything is a command.** Keybindings, menu items, and buttons all call
  `executeCommand(id)`.
- **The renderer owns keybindings.** They are dispatched in the capture phase, so they win over
  CodeMirror and xterm.js.
- **Process separation.** The renderer runs with `contextIsolation`, `sandbox`, no Node, and a
  strict CSP. It reaches the file system and shells only through the preload API.
- **Model swapping.** Like Monaco models, each open file keeps its own CodeMirror
  `EditorState` (text, undo history, selection), and switching tabs swaps it into a single view.

The editor is [CodeMirror 6](https://codemirror.net) instead of Monaco: the whole renderer
bundle is about 0.9 MB, and no autocompletion extension is loaded. Icons are VS Code's own
[codicons](https://github.com/microsoft/vscode-codicons).

### Adding a language

Add an entry to `LANGUAGES` in `src/renderer/editor/languages.js` with its extensions, a
CodeMirror language (from `@codemirror/lang-*`, or a legacy mode via `StreamLanguage`), and an
icon.

## Development

```sh
npm run watch   # rebuild the renderer on change (then View → Reload Window, ⌘R)
npm test        # end-to-end smoke test: drives the real app with Playwright
```

The smoke test opens a copy of `test/fixtures/sample-project`. It checks:

- the explorer and the syntax colours for each language;
- the save/dirty state and every panel shortcut (including while the terminal has focus);
- running a command in a real shell;
- F5 for Python, JS, TS and C# (skipped if `dotnet` isn't installed);
- `longhand.json`: comments, variables, `cwd`, per-language commands, and the root-only rule;
- interrupting and stopping a run;
- live reload from disk, session restore, and the empty state. Screenshots go to `test-results/`.

The app icon's source is `build/icon.svg`. After editing it, re-export `build/icon.png` at
1024×1024; `npm run dist` generates the macOS and Windows icon formats from that PNG.

## License

[MIT](LICENSE) © 2026 Wilson Neto. Longhand bundles open-source components, including Microsoft's
Codicons icons (CC BY 4.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Longhand is an independent project, not affiliated with or endorsed by Microsoft. "Visual
Studio Code" and "VS Code" are trademarks of Microsoft Corporation.
