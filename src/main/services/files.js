// File system service (main process). The renderer never touches `fs`
// directly; it goes through these IPC channels, exposed by the preload script.
const { ipcMain, dialog, shell, clipboard, BrowserWindow } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const EXCLUDED = new Set(['.git', '.DS_Store', 'Thumbs.db', '.svn', '.hg']);
const MAX_FILE_SIZE = 20 * 1024 * 1024; // refuse to open files larger than 20MB
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

async function readDir(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  const items = await Promise.all(
    entries
      .filter((e) => !EXCLUDED.has(e.name))
      .map(async (e) => {
        const full = path.join(dirPath, e.name);
        let isDirectory = e.isDirectory();
        if (e.isSymbolicLink()) {
          try {
            isDirectory = (await fsp.stat(full)).isDirectory();
          } catch {
            isDirectory = false; // broken link
          }
        }
        return { name: e.name, path: full, isDirectory };
      })
  );
  // Folders first, then natural, case-insensitive order.
  items.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : collator.compare(a.name, b.name)));
  return items;
}

function looksBinary(buffer) {
  const len = Math.min(buffer.length, 8000);
  for (let i = 0; i < len; i++) if (buffer[i] === 0) return true;
  return false;
}

async function readFile(filePath) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    throw err;
  }
  if (stat.size > MAX_FILE_SIZE) return { tooLarge: true, size: stat.size };
  const buffer = await fsp.readFile(filePath);
  if (looksBinary(buffer)) return { binary: true, size: stat.size };
  return { content: buffer.toString('utf8') };
}

// Watches the opened folder and tells the renderer which paths changed, so the
// explorer and clean editors can refresh. Events are batched to avoid storms.
class FolderWatcher {
  constructor(webContents) {
    this.webContents = webContents;
    this.watcher = null;
    this.pending = new Set();
    this.timer = null;
  }

  watch(root) {
    this.dispose();
    if (!root) return;
    try {
      this.watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const rel = filename.toString();
        if (rel.split(/[\\/]/).includes('.git')) return;
        this.pending.add(path.join(root, rel));
        if (!this.timer) this.timer = setTimeout(() => this.flush(), 150);
      });
      this.watcher.on('error', () => this.dispose());
    } catch (err) {
      console.warn('[files] could not watch folder:', err.message);
    }
  }

  flush() {
    this.timer = null;
    const paths = [...this.pending];
    this.pending.clear();
    if (paths.length && !this.webContents.isDestroyed()) this.webContents.send('fs:changed', paths);
  }

  dispose() {
    if (this.watcher) this.watcher.close();
    this.watcher = null;
    clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }
}

const watchers = new Map(); // webContents.id -> FolderWatcher

function registerFileService() {
  const winOf = (event) => BrowserWindow.fromWebContents(event.sender);

  ipcMain.handle('fs:readDir', (_e, dirPath) => readDir(dirPath));
  ipcMain.handle('fs:readFile', (_e, filePath) => readFile(filePath));
  ipcMain.handle('fs:writeFile', (_e, filePath, content) => fsp.writeFile(filePath, content, 'utf8'));
  ipcMain.handle('fs:exists', (_e, p) => fs.existsSync(p));
  // A picture for the Markdown preview, as a data: URL (the page loads no files by address).
  ipcMain.handle('fs:readImage', async (_e, p) => {
    const mime = IMAGE_TYPES[path.extname(String(p)).slice(1).toLowerCase()];
    if (!mime) throw new Error(`${path.basename(p)} is not a picture.`);
    const stat = await fsp.stat(p);
    if (stat.size > MAX_IMAGE_SIZE) throw new Error(`${path.basename(p)} is too large to show (${(stat.size / 1048576).toFixed(1)} MB).`);
    return `data:${mime};base64,${(await fsp.readFile(p)).toString('base64')}`;
  });
  // The real path (symlinks resolved), so paths from git, agents and the explorer agree.
  // A file that doesn't exist yet keeps its name under its parent's real path.
  ipcMain.handle('fs:realpath', async (_e, p) => {
    try {
      return await fsp.realpath(p);
    } catch {
      try {
        return path.join(await fsp.realpath(path.dirname(p)), path.basename(p));
      } catch {
        return p;
      }
    }
  });
  ipcMain.handle('fs:stat', async (_e, p) => {
    try {
      const stat = await fsp.stat(p);
      return { exists: true, isDirectory: stat.isDirectory(), size: stat.size };
    } catch {
      return { exists: false };
    }
  });
  // "a/b/c.txt" creates the folders on the way.
  ipcMain.handle('fs:createFile', async (_e, filePath) => {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await fsp.writeFile(filePath, '', { flag: 'wx' }); // fail if it already exists
  });
  ipcMain.handle('fs:createFolder', async (_e, dirPath) => {
    if (fs.existsSync(dirPath)) throw new Error(`'${path.basename(dirPath)}' already exists`);
    await fsp.mkdir(dirPath, { recursive: true });
  });
  ipcMain.handle('fs:rename', async (_e, from, to) => {
    if (fs.existsSync(to)) throw new Error(`'${path.basename(to)}' already exists`);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rename(from, to);
  });
  ipcMain.handle('fs:trash', (_e, p) => shell.trashItem(p));
  ipcMain.handle('fs:reveal', (_e, p) => shell.showItemInFolder(p));
  ipcMain.handle('fs:copyPath', (_e, p) => clipboard.writeText(p));

  ipcMain.handle('fs:watch', (event, root) => {
    const id = event.sender.id;
    if (!watchers.has(id)) {
      const watcher = new FolderWatcher(event.sender);
      watchers.set(id, watcher);
      event.sender.once('destroyed', () => {
        watcher.dispose();
        watchers.delete(id);
      });
    }
    watchers.get(id).watch(root);
  });

  ipcMain.handle('dialog:openFolder', async (event) => {
    const result = await dialog.showOpenDialog(winOf(event), {
      title: 'Open Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:saveAs', async (event, defaultPath) => {
    const result = await dialog.showSaveDialog(winOf(event), { defaultPath, properties: ['createDirectory', 'showOverwriteConfirmation'] });
    return result.canceled ? null : result.filePath;
  });

  // Generic native message box; returns the index of the clicked button.
  ipcMain.handle('dialog:message', async (event, options) => {
    const { response } = await dialog.showMessageBox(winOf(event), { type: 'warning', noLink: true, ...options });
    return response;
  });
}

module.exports = { registerFileService };
