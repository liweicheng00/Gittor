// A read-only view in three columns: the left side, the common ancestor in the middle, the right side.
// It has the look of the merge window. The Compare window uses it.

import * as monaco from "./monaco";
import type { FileContent } from "./api";
import { editorFont, languageFor } from "./diff-view";
import { merge3, splitLines, type Chunk } from "./diff3";
import { h, icon, infoTip } from "./dom";

export interface ThreeWaySide {
  label: string;
  content: FileContent;
}

type Key = 0 | 1 | 2;
/** The range of a chunk in each column: left, ancestor, right. */
const rangeOf = (c: Chunk, k: Key): [number, number] => (k === 0 ? c.ours : k === 1 ? c.base : c.theirs);

export class ThreeWayView {
  readonly el: HTMLElement;
  private editors: monaco.editor.IStandaloneCodeEditor[] = [];
  private models: monaco.editor.ITextModel[] = [];
  private titles: HTMLElement[];
  private status = h("span", { class: "merge-status tw-status" });
  private msg = h("div", { class: "tw-message muted", hidden: true });
  private body: HTMLElement;
  private deco: string[][] = [[], [], []];
  private zones: string[][] = [[], [], []];
  private chunks: Chunk[] = [];
  private current = -1;
  private syncing = false;
  /** The texts that show now, to skip a draw of the same texts. */
  private shownKey = "";

  constructor() {
    const btn = (label: Node, title: string, run: () => void) => {
      const b = h("button", { class: "tb-button", title }, label);
      b.addEventListener("click", run);
      return b;
    };
    this.titles = ["ours", "result", "theirs"].map((cls) => h("div", { class: `merge-col-title tw-col-title ${cls}` }));
    const hosts = [0, 1, 2].map(() => h("div", { class: "tw-editor" }));
    this.body = h("div", { class: "tw-body" }, h("div", { class: "tw-titles" }, ...this.titles), h("div", { class: "tw-editors" }, ...hosts));
    this.el = h(
      "div",
      { class: "three-way", tabIndex: -1 },
      h(
        "div",
        { class: "merge-toolbar" },
        btn(icon("up"), "Previous change (Shift+F7)", () => this.go(-1)),
        btn(icon("down"), "Next change (F7)", () => this.go(1)),
        h("span", { class: "spacer" }),
        this.status,
      ),
      this.body,
      this.msg,
    );
    const options: monaco.editor.IStandaloneEditorConstructionOptions = {
      automaticLayout: true,
      readOnly: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      folding: false,
      renderLineHighlight: "none",
      lineNumbersMinChars: 3,
      overviewRulerLanes: 0,
      ...editorFont(),
    };
    for (const host of hosts) {
      const model = monaco.editor.createModel("");
      this.models.push(model);
      this.editors.push(monaco.editor.create(host, { ...options, model }));
    }
    for (const e of this.editors) {
      e.onDidScrollChange((ev) => {
        if (this.syncing || !ev.scrollTopChanged) return;
        this.syncing = true;
        for (const o of this.editors) if (o !== e) o.setScrollTop(ev.scrollTop);
        this.syncing = false;
      });
    }
    this.el.addEventListener("keydown", (e) => {
      if (e.key !== "F7") return;
      e.preventDefault();
      this.go(e.shiftKey ? -1 : 1);
    });
  }

  /** Shows a message in place of the editors. */
  message(text: string, info?: string) {
    this.shownKey = "";
    this.body.hidden = true;
    this.msg.hidden = false;
    this.msg.replaceChildren(text, info ? infoTip(info) : "");
    this.status.textContent = "";
  }

  /** Shows the three versions of a file: left, the common ancestor, right. */
  show(path: string, sides: [ThreeWaySide, ThreeWaySide, ThreeWaySide]) {
    if (sides.some((s) => s.content.binary)) return this.message("Binary file", "The contents cannot be compared as text.");
    const texts = sides.map((s) => s.content.text ?? "");
    const key = JSON.stringify([path, sides.map((s) => s.label), texts]);
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.body.hidden = false;
    this.msg.hidden = true;
    sides.forEach((s, i) => {
      const label = s.label + (s.content.missing ? " (none)" : "");
      this.titles[i].textContent = label;
      this.titles[i].title = label;
    });
    const lang = languageFor(path) ?? "plaintext";
    this.models.forEach((m, i) => {
      monaco.editor.setModelLanguage(m, lang);
      if (m.getValue() !== texts[i]) m.setValue(texts[i]);
    });
    const [left, base, right] = texts.map(splitLines);
    this.chunks = merge3(base, left, right).filter((c) => c.kind !== "same");
    this.current = -1;
    this.draw();
    for (const e of this.editors) e.setScrollTop(0);
    if (this.chunks.length) requestAnimationFrame(() => this.go(1));
  }

  private go(dir: number) {
    if (!this.chunks.length) return;
    const n = this.chunks.length;
    this.current = this.current < 0 ? (dir > 0 ? 0 : n - 1) : (this.current + dir + n) % n;
    const c = this.chunks[this.current];
    const e = this.editors[1];
    e.revealLineInCenter(Math.min(c.base[0] + 1, e.getModel()!.getLineCount()));
    this.draw();
  }

  private draw() {
    const conflicts = this.chunks.filter((c) => c.kind === "conflict").length;
    const n = this.chunks.length;
    this.status.textContent = n ? `${n} change${n === 1 ? "" : "s"}${conflicts ? `, ${conflicts} conflict${conflicts === 1 ? "" : "s"}` : ""}` : "No changes";
    this.status.classList.toggle("done", conflicts === 0);
    this.editors.forEach((e, i) => {
      const k = i as Key;
      const count = e.getModel()!.getLineCount();
      const list: monaco.editor.IModelDeltaDecoration[] = [];
      this.chunks.forEach((c, at) => {
        // A change of one side only leaves the other side as the ancestor: that side shows no mark.
        if ((k === 0 && c.kind === "theirs") || (k === 2 && c.kind === "ours")) return;
        const [s, end] = rangeOf(c, k);
        const extra = at === this.current ? " m-current" : "";
        if (end > s) {
          list.push({ range: new monaco.Range(s + 1, 1, end, 1), options: { isWholeLine: true, className: `m-${c.kind}${extra}`, linesDecorationsClassName: `m-${c.kind}-bar` } });
        } else {
          const l = Math.min(s + 1, count);
          const gap = s + 1 > count ? `m-${c.kind}-gap-after` : `m-${c.kind}-gap`;
          list.push({ range: new monaco.Range(l, 1, l, 1), options: { isWholeLine: true, className: `${gap}${extra}` } });
        }
      });
      this.deco[i] = e.deltaDecorations(this.deco[i], list);
      // Blank space under a shorter chunk keeps the three versions side by side.
      e.changeViewZones((acc) => {
        for (const id of this.zones[i]) acc.removeZone(id);
        this.zones[i] = [];
        for (const c of this.chunks) {
          const own = rangeOf(c, k);
          const pad = Math.max(...([0, 1, 2] as Key[]).map((o) => rangeOf(c, o)[1] - rangeOf(c, o)[0])) - (own[1] - own[0]);
          if (pad > 0) this.zones[i].push(acc.addZone({ afterLineNumber: own[1], heightInLines: pad, domNode: h("div", { class: "m-zone" }) }));
        }
      });
    });
  }

  dispose() {
    for (const e of this.editors) e.dispose();
    for (const m of this.models) m.dispose();
  }
}
