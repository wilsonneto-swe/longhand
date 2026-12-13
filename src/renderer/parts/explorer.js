// Explorer view: a lazily loaded file tree of the opened folder.
import { iconForFile } from '../editor/languages.js';
import { basename, dirname, join, isEqualOrParent } from '../platform/path.js';
import { isMac } from '../platform/commands.js';
import { EMPTY_SCENE } from '../excalidraw/scene.ts';

const api = window.longhand;
const INDENT = 16; // px per level
const FOLDER_ICON = '<svg class="i" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /></svg>';
const FOLDER_OPEN_ICON = '<svg class="i" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 17.5v-10a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1" /><path d="M3.5 17.5l2.2-6.1a1.5 1.5 0 0 1 1.4-1h12.6a1 1 0 0 1 .9 1.4l-2.3 5.8a1.5 1.5 0 0 1-1.4.9H5a1.5 1.5 0 0 1-1.5-1z" /></svg>';

class TreeNode {
  constructor(name, path, isDirectory, parent) {
    this.name = name;
    this.path = path;
    this.isDirectory = isDirectory;
    this.parent = parent;
    this.depth = parent ? parent.depth + 1 : -1; // the root itself is not shown
    this.expanded = false;
    this.children = null; // null = not loaded yet
  }
}

export class Explorer {
  constructor({ openFile, onDidDelete, onDidRename, openTerminalAt, openFolder }) {
    this.git = { files: new Map(), folders: new Set(), ignored: new Set() };
    this.openFile = openFile;
    this.onDidDelete = onDidDelete;
    this.onDidRename = onDidRename;
    this.openTerminalAt = openTerminalAt;

    this.treeEl = document.getElementById('explorer-tree');
    this.emptyEl = document.getElementById('explorer-empty');
    this.sectionHeader = document.getElementById('explorer-section-header');
    this.folderNameEl = document.getElementById('explorer-folder-name');
    this.explorerEl = document.getElementById('explorer');

    this.root = null;
    this.nodes = new Map(); // path -> TreeNode
    this.selected = null; // TreeNode
    this.input = null; // pending inline input: { kind: 'file'|'folder'|'rename', parent, node }

    document.getElementById('open-folder-button').addEventListener('click', openFolder);
    this.sectionHeader.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action) this.runAction(action);
      else if (this.root) this.explorerEl.classList.toggle('collapsed');
    });
    this.treeEl.addEventListener('click', (e) => this.onClick(e));
    this.treeEl.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.treeEl.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.treeEl.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.render();
  }

  get rootPath() {
    return this.root?.path || null;
  }

  focus() {
    this.explorerEl.classList.remove('collapsed');
    this.treeEl.focus();
  }

  // --- model ---------------------------------------------------------------

  async setRoot(path) {
    this.nodes.clear();
    this.selected = null;
    this.input = null;
    this.root = path ? new TreeNode(basename(path), path, true, null) : null;
    if (this.root) {
      this.root.expanded = true;
      this.nodes.set(path, this.root);
      await this.load(this.root);
    }
    this.render();
  }

  async load(node) {
    let entries = [];
    try {
      entries = await api.fs.readDir(node.path);
    } catch {
      entries = [];
    }
    const previous = new Map((node.children || []).map((c) => [c.path, c]));
    node.children = entries.map(({ name, path, isDirectory }) => {
      const existing = previous.get(path);
      if (existing && existing.isDirectory === isDirectory) {
        previous.delete(path);
        return existing;
      }
      const child = new TreeNode(name, path, isDirectory, node);
      this.nodes.set(path, child);
      return child;
    });
    // Forget nodes that disappeared (and everything below them).
    for (const gone of previous.values()) this.forget(gone);
  }

  forget(node) {
    this.nodes.delete(node.path);
    if (this.selected === node) this.selected = node.parent?.depth >= 0 ? node.parent : null;
    (node.children || []).forEach((c) => this.forget(c));
  }

  async setExpanded(node, expanded) {
    if (!node.isDirectory) return;
    node.expanded = expanded;
    if (expanded && node.children === null) await this.load(node);
    this.render();
  }

  async refresh(node = this.root) {
    if (!node) return;
    const reload = async (n) => {
      if (n.children === null) return;
      await this.load(n);
      await Promise.all(n.children.filter((c) => c.isDirectory && c.children !== null).map(reload));
    };
    await reload(node);
    this.render();
  }

  /** Called with paths reported by the folder watcher. */
  async handleFileChanges(paths) {
    if (!this.root) return;
    const dirs = new Set();
    for (const p of paths) {
      const parent = this.nodes.get(dirname(p));
      if (parent && parent.children !== null) dirs.add(parent);
    }
    if (!dirs.size) return;
    await Promise.all([...dirs].map((d) => this.load(d)));
    this.render();
  }

  /** Expand the parents of `path`, select it, and scroll it into view. */
  async reveal(path) {
    if (!this.root || !path || !isEqualOrParent(path, this.root.path) || path === this.root.path) {
      this.select(null);
      return;
    }
    const segments = path.slice(this.root.path.length).split(/[\\/]/).filter(Boolean);
    let node = this.root;
    for (const segment of segments) {
      if (node.children === null) await this.load(node);
      node.expanded = true;
      const child = node.children.find((c) => c.name === segment);
      if (!child) break;
      node = child;
    }
    if (node.path === path) this.select(node);
    this.render();
  }

  select(node) {
    this.selected = node;
    this.render();
  }

  // --- rendering -------------------------------------------------------------

  visibleNodes() {
    const out = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        out.push(child);
        if (child.isDirectory && child.expanded) walk(child);
      }
    };
    if (this.root) walk(this.root);
    return out;
  }

  render() {
    const hasRoot = !!this.root;
    this.emptyEl.classList.toggle('hidden', hasRoot);
    this.treeEl.classList.toggle('hidden', !hasRoot);
    this.sectionHeader.classList.toggle('no-folder', !hasRoot);
    this.folderNameEl.textContent = hasRoot ? this.root.name : 'No Folder Opened';
    if (!hasRoot) {
      this.treeEl.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    const input = this.input;
    const newItemRow = () => this.renderInputRow(input, input.parent.depth + 1);

    // Re-rendering while the inline input is open (e.g. a watcher event) must
    // keep what the user typed and must not treat the removal as a "blur".
    const liveField = this.treeEl.querySelector('.tree-input');
    if (input && liveField) {
      input.value = liveField.value;
      input.selection = [liveField.selectionStart, liveField.selectionEnd];
    }

    if (input && input.kind !== 'rename' && input.parent === this.root) frag.append(newItemRow());
    for (const node of this.visibleNodes()) {
      if (input?.kind === 'rename' && input.node === node) {
        frag.append(this.renderInputRow(input, node.depth, node));
        continue;
      }
      frag.append(this.renderRow(node));
      if (input && input.kind !== 'rename' && input.parent === node) frag.append(newItemRow());
    }
    this.suppressBlur = true;
    this.treeEl.replaceChildren(frag);
    this.suppressBlur = false;

    const selectedRow = this.treeEl.querySelector('.tree-row.selected');
    selectedRow?.scrollIntoView({ block: 'nearest' });
    const field = this.treeEl.querySelector('.tree-input');
    if (field) {
      field.focus();
      if (input.selection) field.setSelectionRange(...input.selection);
      else {
        const dot = field.value.lastIndexOf('.');
        const nameOnly = (input.kind === 'rename' && !input.node.isDirectory) || input.kind === 'drawing';
        field.setSelectionRange(0, nameOnly && dot > 0 ? dot : field.value.length);
      }
    }
  }

  renderRow(node) {
    const row = document.createElement('div');
    row.className = 'tree-row';
    row.classList.toggle('selected', node === this.selected);
    row.setAttribute('role', 'treeitem');
    row.dataset.path = node.path;
    row.title = node.path;
    row.style.paddingLeft = `${node.depth * INDENT + 6}px`;

    const twistie = document.createElement('span');
    twistie.className = 'twistie';
    if (node.isDirectory) {
      twistie.classList.add('codicon', node.expanded ? 'codicon-chevron-down' : 'codicon-chevron-right');
      row.setAttribute('aria-expanded', String(node.expanded));
    }
    row.append(twistie);

    if (node.isDirectory) {
      const folder = document.createElement('span');
      folder.className = 'folder-icon';
      folder.innerHTML = node.expanded ? FOLDER_OPEN_ICON : FOLDER_ICON;
      row.append(folder);
    } else row.append(this.renderIcon(node.name));

    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = node.name;
    row.append(label);
    if (this.isIgnored(node.path)) row.classList.add('git-ignored');

    // Git: the status letter of a changed file, a dot on folders holding changes.
    const status = node.isDirectory ? (this.git.folders.has(node.path) ? '•' : null) : this.git.files.get(node.path) || null;
    if (status) {
      const mark = document.createElement('span');
      const letter = status === '•' ? '•' : status;
      mark.className = `tree-git git-${letter === '•' ? 'M' : letter === '!' ? 'conflict' : letter}`;
      mark.textContent = letter === '!' ? '!' : letter;
      row.classList.add('git-changed');
      row.append(mark);
    }
    return row;
  }

  /** Git status for the tree: { files: Map(path → letter), folders: Set(path), ignored: Set(path) }. */
  setGitStatus(git) {
    this.git = git || { files: new Map(), folders: new Set(), ignored: new Set() };
    this.render();
  }

  /** Whether git ignores `path`: it, or a folder holding it, is ignored. */
  isIgnored(path) {
    const ignored = this.git.ignored;
    if (!ignored?.size) return false;
    for (let p = path; ; ) {
      if (ignored.has(p)) return true;
      const parent = dirname(p);
      if (parent === p) return false;
      p = parent;
    }
  }

  renderIcon(name) {
    const icon = document.createElement('span');
    icon.className = 'file-icon';
    const info = iconForFile(name);
    if (info) {
      icon.textContent = info.text;
      icon.style.color = info.color;
    } else icon.classList.add('codicon', 'codicon-file');
    return icon;
  }

  renderInputRow(input, depth, node) {
    const row = document.createElement('div');
    row.className = 'tree-row editing';
    row.style.paddingLeft = `${depth * INDENT + 8}px`;
    const twistie = document.createElement('span');
    twistie.className = 'twistie';
    const isFolder = input.kind === 'folder' || node?.isDirectory;
    if (isFolder) twistie.classList.add('codicon', 'codicon-chevron-right');
    row.append(twistie);
    if (!isFolder) row.append(this.renderIcon(node ? node.name : input.kind === 'drawing' ? input.value : ''));

    const field = document.createElement('input');
    field.className = 'tree-input';
    field.spellcheck = false;
    field.value = input.value ?? (node ? node.name : '');
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      this.finishInput(commit ? field.value.trim() : '');
    };
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    field.addEventListener('blur', () => {
      if (!this.suppressBlur) finish(true);
    });
    row.append(field);
    return row;
  }

  // --- create / rename / delete ---------------------------------------------

  targetFolder() {
    const node = this.selected;
    if (!node) return this.root;
    return node.isDirectory ? node : node.parent;
  }

  async startCreate(kind) {
    if (!this.root) return;
    this.explorerEl.classList.remove('collapsed');
    const parent = this.targetFolder();
    if (parent !== this.root) await this.setExpanded(parent, true);
    this.input = { kind, parent, ...(kind === 'drawing' ? { value: 'Untitled.excalidraw' } : {}) };
    this.render();
  }

  startRename(node = this.selected) {
    if (!node) return;
    this.input = { kind: 'rename', node, parent: node.parent };
    this.render();
  }

  async finishInput(name) {
    const input = this.input;
    this.input = null;
    if (!input) return;
    const invalid = !name || /[\\/]/.test(name) || name === '.' || name === '..';
    if (invalid || (input.kind === 'rename' && name === input.node.name)) {
      this.render();
      this.treeEl.focus();
      return;
    }
    // A new drawing is a .excalidraw file (the extension is added when it's left out), with an empty scene.
    const target = join(input.parent.path, input.kind === 'drawing' && !/\.excalidraw$/i.test(name) ? `${name}.excalidraw` : name);
    try {
      if (input.kind === 'file') await api.fs.createFile(target);
      else if (input.kind === 'drawing') {
        await api.fs.createFile(target);
        await api.fs.writeFile(target, `${EMPTY_SCENE}\n`);
      }
      else if (input.kind === 'folder') await api.fs.createFolder(target);
      else {
        await api.fs.rename(input.node.path, target);
        this.onDidRename(input.node.path, target);
      }
    } catch (err) {
      await api.dialog.message({ type: 'error', message: err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), buttons: ['OK'] });
      this.render();
      return;
    }
    await this.load(input.parent);
    const created = this.nodes.get(target);
    if (created) this.selected = created;
    this.render();
    if (input.kind === 'file' || input.kind === 'drawing') this.openFile(target, { focus: true });
    else this.treeEl.focus();
  }

  async delete(node = this.selected) {
    if (!node) return;
    const choice = await api.dialog.message({
      type: 'warning',
      message: `Are you sure you want to delete '${node.name}'${node.isDirectory ? ' and its contents' : ''}?`,
      detail: isMac ? 'You can restore this file from the Trash.' : 'You can restore this file from the Recycle Bin.',
      buttons: [isMac ? 'Move to Trash' : 'Move to Recycle Bin', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice !== 0) return;
    try {
      await api.fs.trash(node.path);
    } catch (err) {
      await api.dialog.message({ type: 'error', message: `Failed to delete '${node.name}'`, detail: err.message, buttons: ['OK'] });
      return;
    }
    this.onDidDelete(node.path);
    const parent = node.parent;
    await this.load(parent);
    this.selected = parent.depth >= 0 ? parent : null;
    this.render();
    this.treeEl.focus();
  }

  async runAction(action, node = this.selected) {
    switch (action) {
      case 'newFile':
        return this.startCreate('file');
      case 'newFolder':
        return this.startCreate('folder');
      case 'newDrawing':
        return this.startCreate('drawing');
      case 'refresh':
        return this.refresh();
      case 'collapseAll':
        this.nodes.forEach((n) => n !== this.root && (n.expanded = false));
        return this.render();
      case 'rename':
        return this.startRename(node);
      case 'delete':
        return this.delete(node);
      case 'reveal':
        return api.fs.reveal(node ? node.path : this.root.path);
      case 'copyPath':
        return api.fs.copyPath(node ? node.path : this.root.path);
      case 'terminal': {
        const dir = !node ? this.root.path : node.isDirectory ? node.path : node.parent.path;
        return this.openTerminalAt(dir);
      }
    }
  }

  // --- input handling -----------------------------------------------------------

  nodeFromEvent(e) {
    const row = e.target.closest('.tree-row');
    return row && !row.classList.contains('editing') ? this.nodes.get(row.dataset.path) : null;
  }

  onClick(e) {
    const node = this.nodeFromEvent(e);
    if (!node) {
      if (e.target === this.treeEl) this.select(null);
      return;
    }
    this.selected = node;
    if (node.isDirectory) this.setExpanded(node, !node.expanded);
    else {
      this.render();
      // Single click keeps focus in the tree (keyboard navigation continues).
      this.openFile(node.path, { focus: false });
    }
  }

  onDoubleClick(e) {
    const node = this.nodeFromEvent(e);
    if (node && !node.isDirectory) this.openFile(node.path, { focus: true });
  }

  async onKeyDown(e) {
    if (e.target !== this.treeEl) return;
    const nodes = this.visibleNodes();
    const node = this.selected;
    const index = node ? nodes.indexOf(node) : -1;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    switch (e.key) {
      case 'ArrowDown':
        handled();
        if (nodes.length) this.select(nodes[Math.min(index + 1, nodes.length - 1)]);
        break;
      case 'ArrowUp':
        handled();
        if (nodes.length) this.select(nodes[Math.max(index - 1, 0)]);
        break;
      case 'Home':
        handled();
        if (nodes.length) this.select(nodes[0]);
        break;
      case 'End':
        handled();
        if (nodes.length) this.select(nodes[nodes.length - 1]);
        break;
      case 'ArrowRight':
        handled();
        if (node?.isDirectory) {
          if (!node.expanded) await this.setExpanded(node, true);
          else if (node.children?.length) this.select(node.children[0]);
        }
        break;
      case 'ArrowLeft':
        handled();
        if (node?.isDirectory && node.expanded) await this.setExpanded(node, false);
        else if (node?.parent && node.parent !== this.root) this.select(node.parent);
        break;
      case 'Enter':
      case ' ':
        handled();
        if (!node) break;
        if (node.isDirectory) await this.setExpanded(node, !node.expanded);
        else this.openFile(node.path, { focus: e.key === 'Enter' });
        break;
      case 'F2':
        handled();
        this.startRename();
        break;
      case 'Delete':
        handled();
        this.delete();
        break;
      case 'Backspace':
        if (isMac && e.metaKey) {
          handled();
          this.delete();
        }
        break;
    }
  }

  async onContextMenu(e) {
    e.preventDefault();
    if (!this.root) return;
    const node = this.nodeFromEvent(e);
    if (node) this.select(node);
    const revealLabel = isMac ? 'Reveal in Finder' : 'Reveal in File Explorer';
    const items = [];
    if (!node || node.isDirectory) items.push({ id: 'newFile', label: 'New File...' }, { id: 'newFolder', label: 'New Folder...' }, { id: 'newDrawing', label: 'New Drawing...' }, { type: 'separator' });
    items.push({ id: 'reveal', label: revealLabel }, { id: 'terminal', label: 'Open in Integrated Terminal' }, { type: 'separator' }, { id: 'copyPath', label: 'Copy Path' });
    if (node) items.push({ type: 'separator' }, { id: 'rename', label: 'Rename...' }, { id: 'delete', label: 'Delete' });
    if (!node) this.select(null);

    const choice = await api.menu.context(items);
    if (choice) this.runAction(choice, node);
  }
}
