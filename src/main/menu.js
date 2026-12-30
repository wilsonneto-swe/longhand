// Native application menu. Menu items do not implement anything
// themselves: they send a command id to the renderer, whose command registry
// runs it. The accelerators shown here mirror the renderer's keybindings (the
// renderer de-duplicates if both the menu and the keybinding fire).
const { Menu, BrowserWindow, app } = require('electron');

const isMac = process.platform === 'darwin';

function command(label, id, accelerator, extra = {}) {
  return {
    label,
    accelerator,
    click: (_item, win) => {
      const target = win || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
      if (target && !target.isDestroyed()) target.webContents.send('command', id);
    },
    ...extra,
  };
}

function buildMenu({ agentConnections = () => true, setAgentConnections = () => {} } = {}) {
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        command('New File', 'file.new', 'CmdOrCtrl+N'),
        command('New Drawing', 'drawing.new'),
        { type: 'separator' },
        command('Open Folder...', 'workbench.openFolder', 'CmdOrCtrl+O'),
        command('Close Folder', 'workbench.closeFolder'),
        { type: 'separator' },
        command('Save', 'file.save', 'CmdOrCtrl+S'),
        command('Save As...', 'file.saveAs', 'CmdOrCtrl+Shift+S'),
        command('Save All', 'file.saveAll', 'CmdOrCtrl+Alt+S'),
        { type: 'separator' },
        // Diffs: what changed, as git sees it (git itself is used from the terminal).
        command('New SQL Query', 'db.newQuery'),
        command('Add Database Connection...', 'db.addConnection'),
        { type: 'separator' },
        command('Compare with HEAD', 'diff.compareWithHead'),
        command('Compare with Revision...', 'diff.compareWithRevision'),
        command('Show All Changes', 'diff.showChanges'),
        { type: 'separator' },
        command('Close Editor', 'editor.close', 'CmdOrCtrl+W'),
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Exit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        command('Find', 'editor.find', 'CmdOrCtrl+F'),
        command('Replace', 'editor.replace', isMac ? 'Cmd+Alt+F' : 'Ctrl+H'),
        { type: 'separator' },
        command('Toggle Line Comment', 'editor.toggleComment', 'CmdOrCtrl+/'),
        command('Format Document', 'editor.action.formatDocument', 'Shift+Alt+F'),
        command('Rename Symbol', 'editor.action.rename'),
        command('Trigger Suggest', 'editor.action.triggerSuggest', 'Ctrl+Space'),
      ],
    },
    {
      label: 'Selection',
      submenu: [{ role: 'selectAll' }],
    },
    {
      label: 'View',
      submenu: [
        command('Explorer', 'workbench.view.explorer', 'CmdOrCtrl+Shift+E'),
        command('Run and Debug', 'workbench.view.debug', 'CmdOrCtrl+Shift+D'),
        command('Database', 'workbench.view.db'),
        { type: 'separator' },
        command('Terminal', 'workbench.action.terminal.toggleTerminal', 'Ctrl+`'),
        command('Debug Console', 'workbench.debug.action.toggleRepl', 'CmdOrCtrl+Shift+Y'),
        command('Problems', 'workbench.actions.view.problems', 'CmdOrCtrl+Shift+M'),
        { type: 'separator' },
        {
          label: 'Appearance',
          submenu: [
            command('Primary Side Bar', 'workbench.action.toggleSidebarVisibility', 'CmdOrCtrl+B'),
            command('Panel', 'workbench.action.togglePanel', 'CmdOrCtrl+J'),
            { type: 'separator' },
            { role: 'togglefullscreen' },
            { type: 'separator' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { role: 'resetZoom' },
          ],
        },
        { type: 'separator' },
        // No accelerator on a Mac: the menu would take ⌥Z from the page, where it can be text ("ż" on a
        // Polish keyboard). The renderer's keybinding tells them apart.
        command('Toggle Word Wrap', 'editor.action.toggleWordWrap', isMac ? undefined : 'Alt+Z'),
        { type: 'separator' },
        { role: 'reload', label: 'Reload Window' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        command('Next Editor', 'workbench.action.nextEditor', 'Ctrl+Tab'),
        command('Previous Editor', 'workbench.action.previousEditor', 'Ctrl+Shift+Tab'),
        { type: 'separator' },
        command('Go to Definition', 'editor.action.revealDefinition', 'F12'),
        command('Go to References', 'editor.action.goToReferences', 'Shift+F12'),
        command('Go to Line/Column...', 'editor.gotoLine', 'Ctrl+G'),
        { type: 'separator' },
        command('Next Problem', 'editor.action.marker.next', 'F8'),
      ],
    },
    {
      label: 'Run',
      submenu: [
        command('Start Debugging', 'workbench.action.debug.start', 'F5'),
        command('Run Without Debugging', 'workbench.action.debug.run', 'Ctrl+F5'),
        command('Stop', 'workbench.action.debug.stop', 'Shift+F5'),
        command('Restart', 'workbench.action.debug.restart', 'CmdOrCtrl+Shift+F5'),
        { type: 'separator' },
        command('Step Over', 'workbench.action.debug.stepOver', 'F10'),
        command('Step Into', 'workbench.action.debug.stepInto', 'F11'),
        command('Step Out', 'workbench.action.debug.stepOut', 'Shift+F11'),
        command('Pause', 'workbench.action.debug.pause', 'F6'),
        { type: 'separator' },
        command('Toggle Breakpoint', 'editor.debug.action.toggleBreakpoint', 'F9'),
        command('Remove All Breakpoints', 'workbench.debug.viewlet.action.removeAllBreakpoints'),
        { type: 'separator' },
        command('Attach to Process...', 'debug.attachToProcess'),
        command('Open Configuration (longhand.json)', 'workbench.action.debug.configure'),
        { type: 'separator' },
        // .http / .rest files (httpyac).
        command('Send HTTP Request', 'http.send', 'CmdOrCtrl+Alt+R'),
        command('Send All HTTP Requests', 'http.sendAll', 'CmdOrCtrl+Alt+Shift+R'),
        command('Copy HTTP Request as cURL', 'http.copyCurl', 'CmdOrCtrl+Alt+C'),
        command('Go to HTTP Request...', 'http.goToRequest'),
        command('Select HTTP Environment...', 'http.selectEnvironment'),
        command('Show HTTP Responses', 'http.showPanel'),
      ],
    },
    {
      label: 'Terminal',
      submenu: [
        command('New Terminal', 'workbench.action.terminal.new', 'Ctrl+Shift+`'),
        command('Kill Terminal', 'workbench.action.terminal.kill'),
        command('Clear Terminal', 'workbench.action.terminal.clear'),
      ],
    },
    {
      // Agents work from the outside (MCP, Claude Code's /ide): nothing runs inside the editor.
      label: 'Agent',
      submenu: [
        command('Send Selection to Claude', 'claude.sendSelection', 'CmdOrCtrl+Alt+K'),
        command('Add Comment', 'annotations.addComment', 'CmdOrCtrl+Alt+/'),
        command('Clear Comments and Highlights', 'annotations.clear'),
        { type: 'separator' },
        {
          label: 'Allow Agent Connections',
          type: 'checkbox',
          checked: agentConnections(),
          click: (item) => setAgentConnections(item.checked),
        },
        command('Connect Claude Code or Claude Desktop…', 'agent.setup'),
        command('Copy MCP Setup Command', 'agent.copySetup'),
      ],
    },
    ...(isMac ? [{ role: 'windowMenu' }] : []),
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };
