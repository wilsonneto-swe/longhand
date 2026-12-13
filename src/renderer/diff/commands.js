// Diffs without a git UI (git itself is used from the terminal):
//  - Compare with HEAD / a revision: the file as the editor has it against a git version,
//    with the deleted lines shown between the current ones;
//  - Show All Changes: "what did I change", as `git diff` prints it (untracked files too),
//    in a read-only tab.
import { basename, dirname, relative } from '../platform/path.js';
import { computeHunks, diffStats } from '../editor/diff.js';
import { quickPick, inputBox } from '../parts/quickinput.js';

const api = window.longhand;
const toGitPath = (p) => p.replace(/\\/g, '/');

export class DiffCommands {
  constructor({ editor, getRoot }) {
    this.editor = editor;
    this.getRoot = getRoot;
  }

  async repoFor(path) {
    const root = await api.git.root(path);
    if (!root) throw new Error(`${path} is not in a git repository.`);
    return root;
  }

  /** The file's current text: its tab's (unsaved edits included) or the disk's. */
  async currentText(path) {
    const tab = this.editor.tabForPath(path);
    if (tab) return this.editor.textOf(tab);
    const result = await api.fs.readFile(path);
    if (result.missing) return '';
    if (result.content === undefined) throw new Error(`${basename(path)} is not a text file.`);
    return result.content;
  }

  /** Open a diff of `path` against `ref` (default HEAD). Returns a summary. */
  async compareWithRef(path, ref = 'HEAD', { focus = true } = {}) {
    const root = await this.repoFor(dirname(path));
    const rel = toGitPath(relative(root, path));
    const old = await api.git.show({ root, ref, path: rel });
    const name = basename(path);
    const description = `${ref} ↔ Working Tree`;
    if (old.binary || old.tooLarge) {
      this.editor.openDiff({ key: `compare:${path}`, targetPath: path, name, description, message: old.binary ? 'Binary file: no diff to show.' : 'The file is too large to compare.', variant: ref, focus });
      return { path, ref, binary: !!old.binary, tooLarge: !!old.tooLarge };
    }
    const original = old.missing ? '' : old.content;
    const modified = await this.currentText(path);
    this.editor.openDiff({ key: `compare:${path}`, targetPath: path, name, description, original, modified, live: !this.editor.tabForPath(path)?.dirty, variant: ref, focus });
    const hunks = computeHunks(original, modified);
    return { path, ref, ...(old.missing ? { notInRef: true } : {}), ...diffStats(hunks), hunks };
  }

  /** Pick a revision (recent commits of the file, or any ref), then compare. */
  async compareWithRevision(path) {
    const root = await this.repoFor(dirname(path));
    const commits = api.git.log({ root, path: toGitPath(relative(root, path)) });
    const typed = { label: 'Enter a branch, tag or commit...', icon: 'edit' };
    const picked = await quickPick(
      commits.then((list) => [
        typed,
        { label: 'HEAD', description: 'the last commit', icon: 'git-commit', ref: 'HEAD' },
        ...list.map((c) => ({ label: c.subject || c.short, description: `${c.short} · ${c.author} · ${c.when}`, icon: 'git-commit', ref: c.sha })),
      ]),
      { title: `Compare ${basename(path)} with...`, placeholder: 'Pick a commit, or type to filter' }
    );
    if (!picked) return null;
    let ref = picked.ref;
    if (!ref) {
      ref = await inputBox({ title: `Compare ${basename(path)} with...`, prompt: 'A branch, tag, commit or expression like HEAD~2', placeholder: 'main', validate: (v) => (/^[A-Za-z0-9_@][A-Za-z0-9_./~^@{}:+-]*$/.test(v.trim()) ? null : 'Not a valid revision.') });
      if (!ref) return null;
      ref = ref.trim();
    }
    return this.compareWithRef(path, ref);
  }

  /** Everything that changed in the repository (against HEAD, or `base`), as `git diff`. */
  async showChanges({ repo, base, focus = true } = {}) {
    const start = repo || this.getRoot();
    if (!start) throw new Error('Open a folder first.');
    const root = await this.repoFor(start);
    const result = await api.git.diff({ root, base });
    const text = result.text || `No changes against ${result.base.ref} (${result.base.short}).\n`;
    this.editor.openDocument({
      key: `changes:${root}`,
      name: 'Changes.diff',
      description: `${basename(root)} · ${result.base.ref === 'HEAD' ? 'HEAD' : result.base.ref} ↔ Working Tree`,
      content: text,
      icon: 'diff',
      meta: { root },
      focus,
    });
    return {
      repo: root,
      base: { ref: result.base.ref, commit: result.base.short, subject: result.base.subject },
      files: result.files.map((f) => ({ status: f.status, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}), ...(f.untracked ? { untracked: true } : {}) })),
      diff: text.length > 60000 ? `${text.slice(0, 60000)}\n… (truncated; ${text.length} characters in all)` : text,
    };
  }
}
