/**
 * One open .excalidraw file in Longhand: Excaliboard's view (its Obsidian TextFileView) for a host that owns the file
 * itself. It decides what text to write, so a drawing is rewritten only after a real edit, and when.
 *  - READ-ONLY: a file that doesn't parse (scene.ts PARSE), or that holds elements this Excalidraw would drop
 *    (editor.tsx CHECK), shows a panel and is never written.
 *  - NO-EDITOR-NO-WRITE: until the editor reports the scene it loaded, nothing is written.
 *  - REAL-CHANGES: scroll, zoom and selection leave the fingerprint unchanged (scene.ts FINGERPRINT): no save. Nor is a
 *    picture that fails to load an edit: Excalidraw marks it failed, and with no unsaved edit that mark becomes part of
 *    the drawing as read, so opening such a drawing doesn't write it.
 *  - SAVE: an edit is written 2 seconds after the last change (Cmd/Ctrl+S: at once), when the tab closes, and before
 *    the window closes. One write at a time; the one after it writes the newest scene.
 *  - OUTSIDE-CHANGE: a version that changed on disk (git, an agent, another editor) replaces an unedited drawing in
 *    place; with unsaved edits, those are kept and saved over it.
 *  - VIEW-STATE: scroll and zoom are reported to the host, which keeps them per drawing (never in the file).
 */
import { checkScene, mountEditor, serializeAsJSON, type EditorHandle, type Scene, type ViewState } from './editor';
import { BLOCKED_SCHEME, SCHEME, WEB_ADDRESS } from './links';
import type { ToolbarMode } from './modes';
import { parseScene, sceneFingerprint, serializeScene, type SceneData } from './scene';

const SAVE_DELAY = 2000;
const fingerprint = (scene: Scene): string => sceneFingerprint(scene.elements, scene.files, scene.appState);
const fields = (element: unknown): Record<string, unknown> | undefined => element as Record<string, unknown> | undefined;
/** What Excalidraw changes when it marks a picture that failed to load. */
const FAILED_PICTURE_KEYS = new Set(['status', 'version', 'versionNonce', 'updated']);

/** REAL-CHANGES: the report's elements with every picture just marked as failed put back as it was; null if none. */
function withoutFailedMarks(before: Scene['elements'] | null, after: Scene['elements']): Scene['elements'] | null {
  if (!before) return null;
  let marked = false;
  const unmarked = after.map((element, i) => {
    const [was, is] = [fields(before[i]), fields(element)];
    if (!was || !is || was === is || was['id'] !== is['id'] || is['type'] !== 'image') return element;
    if (is['status'] !== 'error' || was['status'] === 'error') return element;
    for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) if (!FAILED_PICTURE_KEYS.has(key) && was[key] !== is[key]) return element;
    marked = true;
    return before[i]!;
  });
  return marked ? unmarked : null;
}

/** What the drawing needs from Longhand. */
export interface SessionHost {
  /** The file's name without its extension: the default name of image exports. */
  name: string;
  viewState: ViewState | null;
  toolbarMode?: ToolbarMode;
  /** FOCUS: whether the drawing's tab is the active one (the canvas takes the keyboard only then). */
  isActive(): boolean;
  /** Writes the drawing's new text to its file. */
  write(text: string): Promise<void>;
  /** The drawing has (or no longer has) an edit waiting to be written. */
  dirtyChanged(dirty: boolean): void;
  rememberView(view: ViewState): void;
  toolbarModeChanged?(mode: ToolbarMode): void;
  /** A link on a shape: a web address, or a path or name of a file to open. */
  openLink(target: { url: string } | { file: string }): void;
  /** A message for the user (Longhand shows it in its own way, or the drawing's toast). */
  notify(message: string): void;
}

export class DrawingSession {
  private text: string; // the file's text as last read or written
  private original: SceneData | null = null;
  private handle: EditorHandle | null = null;
  private readOnlyReason: string | null = null;
  private savedFp: string | null = null; // fingerprint of `text`; null until the editor reports its scene
  private lastFp: string | null = null;
  private lastElements: Scene['elements'] | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private dirty = false;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    text: string,
    private readonly host: SessionHost,
  ) {
    this.text = text;
    this.load(text);
  }

  /** READ-ONLY: why the drawing can't be edited, or null. */
  get problem(): string | null {
    return this.readOnlyReason;
  }

  private load(text: string): void {
    this.text = text;
    const parsed = parseScene(text);
    const problem = parsed.ok ? checkScene(parsed.scene) : parsed.error;
    if (!parsed.ok || problem) return this.showError(problem ?? 'It cannot be read.');
    this.readOnlyReason = null;
    this.original = parsed.scene;
    this.mount(parsed.scene);
  }

  private mount(scene: SceneData): void {
    this.unmountEditor();
    const el = document.createElement('div');
    el.className = 'excaliboard-editor';
    this.container.replaceChildren(el);
    this.handle = mountEditor(el, {
      scene,
      theme: 'dark',
      name: this.host.name,
      autoFocus: this.host.isActive(),
      canFocus: () => this.host.isActive(),
      viewMode: false,
      viewState: this.host.viewState,
      toolbarMode: this.host.toolbarMode,
      onToolbarModeChange: (mode) => this.host.toolbarModeChanged?.(mode),
      onChange: (s) => this.onSceneChange(s),
      onLinkOpen: (link) => this.openLink(link),
      onWebPicturesLeftOut: () =>
        this.handle?.toast("Pasted the text without its pictures: they are on the web, and the drawing editor doesn't go online. Copy the picture itself, or save it and drag it in."),
    });
  }

  private onSceneChange(scene: Scene): void {
    const { scrollX, scrollY, zoom, width, height } = scene.appState;
    // VIEW-STATE: only a canvas that is shown has a view worth keeping.
    if (width > 0 && height > 0) this.host.rememberView({ scrollX, scrollY, zoom: zoom.value });
    const fp = fingerprint(scene);
    if (this.savedFp === null) this.savedFp = fp; // the first report is the scene as loaded
    else if (fp !== this.lastFp && this.lastFp === this.savedFp) {
      // REAL-CHANGES: pictures failing to load, with no unsaved edit, and nothing else changed
      const unmarked = withoutFailedMarks(this.lastElements, scene.elements);
      if (unmarked && fingerprint({ ...scene, elements: unmarked }) === this.lastFp) this.savedFp = fp;
    }
    this.lastElements = scene.elements;
    if (fp === this.lastFp) return;
    this.lastFp = fp;
    this.setDirty(fp !== this.savedFp);
    if (this.dirty) this.requestSave();
  }

  private setDirty(dirty: boolean): void {
    if (dirty === this.dirty) return;
    this.dirty = dirty;
    this.host.dirtyChanged(dirty);
  }

  /** Whether an edit is waiting to be written. */
  isDirty(): boolean {
    return this.dirty;
  }

  private requestSave(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save().catch((error: Error) => this.host.notify(`Could not save the drawing: ${error.message}`));
    }, SAVE_DELAY);
  }

  /** SAVE: writes the drawing now if it has an edit (after any write in progress). */
  save(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const next = this.writing.then(() => this.writeNow());
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async writeNow(): Promise<void> {
    const scene = this.savedFp !== null && !this.readOnlyReason ? this.handle?.getScene() : null;
    if (!scene || !this.original) return; // NO-EDITOR-NO-WRITE
    const fp = fingerprint(scene);
    if (fp === this.savedFp) return this.setDirty(false); // REAL-CHANGES: only the view changed
    const text = serializeScene(this.original, scene.elements, scene.appState, scene.files, serializeAsJSON);
    await this.host.write(text);
    this.text = text;
    this.savedFp = fp;
    if (!this.disposed) this.setDirty(this.lastFp !== fp);
  }

  /** The text last read or written: a change on disk with this text is the drawing's own write. */
  get savedText(): string {
    return this.text;
  }

  /** OUTSIDE-CHANGE: the file changed on disk. */
  async changedOnDisk(diskText: string): Promise<void> {
    await this.writing;
    if (diskText === this.text || this.disposed) return;
    if (this.dirty) {
      this.host.notify('The drawing changed on disk while it had unsaved edits: your edits were kept and saved over it.');
      await this.save();
      return;
    }
    const parsed = parseScene(diskText);
    const problem = parsed.ok ? checkScene(parsed.scene) : parsed.error;
    if (!parsed.ok || problem) {
      this.text = diskText;
      return this.showError(problem ?? 'It cannot be read.');
    }
    this.text = diskText;
    this.original = parsed.scene;
    if (this.handle && this.savedFp !== null && !this.readOnlyReason) {
      const applied = this.handle.updateScene(parsed.scene);
      if (!applied) return this.mount(parsed.scene);
      this.savedFp = this.lastFp = fingerprint(applied);
      this.lastElements = applied.elements;
    } else {
      this.readOnlyReason = null;
      this.mount(parsed.scene);
    }
  }

  /** LINKS: web and mail links outside (never a dangerous scheme), anything else names a file. */
  private openLink(link: string): void {
    const text = link.trim();
    if (SCHEME.test(text)) {
      if (!BLOCKED_SCHEME.test(text)) this.host.openLink({ url: text });
      return;
    }
    if (WEB_ADDRESS.test(text)) return this.host.openLink({ url: `https://${text}` });
    const file = text.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]?.trim();
    if (file) this.host.openLink({ file });
  }

  focus(): void {
    this.handle?.focus();
  }

  exportImage(): void {
    if (!this.readOnlyReason) this.handle?.exportImage();
  }

  setName(name: string): void {
    this.handle?.setName(name);
  }

  setToolbarMode(mode: ToolbarMode): void {
    this.handle?.setToolbarMode(mode);
  }

  private unmountEditor(): void {
    this.handle?.unmount();
    this.handle = null;
    this.savedFp = this.lastFp = this.lastElements = null;
  }

  /** Writes a pending edit, then takes the editor down. */
  async dispose(): Promise<void> {
    await this.save().catch(() => undefined);
    this.disposed = true;
    this.unmountEditor();
    this.container.replaceChildren();
  }

  /** READ-ONLY panel: no editor is mounted, so nothing is ever written. */
  private showError(reason: string): void {
    this.unmountEditor();
    this.readOnlyReason = reason;
    this.setDirty(false);
    const panel = document.createElement('div');
    panel.className = 'excaliboard-error';
    const title = document.createElement('h3');
    title.textContent = `Can't open ${this.host.name}.excalidraw`;
    const text = document.createElement('p');
    text.textContent = `${reason} The file has not been changed.`;
    panel.append(title, text);
    this.container.replaceChildren(panel);
  }
}
