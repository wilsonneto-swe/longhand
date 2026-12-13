# Contributing to Longhand

Thanks for wanting to help. Longhand is small on purpose: changes that keep it quiet, fast and
readable are the most welcome.

## Setting up

```sh
git clone https://github.com/wilsonneto-swe/longhand.git
cd longhand
npm install
npm start          # build and run, on the last folder
npm run watch      # rebuild the window's code on change (then View → Reload Window)
```

See the [README](README.md#install-and-run) for what each language and the databases need.

## Before a pull request

- **Run the tests**: `npm test` drives the real app with Playwright, suite by suite (see
  [Development](README.md#development)). Databases need Docker; `LONGHAND_TEST_DOCKER=0` skips them.
- **Add a test** for what you change, in the suite of that area (`test/*.mjs`). Tests act as a user
  does (clicks, keys) or as an agent does (the tools), and check what is on screen.
- **Keep the design**: values come from [design/DESIGN.md](design/DESIGN.md) and the tokens in
  `src/renderer/styles/tokens.css`. Use the tokens rather than new colours.
- **Every action is a command** (`registerCommand` in `src/renderer/workbench.js`): menus,
  keybindings, buttons, the ⌘K palette (`src/renderer/search/commands.js`) and agents call it.
- **Agent tools** are declared once in `src/shared/tools.js` (the MCP server and `/ide` both use
  it) and implemented in `src/renderer/agent/handlers.js`, with the parts the user sees.
- Comments say *why*, in plain words. User-facing text is short and concrete.

## Screenshots

`node scripts/screenshots.mjs` (after `npm run build`) retakes the README's pictures from a demo
project; pass scene names (`editor`, `search`, `scm`, `debug`, `http`, `database`, `redis`,
`agent`, `markdown`, `drawing`, `connect`, `worktree`) to retake only some.

## Reporting a problem

Open an issue with what you did, what you expected and what happened. Screenshots and the
**Language Servers** log (click the server in the status bar) help. Please don't include
passwords or connection strings.

## License of contributions

Longhand is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). By sending a
contribution you agree that it is licensed under the same terms.
