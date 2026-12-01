// Native application menu. Like VS Code, menu items do not implement anything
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

function buildMenu() {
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
        { type: 'separator' },
        command('Open Folder...', 'workbench.openFolder', 'CmdOrCtrl+O'),
        command('Close Folder', 'workbench.closeFolder'),
        { type: 'separator' },
        command('Save', 'file.save', 'CmdOrCtrl+S'),
        command('Save As...', 'file.saveAs', 'CmdOrCtrl+Shift+S'),
        command('Save All', 'file.saveAll', 'CmdOrCtrl+Alt+S'),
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
        command('Terminal', 'workbench.action.terminal.toggleTerminal', 'Ctrl+`'),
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
        command('Go to Line/Column...', 'editor.gotoLine', 'Ctrl+G'),
      ],
    },
    {
      label: 'Run',
      submenu: [
        command('Run', 'workbench.action.run', 'F5'),
        command('Run Without Debugging', 'workbench.action.run', 'Ctrl+F5'),
        command('Stop', 'workbench.action.run.stop', 'Shift+F5'),
        { type: 'separator' },
        command('Open Run Configuration', 'workbench.action.run.configure'),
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
    ...(isMac ? [{ role: 'windowMenu' }] : []),
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };
