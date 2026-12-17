// Monaco diff of one file, with a toolbar for navigation and diff options.

import { repoPath } from "./copy";
import { revertChange } from "./revert-change";
import { diffLines } from "./diff3";
import { lineAfter, lineHunks, rangeEdits } from "./text-edit";
import * as monaco from "./monaco";
import "monaco-editor/esm/vs/basic-languages/monaco.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { api, type Blame, type Change, type FileContent, type MermaidSvg, type RevSpec } from "./api";
import { statusName } from "./changes-panel";
import { copyText, h, icon, infoTip } from "./dom";
import { markBlocks, removedAnchors } from "./markdown-model";
import { blocksOf, renderMarkdown, updateDoc } from "./markdown-preview";
import { NoteLayer, type NoteHandlers, type NoteItem } from "./note-layer";
import { PreviewFind } from "./preview-find";
import { save, settings } from "./settings";
import { GLOW_MONACO, glowMonacoThemes } from "./glow-monaco";

(self as unknown as { MonacoEnvironment: object }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

for (const name of ["plasma", "ember"] as const) monaco.editor.defineTheme(GLOW_MONACO[name], glowMonacoThemes[name]);

export type MonacoTheme = "vs" | "vs-dark" | (typeof GLOW_MONACO)[keyof typeof GLOW_MONACO];

export function setMonacoTheme(name: MonacoTheme) {
  monaco.editor.setTheme(name);
  // The Mermaid diagrams of a preview have the colors of the theme.
  for (const v of views) v.refreshPreview();
}

/** Mermaid diagrams as SVG, by theme and source, so a preview that draws again does not ask again. */
const mermaidCache = new Map<string, Promise<MermaidSvg>>();
function mermaidSvg(source: string): Promise<MermaidSvg> {
  const dark = document.documentElement.dataset.theme === "dark";
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const key = `${dark}\0${bg}\0${source}`;
  let svg = mermaidCache.get(key);
  if (!svg) {
    if (mermaidCache.size > 100) mermaidCache.delete(mermaidCache.keys().next().value!);
    svg = api.mermaidSvg(source, dark, bg);
    mermaidCache.set(key, svg);
  }
  return svg;
}

/** The editor font of the diff and merge views, from the settings. */
export function editorFont(): { fontSize: number; fontFamily?: string } {
  return { fontSize: settings.diffFontSize, ...(settings.diffFontFamily.trim() ? { fontFamily: settings.diffFontFamily.trim() } : {}) };
}

const views = new Set<DiffView>();

/** The diff view that holds an element, for example the target of a key. */
export function diffViewAt(el: Element | null): DiffView | undefined {
  if (!el) return undefined;
  for (const v of views) if (v.el.contains(el)) return v;
  return undefined;
}

/** Applies the diff settings (font, layout options) to every diff view. */
export function applyDiffSettings() {
  for (const v of views) v.applySettings();
}

export class DiffView {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private sides: HTMLElement;
  private stats: HTMLElement;
  private notice: HTMLElement;
  private host: HTMLElement;
  private editor: monaco.editor.IStandaloneDiffEditor;
  /** Shows an added or deleted file: one side has no content. */
  /** Created on first use: most files are shown in the diff editor. */
  private singleEditor: monaco.editor.IStandaloneCodeEditor | null = null;
  private singleHost: HTMLElement;
  /** The rendered Markdown in place of the editors, and its toggle. */
  private previewHost: HTMLElement;
  private previewBtn: HTMLButtonElement;
  /** The texts of a Markdown file on show; null for other files. */
  private markdown: { left: string; right: string; kind: "diff" | "added" | "deleted" | "view" } | null = null;
  /** The editor that shows the file when the preview is off. */
  private editorMode: "diff" | "single" = "diff";
  /** The find bar of the Markdown preview. The editors use the find widget of Monaco. */
  private previewFind: PreviewFind;
  /** In one column: the blocks of the old text, which a diff puts between the new blocks. */
  private oldBlocks: { el: HTMLElement; block: [number, number] }[] = [];
  private path = "";
  /** The file and revision that Annotate shows: the right side, or the left side of a deleted file. */
  private source: { path: string; rev: RevSpec } | null = null;
  private annotateBox: HTMLInputElement;
  private historyBtn: HTMLButtonElement;
  private blameDeco: string[] = [];
  private blameEditor: monaco.editor.IStandaloneCodeEditor | null = null;
  private blameRequest = 0;
  onPrevFile: () => void = () => {};
  onNextFile: () => void = () => {};
  onBlame: (path: string, rev: RevSpec) => Promise<Blame> = () => Promise.reject(new Error("no blame"));
  onBlameClick: (oid: string) => void = () => {};
  onHistory: (path: string) => void = () => {};
  onHide: () => void = () => {};
  /** Open in Editor: the file of the right side, at a line and a column. */
  onOpenInEditor: (path: string, line: number, column: number) => void = () => {};
  /** The place of the cursor after the user moved it in the file. Null until then. */
  private userPos: { line: number; column: number } | null = null;
  /** Local changes only: which changes go into the next commit. */
  private selectable: { excluded: Set<string>; onChange: (excluded: Set<string>, content: string | null) => void } | null = null;
  private hunkDeco: string[] = [];
  /** A file in more than one changelist: the changes of the other changelists, marked in the diff. */
  private listHunks: { start: number; lines: number; label: string }[] = [];
  private listDeco: string[] = [];
  /** Review notes: marked lines of the right side, and their cards. */
  private notes: NoteItem[] = [];
  private readonly noteLayer = new NoteLayer(() => this.rightEditor());
  private noteDeco: string[] = [];
  private singleNoteDeco: string[] = [];
  private menuAt = { x: 0, y: 0 };
  private moveKey: monaco.editor.IContextKey<boolean>;
  /** Local changes only: move the change at a working-tree line to another changelist. */
  onMoveChange: ((line: number, at: { x: number; y: number }) => void) | null = null;
  private hunks: { id: string; glyphLine: number; change: monaco.editor.ILineChange }[] = [];
  /** The texts of the two sides as they came, for Revert This Change. */
  private texts = { left: "", right: "" };
  /** The right side is the working tree: Revert This Change writes the file. Null turns it off. */
  private onRevert: ((path: string, text: string, expected: string) => unknown) | null = null;
  /** The writes of reverts, one after the other: each one expects the text that the one before wrote. */
  private writes: Promise<unknown> = Promise.resolve();
  /** A revert waits for its new diff. The buttons and the line numbers of the old diff are wrong then. */
  private revertPending = false;
  private revertKey: monaco.editor.IContextKey<boolean>;
  private revertDeco: string[] = [];
  private revertGlyphs: { line: number; change: monaco.editor.ILineChange }[] = [];

  constructor() {
    // `action` names the keymap action of the button, for the shortcut hint.
    const btn = (label: string | Node, title: string, fn: () => void, action?: string) => {
      const b = h("button", { class: "icon-button", title, "data-key-action": action }, label);
      b.addEventListener("click", fn);
      return b;
    };
    const toggle = (label: string, key: "sideBySide" | "ignoreWhitespace" | "collapseUnchanged", title: string) => {
      const input = h("input", { type: "checkbox", checked: settings[key], "data-key": key });
      input.addEventListener("change", () => {
        settings[key] = input.checked;
        save();
        this.applyOptions();
      });
      return h("label", { class: "diff-option", title }, input, label);
    };
    this.title = h("span", { class: "diff-title" });
    this.sides = h("span", { class: "diff-sides" });
    this.stats = h("span", { class: "diff-stats" });
    const copyPath = btn(icon("copy"), "Copy Path", () => this.path && void copyText(repoPath(this.path)));
    this.annotateBox = h("input", { type: "checkbox" });
    this.annotateBox.addEventListener("change", () => void this.annotate());
    const annotate = h("label", { class: "diff-option", title: "git blame. Click an annotation to go to its commit." }, this.annotateBox, "Annotate");
    this.historyBtn = btn(icon("history"), "Show History", () => this.source && this.onHistory(this.source.path));
    const editBtn = btn(icon("edit"), "Open in Editor", () => this.openInEditor(), "openInEditor");
    const findBtn = btn(icon("search"), "Find", () => this.find(), "filter");
    findBtn.classList.add("diff-find");
    editBtn.classList.add("diff-open-editor");
    this.previewBtn = h("button", { class: "tb-button diff-preview-toggle", hidden: true }, "Preview");
    this.previewBtn.addEventListener("click", () => {
      settings.markdownPreview = !settings.markdownPreview;
      save();
      this.renderPreview(true);
    });
    const toolbar = h(
      "div",
      { class: "diff-toolbar" },
      // The narrow layout shows the diff as a page; Back closes it. Other layouts hide the button.
      h("button", { class: "icon-button diff-back", title: "Back", "aria-label": "Back", onclick: () => this.onHide() }, icon("back")),
      btn(icon("up"), "Previous change (Shift+F7)", () => this.goToDiff("previous"), "previousChange"),
      btn(icon("down"), "Next change (F7)", () => this.goToDiff("next"), "nextChange"),
      btn(icon("prev-file"), "Previous file (Alt+Up)", () => this.onPrevFile(), "previousFile"),
      btn(icon("next-file"), "Next file (Alt+Down)", () => this.onNextFile(), "nextFile"),
      this.title,
      copyPath,
      this.historyBtn,
      editBtn,
      findBtn,
      this.stats,
      h("span", { class: "spacer" }),
      this.sides,
      this.previewBtn,
      annotate,
      toggle("Side by side", "sideBySide", ""),
      toggle("Ignore whitespace", "ignoreWhitespace", ""),
      toggle("Collapse unchanged", "collapseUnchanged", ""),
      btn(icon("close"), "Hide the diff panel", () => this.onHide(), "hideDiff"),
    );
    this.notice = h("div", { class: "diff-notice" });
    this.host = h("div", { class: "diff-host" });
    this.singleHost = h("div", { class: "diff-host", hidden: true });
    this.previewHost = h("div", { class: "diff-host md-preview", hidden: true, tabIndex: 0 });
    this.previewFind = new PreviewFind(this.previewHost);
    this.el = h("section", { class: "diff" }, toolbar, h("div", { class: "diff-area" }, this.notice, this.host, this.singleHost, this.previewHost, this.previewFind.el));
    this.editor = monaco.editor.createDiffEditor(this.host, {
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      useInlineViewWhenSpaceIsLimited: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderOverviewRuler: true,
      ...editorFont(),
    });
    this.noteLayer.attach(this.editor.getModifiedEditor());
    views.add(this);
    this.applyOptions();
    this.editor.onDidUpdateDiff(() => {
      this.updateStats();
      this.renderHunks();
      this.renderListHunks();
      this.renderNotes();
      this.renderRevert();
      this.markPreview();
    });
    this.trackCursor(this.editor.getModifiedEditor());
    this.editor.getModifiedEditor().onMouseDown((ev) => {
      if (ev.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      // The left lane has the revert buttons, the right lane the check boxes of a commit.
      const glyph = this.revertGlyphs.find((g) => g.line === ev.target.position?.lineNumber);
      const lane = (ev.target.detail as monaco.editor.IMouseTargetMarginData | undefined)?.glyphMarginLane;
      if (glyph && (!this.selectable || lane === monaco.editor.GlyphMarginLane.Left)) return this.revertChange(glyph.change);
      if (!this.selectable) return;
      const line = ev.target.position?.lineNumber;
      const hunk = this.hunks.find((x) => x.glyphLine === line);
      if (!hunk) return;
      const ex = this.selectable.excluded;
      if (ex.has(hunk.id)) ex.delete(hunk.id);
      else ex.add(hunk.id);
      this.renderHunks();
      this.selectable.onChange(ex, ex.size ? this.partialContent() : null);
    });
    this.listenForBlameClicks(this.editor.getModifiedEditor());
    const modified = this.editor.getModifiedEditor();
    this.moveKey = modified.createContextKey("gittorCanMoveChange", false);
    modified.onContextMenu((e) => (this.menuAt = { x: e.event.posx, y: e.event.posy }));
    modified.addAction({
      id: "gittor.moveChange",
      label: "Move to Changelist…",
      precondition: "gittorCanMoveChange",
      contextMenuGroupId: "0_changelist",
      run: (ed) => {
        const line = ed.getPosition()?.lineNumber;
        const fn = this.onMoveChange;
        // Open the menu after the click that chose this action, so that click does not close it.
        if (line && fn) setTimeout(() => fn(line, this.menuAt), 50);
      },
    });
    this.revertKey = modified.createContextKey("gittorCanRevert", false);
    modified.addAction({
      id: "gittor.revertChange",
      label: "Revert This Change",
      precondition: "gittorCanRevert",
      contextMenuGroupId: "0_changelist",
      contextMenuOrder: 0,
      run: (ed) => {
        const line = ed.getPosition()?.lineNumber ?? 0;
        const c = (this.editor.getLineChanges() ?? []).find((x) =>
          x.modifiedEndLineNumber === 0 ? line === x.modifiedStartLineNumber || line === x.modifiedStartLineNumber + 1 : line >= x.modifiedStartLineNumber && line <= x.modifiedEndLineNumber,
        );
        if (c) this.revertChange(c);
      },
    });
    this.message("Select a file");
  }

  /**
   * The right side is the working tree: each change gets a revert button, and the menu gets Revert This
   * Change. `fn` writes the new text of the file when the text on disk is still `expected`, and loads the
   * file again. Null turns it off. Call it before show().
   */
  setRevert(fn: ((path: string, text: string, expected: string) => unknown) | null) {
    this.onRevert = fn;
    this.renderRevert();
  }

  private revertChange(c: monaco.editor.ILineChange) {
    if (!this.onRevert || !this.path || this.revertPending) return;
    const expected = this.texts.right;
    const text = revertChange(this.texts.left, expected, c);
    // The diff shows the result first. The write and the reload of the file come after the paint of the
    // new diff: the request of a large file holds the page for a moment.
    const [revert, path] = [this.onRevert, this.path];
    const count = this.editor.getLineChanges()?.length ?? 0;
    this.revertPending = true;
    const shown = this.nextDiff(count).then(() => {
      this.revertPending = false;
      return new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    });
    this.writes = Promise.all([this.writes, shown]).then(() => revert(path, text, expected)).catch(() => undefined);
    this.revertInModel(c);
    this.texts = { ...this.texts, right: text };
    this.recomputeDiff();
  }

  /**
   * Puts the lines of the left side of a change into the right model, in place of the lines of the right
   * side. The edit touches the lines of the change only, also in a large file. A reload of the file
   * corrects a difference at the end of the file, for example the last line end.
   */
  private revertInModel(c: monaco.editor.ILineChange) {
    const model = this.editor.getModel();
    if (!model) return;
    const [o, m] = [model.original, model.modified];
    const from: string[] = [];
    if (c.originalEndLineNumber > 0) for (let i = c.originalStartLineNumber; i <= c.originalEndLineNumber; i++) from.push(o.getLineContent(i));
    const text = from.join("\n");
    const end = (line: number) => m.getLineMaxColumn(line);
    let range: monaco.Range;
    let insert = text;
    if (c.modifiedEndLineNumber === 0) {
      // The right side has no lines here: the lines of the left side go after the line.
      const line = c.modifiedStartLineNumber;
      if (line === 0) [range, insert] = [new monaco.Range(1, 1, 1, 1), text + "\n"];
      else [range, insert] = [new monaco.Range(line, end(line), line, end(line)), "\n" + text];
    } else if (c.originalEndLineNumber === 0) {
      // The left side has no lines here: the lines of the right side go away, with one line end.
      const [first, last] = [c.modifiedStartLineNumber, c.modifiedEndLineNumber];
      if (last < m.getLineCount()) range = new monaco.Range(first, 1, last + 1, 1);
      else if (first > 1) range = new monaco.Range(first - 1, end(first - 1), last, end(last));
      else range = new monaco.Range(1, 1, last, end(last));
      insert = "";
    } else range = new monaco.Range(c.modifiedStartLineNumber, 1, c.modifiedEndLineNumber, end(c.modifiedEndLineNumber));
    m.pushEditOperations([], [{ range, text: insert }], () => null);
  }

  /** Resolves when the diff has another number of changes than `count`, or after one second. */
  private nextDiff(count: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, 1000);
      const sub = this.editor.onDidUpdateDiff(() => {
        const changes = this.editor.getLineChanges();
        if (changes && changes.length !== count) done();
      });
      function done() {
        clearTimeout(timer);
        sub.dispose();
        resolve();
      }
    });
  }

  /** Toggles between two equal limits of the diff time. */
  private diffLimit = false;
  /**
   * Computes the diff now. After an edit of a model, Monaco waits 200 ms before it computes the diff. A
   * change of an option that the diff reads computes it at once.
   */
  private recomputeDiff() {
    this.diffLimit = !this.diffLimit;
    this.editor.updateOptions({ maxComputationTime: this.diffLimit ? 5001 : 5000 });
  }

  /**
   * The revert buttons (») of the changes, in the middle as in IntelliJ: in the gutter of the right side,
   * at the line between the two sides. They take the left lane of the gutter; the commit check boxes of
   * the Changes tab take the right lane, so both show.
   */
  private renderRevert() {
    const right = this.editor.getModifiedEditor();
    const on = !!this.onRevert && this.notice.hidden && this.singleHost.hidden;
    this.revertKey?.set(on);
    const changes = on ? this.editor.getLineChanges() ?? [] : [];
    const last = right.getModel()?.getLineCount() ?? 1;
    // A change without lines on the right gets the button on the line after it.
    this.revertGlyphs = changes.map((c) => ({
      line: Math.min(last, Math.max(1, c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber + 1 : c.modifiedStartLineNumber)),
      change: c,
    }));
    if (!this.selectable) right.updateOptions({ glyphMargin: changes.length > 0 });
    this.revertDeco = right.deltaDecorations(
      this.revertDeco,
      this.revertGlyphs.map((g) => ({
        range: new monaco.Range(g.line, 1, g.line, 1),
        options: {
          glyphMarginClassName: "revert-glyph",
          glyphMarginHoverMessage: { value: "Revert this change: the working tree gets the lines of the left side" },
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Left, persistLane: true },
        },
      })),
    );
  }

  private listenForBlameClicks(e: monaco.editor.IStandaloneCodeEditor | monaco.editor.ICodeEditor) {
    e.onMouseDown((ev) => {
      if (!this.annotateBox.checked || this.blameEditor !== e || ev.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) return;
      const oid = this.blameOids[(ev.target.position?.lineNumber ?? 0) - 1];
      if (oid) this.onBlameClick(oid);
    });
  }

  private get single(): monaco.editor.IStandaloneCodeEditor {
    if (!this.singleEditor) {
      this.singleEditor = monaco.editor.create(this.singleHost, {
        readOnly: true,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        ...editorFont(),
      });
      this.listenForBlameClicks(this.singleEditor);
      this.trackCursor(this.singleEditor);
      this.noteLayer.attach(this.singleEditor);
    }
    return this.singleEditor;
  }

  private inlineOnly = false;
  /** Side by side, from the setting, unless the layout has room for one column only. */
  private get sideBySide(): boolean {
    return settings.sideBySide && !this.inlineOnly;
  }
  /** The narrow layout shows the diff in one column, and keeps the setting. */
  setInlineOnly(on: boolean) {
    if (on === this.inlineOnly) return;
    this.inlineOnly = on;
    this.applyOptions();
  }

  applySettings() {
    this.applyOptions();
    this.editor.updateOptions(editorFont());
    this.singleEditor?.updateOptions(editorFont());
    for (const box of this.el.querySelectorAll<HTMLInputElement>(".diff-option input[data-key]")) box.checked = !!settings[box.dataset.key as "sideBySide"];
  }

  private applyOptions() {
    this.editor.updateOptions({
      renderSideBySide: this.sideBySide,
      ignoreTrimWhitespace: settings.ignoreWhitespace,
      hideUnchangedRegions: { enabled: settings.collapseUnchanged },
    });
    // The revert buttons move with the layout.
    if (this.revertKey) this.renderRevert();
    // Side by side also chooses one or two columns of the preview.
    if (this.previewHost && !this.previewHost.hidden) this.renderPreview(true);
  }

  goToDiff(target: "next" | "previous") {
    if (!this.previewHost.hidden) return this.previewGo(target);
    this.editor.goToDiff(target);
  }

  focus() {
    this.editor.getModifiedEditor().focus();
  }

  private updateStats() {
    if (!this.notice.hidden) return;
    const changes = this.editor.getLineChanges() ?? [];
    let add = 0;
    let del = 0;
    for (const c of changes) {
      if (c.modifiedEndLineNumber > 0) add += c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1;
      if (c.originalEndLineNumber > 0) del += c.originalEndLineNumber - c.originalStartLineNumber + 1;
    }
    const stats = `+${add} −${del} · ${changes.length} change${changes.length === 1 ? "" : "s"}`;
    // The same numbers again make no new elements.
    if (this.stats.textContent !== stats) {
      this.stats.replaceChildren(
        h("span", { class: "stat-add" }, `+${add}`),
        " ",
        h("span", { class: "stat-del" }, `−${del}`),
        h("span", { class: "muted-inline" }, ` · ${changes.length} change${changes.length === 1 ? "" : "s"}`),
      );
    }
    if (this.placeAfterEdit) {
      // The new diff can add or remove space above the line of the view, so the line goes back to its
      // place. Not when the user scrolled since the edit.
      const ed = this.editor.getModifiedEditor();
      const p = this.placeAfterEdit;
      this.placeAfterEdit = null;
      if (Math.abs(ed.getScrollTop() - p.set) < 1) ed.setScrollTop(ed.getTopForLineNumber(p.line) + p.offset);
      this.revealFirst = false;
    } else if (this.keepScroll) {
      // The same file again: the new diff can move the view, so the old place comes back after it.
      const ed = this.editor.getModifiedEditor();
      ed.setScrollTop(this.keepScroll.top);
      ed.setScrollLeft(this.keepScroll.left);
      this.keepScroll = null;
      this.revealFirst = false;
    } else if (changes.length && this.revealFirst) {
      // Only once for a new file: a later update of the same diff keeps the place of the user.
      this.editor.revealLineInCenter(changes[0].modifiedStartLineNumber || 1);
      this.revealFirst = false;
    }
  }

  private blameOids: (string | null)[] = [];

  /**
   * Turns on the check boxes of the changes, for a local file. Unchecked changes stay out of the commit.
   * Call it before show().
   */
  setSelectable(sel: { excluded: Set<string>; onChange: (excluded: Set<string>, content: string | null) => void } | null) {
    this.selectable = sel;
    this.editor.getModifiedEditor().updateOptions({ glyphMargin: !!sel });
    this.renderHunks();
  }

  /** Local changes: allows "Move to Changelist". Null turns it off. */
  setMoveChange(fn: ((line: number, at: { x: number; y: number }) => void) | null) {
    this.onMoveChange = fn;
    this.moveKey.set(!!fn);
  }

  /** Marks the changes that are in other changelists. Call it before show(). */
  setListHunks(hunks: { start: number; lines: number; label: string }[]) {
    this.listHunks = hunks;
    this.renderListHunks();
  }

  private renderListHunks() {
    const ed = this.editor.getModifiedEditor();
    const lineCount = ed.getModel()?.getLineCount() ?? 0;
    const deco: monaco.editor.IModelDeltaDecoration[] = [];
    if (this.notice.hidden && this.singleHost.hidden) {
      for (const x of this.listHunks) {
        // A change that only removes lines shows on the line after the removal.
        const start = Math.max(1, Math.min(lineCount, x.lines ? x.start : x.start + 1));
        const end = Math.max(start, Math.min(lineCount, x.lines ? x.start + x.lines - 1 : start));
        deco.push({
          range: new monaco.Range(start, 1, end, 1),
          options: {
            isWholeLine: true,
            className: "hunk-other-list",
            linesDecorationsClassName: "hunk-other-list-bar",
            hoverMessage: { value: `This change is in the changelist ${x.label}` },
          },
        });
      }
    }
    this.listDeco = ed.deltaDecorations(this.listDeco, deco);
  }

  /** Shows review notes on the right side: a mark on each line and a card at its right. With handlers,
   * the user can add a note with the note icon in the gutter or with a double click on a line. show()
   * clears the notes and the handlers, so call it after show(). */
  setNotes(notes: NoteItem[], handlers: NoteHandlers | null = null) {
    this.notes = notes;
    this.renderNotes();
    this.noteLayer.set(notes, handlers);
  }

  /** The editor of the right side: the modified side, or the one editor of an added file. */
  private rightEditor(): monaco.editor.ICodeEditor {
    return this.singleHost.hidden ? this.editor.getModifiedEditor() : this.single;
  }

  private trackCursor(e: monaco.editor.ICodeEditor) {
    e.onDidChangeCursorPosition((ev) => {
      if (ev.source === "mouse" || ev.source === "keyboard") this.userPos = { line: ev.position.lineNumber, column: ev.position.column };
    });
  }

  /** The file of the right side, or "" when the view shows no file. */
  get currentPath(): string {
    return this.path;
  }

  /** Where Open in Editor goes: the cursor after the user moved it, else the first change on the screen,
   * else the first line on the screen. */
  editorPosition(): { line: number; column: number } {
    if (this.userPos) return this.userPos;
    const ed = this.rightEditor();
    const top = ed.getVisibleRanges()[0];
    if (!top) return { line: 1, column: 1 };
    const changes = this.singleHost.hidden ? (this.editor.getLineChanges() ?? []) : [];
    const first = changes.map((c) => Math.max(1, c.modifiedStartLineNumber)).find((l) => l >= top.startLineNumber && l <= top.endLineNumber);
    return { line: first ?? top.startLineNumber, column: 1 };
  }

  /** Opens the find widget of the editor that shows, or the find bar of the Markdown preview. */
  find() {
    if (!this.notice.hidden) return;
    if (!this.previewHost.hidden) return this.previewFind.show();
    const ed = this.editorMode === "single" ? this.single : this.editor.getModifiedEditor();
    ed.focus();
    void ed.getAction("actions.find")?.run();
  }

  openInEditor() {
    if (!this.path) return;
    const p = this.editorPosition();
    this.onOpenInEditor(this.path, p.line, p.column);
  }

  /** The line of the cursor on the right side, 1-based. */
  cursorLine(): number {
    return this.rightEditor().getPosition()?.lineNumber ?? 1;
  }

  revealLine(line: number) {
    const ed = this.rightEditor();
    ed.revealLineInCenter(line);
    ed.setPosition({ lineNumber: line, column: 1 });
    this.userPos = { line, column: 1 };
  }

  private renderNotes() {
    const deco = (ed: monaco.editor.ICodeEditor): monaco.editor.IModelDeltaDecoration[] => {
      const count = ed.getModel()?.getLineCount() ?? 0;
      return this.notes
        .filter((n) => n.line >= 1 && n.line <= count && !n.resolved)
        .map((n) => ({
          range: new monaco.Range(n.line, 1, Math.min(Math.max(n.endLine, n.line), count), 1),
          options: { isWholeLine: true, className: "review-note-line", linesDecorationsClassName: "review-note-bar" },
        }));
    };
    const onSingle = !this.singleHost.hidden;
    this.noteDeco = this.editor.getModifiedEditor().deltaDecorations(this.noteDeco, onSingle ? [] : deco(this.editor.getModifiedEditor()));
    if (this.singleEditor) this.singleNoteDeco = this.singleEditor.deltaDecorations(this.singleNoteDeco, onSingle ? deco(this.singleEditor) : []);
  }

  private renderHunks() {
    const ed = this.editor.getModifiedEditor();
    const changes = this.selectable && this.notice.hidden && this.singleHost.hidden ? this.editor.getLineChanges() ?? [] : [];
    this.hunks = changes.map((c) => ({
      id: `${c.originalStartLineNumber}:${c.originalEndLineNumber}:${c.modifiedStartLineNumber}:${c.modifiedEndLineNumber}`,
      glyphLine: Math.max(1, c.modifiedStartLineNumber),
      change: c,
    }));
    // Drop exclusions of changes that are gone.
    if (this.selectable && changes.length) {
      const ids = new Set(this.hunks.map((x) => x.id));
      let dropped = false;
      for (const id of [...this.selectable.excluded]) {
        if (!ids.has(id)) {
          this.selectable.excluded.delete(id);
          dropped = true;
        }
      }
      if (dropped) this.selectable.onChange(this.selectable.excluded, this.selectable.excluded.size ? this.partialContent() : null);
    }
    const deco: monaco.editor.IModelDeltaDecoration[] = [];
    for (const x of this.hunks) {
      const off = this.selectable!.excluded.has(x.id);
      deco.push({
        range: new monaco.Range(x.glyphLine, 1, x.glyphLine, 1),
        options: {
          glyphMarginClassName: off ? "hunk-off" : "hunk-on",
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Right, persistLane: true },
          glyphMarginHoverMessage: { value: off ? "This change stays out of the commit. Click to include it." : "This change goes into the commit. Click to leave it out." },
        },
      });
      if (off && x.change.modifiedEndLineNumber > 0) {
        deco.push({
          range: new monaco.Range(x.change.modifiedStartLineNumber, 1, x.change.modifiedEndLineNumber, 1),
          options: { isWholeLine: true, className: "hunk-excluded" },
        });
      }
    }
    this.hunkDeco = ed.deltaDecorations(this.hunkDeco, deco);
  }

  /** The file content with only the checked changes applied to the left side. */
  private partialContent(): string {
    const model = this.editor.getModel()!;
    const a = model.original.getLinesContent();
    const b = model.modified.getLinesContent();
    const out: string[] = [];
    let pos = 1;
    for (const x of this.hunks) {
      const c = x.change;
      const oStart = c.originalEndLineNumber === 0 ? c.originalStartLineNumber + 1 : c.originalStartLineNumber;
      const oEnd = c.originalEndLineNumber === 0 ? c.originalStartLineNumber : c.originalEndLineNumber;
      out.push(...a.slice(pos - 1, oStart - 1));
      if (this.selectable!.excluded.has(x.id)) out.push(...a.slice(oStart - 1, oEnd));
      else if (c.modifiedEndLineNumber > 0) out.push(...b.slice(c.modifiedStartLineNumber - 1, c.modifiedEndLineNumber));
      pos = oEnd + 1;
    }
    out.push(...a.slice(pos - 1));
    return out.join(model.modified.getEOL());
  }

  /** Sets what Annotate and History use for the file on show. */
  setSource(source: { path: string; rev: RevSpec } | null) {
    this.source = source;
    this.historyBtn.disabled = !source;
  }

  private clearBlame() {
    this.blameRequest++;
    // The message of an earlier Annotate that failed goes; each click must not add one more.
    for (const e of this.stats.querySelectorAll(".blame-error")) e.remove();
    if (this.blameEditor) {
      this.blameEditor.updateOptions({ lineNumbers: "on", lineNumbersMinChars: 5 });
      this.blameDeco = this.blameEditor.deltaDecorations(this.blameDeco, []);
    }
    this.blameEditor = null;
    this.blameOids = [];
  }

  /** Shows the annotations of the source file in the gutter of the right editor. */
  private async annotate() {
    this.clearBlame();
    if (!this.annotateBox.checked || !this.source || !this.notice.hidden) return;
    const req = this.blameRequest;
    const editor = this.singleHost.hidden ? this.editor.getModifiedEditor() : this.single;
    let blame: Blame;
    try {
      blame = await this.onBlame(this.source.path, this.source.rev);
    } catch (e) {
      if (req === this.blameRequest) this.stats.append(h("span", { class: "muted-inline blame-error" }, ` · annotate: ${String(e).replace(/^Error: /, "")}`));
      return;
    }
    if (req !== this.blameRequest) return;
    const now = Date.now() / 1000;
    const times = blame.commits.filter((c) => !c.uncommitted).map((c) => c.time);
    const oldest = Math.min(now, ...times);
    const labels: string[] = [];
    const deco: monaco.editor.IModelDeltaDecoration[] = [];
    this.blameOids = [];
    blame.lines.forEach((ci, i) => {
      const c = blame.commits[ci];
      const first = i === 0 || blame.lines[i - 1] !== ci;
      this.blameOids.push(c.uncommitted ? null : c.oid);
      const date = new Date(c.time * 1000).toISOString().slice(0, 10);
      labels.push(!first ? "" : c.uncommitted ? "not committed" : `${date} ${c.author.length > 14 ? c.author.slice(0, 13) + "…" : c.author}`);
      // Newer lines get a stronger color, as in IntelliJ.
      const age = c.uncommitted ? 0 : Math.min(4, Math.floor(((now - c.time) / Math.max(1, now - oldest)) * 5));
      deco.push({
        range: new monaco.Range(i + 1, 1, i + 1, 1),
        options: {
          linesDecorationsClassName: `blame-age-${age}`,
          lineNumberClassName: first ? "blame-first" : "blame-rest",
          lineNumberHoverMessage: c.uncommitted ? { value: "Not committed yet" } : { value: `**${c.oid.slice(0, 8)}** ${c.author}, ${date}\n\n${c.summary}` },
        } as monaco.editor.IModelDecorationOptions,
      });
    });
    editor.updateOptions({ lineNumbers: (n: number) => labels[n - 1] ?? "", lineNumbersMinChars: 26 });
    this.blameDeco = editor.deltaDecorations([], deco);
    this.blameEditor = editor;
  }

  /** The names of the two sides, for the toolbar and the labels of the preview columns. */
  private sideNames: [string, string] = ["", ""];

  setSides(left: string, right: string) {
    this.sideNames = [left, right];
    // One name only: a file without a diff.
    const text = right ? `${left}  ⟷  ${right}` : left;
    if (this.sides.textContent !== text) this.sides.textContent = text;
  }

  /** `info` is an explanation in the tooltip of an info icon after the text. */
  message(text: string, title = "", info?: string) {
    this.shownKey = "";
    this.clearBlame();
    this.noteLayer.clear();
    this.setSource(null);
    this.path = "";
    this.userPos = null;
    this.sides.textContent = "";
    this.title.textContent = title;
    delete this.title.dataset.key;
    this.stats.textContent = "";
    this.notice.replaceChildren(text, info ? infoTip(info) : "");
    this.notice.hidden = false;
    this.setModels("", "", undefined);
    this.markdown = null;
    this.renderPreview();
  }

  /** True when the view shows this file with these texts already. */
  shows(change: Change, left: FileContent, right: FileContent): boolean {
    return this.notice.hidden && this.shownKey === JSON.stringify([change.path, change.old_path, change.status, left, right]);
  }

  /** Shows a file without changes: its text in one editor, without colors. For the Files tab. */
  showFile(path: string, content: FileContent) {
    this.show({ status: "M", path, old_path: null }, { text: null, binary: false, size: 0, missing: true }, content, true);
  }

  show(change: Change, left: FileContent, right: FileContent, view = false) {
    // The same file with the same texts, for example after a change of another file on disk: the diff
    // stays as it is. A new diff would draw both editors again, and the view would flash.
    const key = JSON.stringify([change.path, change.old_path, change.status, left, right, view]);
    if (key === this.shownKey && this.notice.hidden) return;
    this.shownKey = key;
    this.clearBlame();
    this.notes = [];
    this.noteLayer.clear();
    queueMicrotask(() => void this.annotate());
    // The same file again (for example after it changed on disk): keep the scroll position.
    const same = change.path === this.path && this.notice.hidden && this.editorMode === "diff";
    this.keepView = same ? this.editor.getModifiedEditor().saveViewState() : null;
    const ed = this.editor.getModifiedEditor();
    this.keepScroll = same ? { top: ed.getScrollTop(), left: ed.getScrollLeft() } : null;
    this.revealFirst = !same;
    if (!same) this.userPos = null;
    this.path = change.path;
    // A submodule, or a Git LFS object that is not downloaded.
    const note = left.note ?? right.note;
    const titleKey = JSON.stringify([change.status, change.old_path, change.path, note, view]);
    if (titleKey !== this.title.dataset.key) {
      this.title.dataset.key = titleKey;
      this.title.replaceChildren(
        view ? "" : h("span", { class: `status status-${change.status}`, title: statusName(change.status) }, change.status),
        view ? "" : " ",
        change.old_path ? `${change.old_path} → ${change.path}` : change.path,
      );
      if (note) this.title.append(h("span", { class: "muted-inline diff-note" }, ` · ${note}`));
    }
    // The numbers of the same file stay until the new diff is ready.
    if (!same) this.stats.textContent = "";
    const tooBig = (f: FileContent) => !f.binary && !f.missing && f.text === null && f.size > 0;
    if (left.binary || right.binary) return this.showNotice("Binary file", "The contents cannot be compared as text.");
    if (tooBig(left) || tooBig(right)) return this.showNotice("File too large", "The file is larger than 5 MB. The diff is not shown.");
    this.notice.hidden = true;
    const lang = languageFor(change.path);
    const kind = view ? "view" : left.missing === right.missing ? "diff" : right.missing ? "deleted" : "added";
    // A file of the Files tab shows in one column without a label: there is nothing to compare.
    this.markdown = lang === "markdown" ? { left: left.text ?? "", right: right.text ?? "", kind } : null;
    if (kind !== "diff") this.showSingle(kind === "deleted" ? left.text ?? "" : right.text ?? "", lang, kind);
    else this.setModels(left.text ?? "", right.text ?? "", lang);
    this.renderPreview(same);
  }

  /**
   * Shows the rendered Markdown in place of the editors when the file is Markdown and the preview is on;
   * else the editor of the file. `keep` keeps the scroll position, for the same file.
   */
  private renderPreview(keep = false) {
    const on = !!this.markdown && settings.markdownPreview;
    this.previewBtn.hidden = !this.markdown;
    this.previewBtn.classList.toggle("on", on);
    this.previewBtn.title = on ? "Show the Markdown source" : "Show the rendered Markdown";
    // Annotate needs the lines of the source.
    this.annotateBox.disabled = on;
    if (!on || !this.markdown) {
      const was = !this.previewHost.hidden;
      this.previewHost.hidden = true;
      if (this.previewFind.open) this.previewFind.close();
      this.previewHost.replaceChildren();
      this.previewLayout = "";
      this.oldBlocks = [];
      if (this.notice.hidden) {
        this.host.hidden = this.editorMode !== "diff";
        this.singleHost.hidden = this.editorMode !== "single";
        if (was && this.annotateBox.checked) void this.annotate();
      }
      return;
    }
    const top = keep ? this.previewHost.scrollTop : 0;
    this.host.hidden = true;
    this.singleHost.hidden = true;
    this.previewHost.hidden = false;
    const source = this.source;
    const ctx = {
      dir: this.path.includes("/") ? this.path.slice(0, this.path.lastIndexOf("/")) : "",
      loadImage: source ? (p: string) => api.imageData(source.rev, p) : null,
      mermaid: mermaidSvg,
      openUrl: (url: string) => void api.openUrl(url),
    };
    const m = this.markdown;
    // The columns: the text and the label of each.
    let texts: [string, string][];
    if (m.kind === "view") texts = [[m.right, ""]];
    else if (m.kind !== "diff") texts = [[m.kind === "deleted" ? m.left : m.right, m.kind === "deleted" ? "Deleted file" : "New file"]];
    else if (this.sideBySide) texts = [[m.left, this.sideNames[0] || "Before"], [m.right, this.sideNames[1] || "After"]];
    else texts = [[m.right, this.sideNames[1] || "After"]];
    // In one column, the old blocks that a change removed show between the new blocks.
    for (const b of this.oldBlocks) b.el.remove();
    this.oldBlocks = m.kind === "diff" && !this.sideBySide ? blocksOf(renderMarkdown(m.left, ctx)) : [];
    const layout = `${this.path}\0${m.kind}\0${this.sideBySide}\0${texts.map((t) => t[1]).join("\0")}`;
    const docs = [...this.previewHost.querySelectorAll<HTMLElement>(".md-col > .md-body")];
    if (keep && layout === this.previewLayout && docs.length === texts.length) {
      // The same file again, changed on disk: the blocks with the same source keep their elements.
      texts.forEach(([text], i) => updateDoc(docs[i], renderMarkdown(text, ctx), text));
    } else {
      const cols = texts.map(([text, label]) => {
        const doc = renderMarkdown(text, ctx);
        updateDoc(doc, doc, text);
        return h("div", { class: "md-col" }, label ? h("div", { class: "md-col-label" }, label) : "", doc);
      });
      this.previewHost.replaceChildren(h("div", { class: `md-cols md-cols-${cols.length}` }, ...cols));
      this.previewHost.scrollTop = top;
    }
    this.previewLayout = layout;
    this.previewFind.refresh();
    this.markPreview();
  }

  /** The file and the columns of the preview that shows, to update it in place. */
  private previewLayout = "";

  /** Draws the preview again, for example in the colors of a new theme. */
  refreshPreview() {
    // All blocks draw again: the colors of the diagrams are in their images.
    this.previewLayout = "";
    if (!this.previewHost.hidden) this.renderPreview(true);
  }

  /** Marks the blocks that the diff changed: green added, red removed, yellow changed. */
  private markPreview() {
    if (this.previewHost.hidden || this.markdown?.kind !== "diff") return;
    const changes = this.editor.getLineChanges() ?? [];
    const docs = [...this.previewHost.querySelectorAll<HTMLElement>(".md-col > .md-body")];
    const mark = (blocks: { el: HTMLElement; block: [number, number] }[], side: "original" | "modified") => {
      const marks = markBlocks(blocks.map((b) => b.block), changes, side);
      blocks.forEach((b, i) => {
        b.el.classList.remove("md-added", "md-removed", "md-changed");
        const m = marks[i];
        if (m) b.el.classList.add(`md-${m}`);
      });
    };
    if (docs.length === 2) {
      mark(blocksOf(docs[0]), "original");
      mark(blocksOf(docs[1]), "modified");
      return;
    }
    const doc = docs[0];
    for (const b of this.oldBlocks) b.el.remove();
    const blocks = blocksOf(doc);
    mark(blocks, "modified");
    const anchors = removedAnchors(this.oldBlocks.map((b) => b.block), changes);
    this.oldBlocks.forEach((b, i) => {
      const at = anchors[i];
      if (at === null) return;
      b.el.classList.remove("md-added", "md-changed");
      b.el.classList.add("md-removed");
      // Before the new block that holds the line, so the old text comes first, as in a diff.
      const before = blocks.find((x) => x.block[1] >= at)?.el;
      if (before) doc.insertBefore(b.el, before);
      else doc.append(b.el);
    });
  }

  /** Scrolls the preview to the next or the previous marked block (F7, Shift+F7). */
  private previewGo(target: "next" | "previous") {
    const box = this.previewHost.getBoundingClientRect();
    const tops = [...this.previewHost.querySelectorAll<HTMLElement>(".md-added, .md-removed, .md-changed")]
      .map((el) => el.getBoundingClientRect().top - box.top + this.previewHost.scrollTop)
      .sort((a, b) => a - b);
    const now = this.previewHost.scrollTop + 24;
    const to = target === "next" ? tops.find((t) => t > now + 4) : [...tops].reverse().find((t) => t < now - 4);
    if (to !== undefined) this.previewHost.scrollTop = Math.max(0, to - 24);
  }

  /** An added or deleted file: its whole content in one editor, marked as added or removed. */
  private showSingle(text: string, lang: string | undefined, kind: "added" | "deleted" | "view") {
    this.editorMode = "single";
    this.host.hidden = true;
    this.singleHost.hidden = false;
    const old = this.single.getModel();
    const model = monaco.editor.createModel(text, lang);
    this.single.setModel(model);
    old?.dispose();
    const lines = text.endsWith("\n") ? model.getLineCount() - 1 : model.getLineCount();
    if (kind === "view") return void this.stats.replaceChildren();
    this.single.createDecorationsCollection([
      {
        range: new monaco.Range(1, 1, Math.max(1, lines), 1),
        options: { isWholeLine: true, className: kind === "added" ? "line-added" : "line-deleted" },
      },
    ]);
    this.stats.replaceChildren(
      kind === "added" ? h("span", { class: "stat-add" }, `+${lines}`) : h("span", { class: "stat-del" }, `−${lines}`),
      h("span", { class: "muted-inline" }, kind === "added" ? " · new file" : " · deleted file"),
    );
  }

  private showNotice(text: string, info: string) {
    this.notice.replaceChildren(text, infoTip(info));
    this.notice.hidden = false;
    this.setModels("", "", undefined);
    this.markdown = null;
    this.renderPreview();
  }

  /** The file and the texts that the diff shows, to skip a show of the same diff. */
  private shownKey = "";
  private keepView: monaco.editor.ICodeEditorViewState | null = null;
  /** The scroll position of the same file, for after its new diff. */
  private keepScroll: { top: number; left: number } | null = null;
  /** After an edit of the texts in place: the line at the top of the view, and where the view was put. */
  private placeAfterEdit: { line: number; offset: number; set: number } | null = null;
  /** Scroll to the first change when the diff is ready; not when the same file is shown again. */
  private revealFirst = true;

  private setModels(a: string, b: string, lang: string | undefined) {
    this.texts = { left: a, right: b };
    const old = this.editor.getModel();
    // The same file, changed on disk: new texts in the models that show now. The editors keep their
    // lines on the screen, so the view does not flash.
    if (this.keepView && old && !this.host.hidden && old.modified.getLanguageId() === (lang ?? "plaintext")) {
      // Only the lines that changed get new text. The other lines, the cursor and the selection stay.
      // The first line of the view stays at its place, also when lines above it come or go.
      const ed = this.editor.getModifiedEditor();
      const first = ed.getVisibleRanges()[0]?.startLineNumber ?? 1;
      const offset = ed.getScrollTop() - ed.getTopForLineNumber(first);
      let line = first;
      let edited = false;
      for (const [m, t] of [[old.original, a], [old.modified, b]] as const) {
        const [before, after] = [m.getLinesContent(), t.split(/\r?\n/)];
        const hunks = lineHunks(before, after, diffLines);
        if (!hunks.length) continue;
        edited = true;
        const edits = rangeEdits(before, after, hunks).map((e) => ({ range: new monaco.Range(e.startLine, e.startColumn, e.endLine, e.endColumn), text: e.text }));
        m.pushEditOperations([], edits, () => null);
        if (m === old.modified) line = lineAfter(first - 1, hunks) + 1;
      }
      const top = ed.getTopForLineNumber(line) + offset;
      ed.setScrollTop(top);
      this.placeAfterEdit = { line, offset, set: ed.getScrollTop() };
      this.keepView = null;
      this.keepScroll = null;
      if (edited) this.recomputeDiff();
      return;
    }
    this.editorMode = "diff";
    this.host.hidden = false;
    this.singleHost.hidden = true;
    const modified = monaco.editor.createModel(b, lang);
    // The colors of brackets parse the whole file again after each edit: too slow for a large file.
    this.editor.updateOptions({ bracketPairColorization: { enabled: modified.getLineCount() <= LARGE_FILE_LINES } });
    this.editor.setModel({ original: monaco.editor.createModel(a, lang), modified });
    // A diff of the old models can still run in the worker. It fails with "no diff result available"
    // when its models are gone, so they go a little later.
    if (old) setTimeout(() => {
      old.original.dispose();
      old.modified.dispose();
    }, 3000);
    if (this.keepView) {
      const ed = this.editor.getModifiedEditor();
      ed.restoreViewState(this.keepView);
      if (this.keepScroll) ed.setScrollTop(this.keepScroll.top);
      this.keepView = null;
    }
  }
}

/** From this number of lines, a file shows without the colors of brackets. */
const LARGE_FILE_LINES = 20000;

export function languageFor(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ext = name.includes(".") ? "." + name.split(".").pop() : name;
  for (const l of monaco.languages.getLanguages()) {
    if (l.extensions?.includes(ext) || l.filenames?.map((f) => f.toLowerCase()).includes(name)) return l.id;
  }
  return undefined;
}
