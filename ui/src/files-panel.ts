// The Files tab: the files of the working tree as a tree of folders, as the Project view of IntelliJ.
// A file with a local change has the color of its status, and so has each folder above it. A search shows
// the matching files as a flat list. The folders are closed at first, so a large repository draws fast.
// The files that git ignores show in a gray color. An ignored folder loads its entries when it opens.

import { copySource, repoPath } from "./copy";
import { h, icon, twisty } from "./dom";
import { fileIcon } from "./file-icon";
import { reconcile, type KeyedItem } from "./keyed";
import { withClear } from "./search-clear";

interface Dir {
  dirs: Map<string, Dir>;
  files: string[];
  /** Git ignores the folder: its entries load when it opens. */
  ignored?: boolean;
}

/** Puts a path into a tree. A path that ends with "/" is a folder. */
function place(root: Dir, path: string, ignored: boolean) {
  const parts = path.split("/");
  const isDir = path.endsWith("/");
  if (isDir) parts.pop();
  let d = root;
  for (const part of parts.slice(0, isDir ? undefined : -1)) {
    let next = d.dirs.get(part);
    if (!next) d.dirs.set(part, (next = { dirs: new Map(), files: [] }));
    d = next;
  }
  if (isDir) d.ignored ||= ignored;
  else d.files.push(path);
}

/** The most important status of a folder: a conflict, then a change, an addition, an unversioned file. */
const RANK: Record<string, number> = { U: 5, D: 4, M: 3, R: 3, C: 3, A: 2, "?": 1 };

export class FilesPanel {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly copyNotes: HTMLButtonElement;
  private paths: string[] = [];
  /** The files and folders that git ignores, from the root of the tree. */
  private ignoredTop: string[] = [];
  /** The entries of each ignored folder that opened (key "a/b/"). */
  private readonly ignoredIn = new Map<string, string[]>();
  private readonly loading = new Set<string>();
  /** The ignored files that the tree has now. */
  private ignored = new Set<string>();
  private root: Dir = { dirs: new Map(), files: [] };
  /** The status of each changed file, and of each folder above a changed file (key "a/b/"). */
  private status = new Map<string, string>();
  /** The open notes of each file, and of each folder (key "a/b/"). */
  private notes = new Map<string, number>();
  /** The open folders, by path with a slash at the end. */
  private readonly open = new Set<string>();
  private selected = "";
  private loaded = false;
  /** A click on a file. */
  onOpen: (path: string) => void = () => {};
  /** A double click on a file, or Enter. */
  onActivate: (path: string) => void = () => {};
  onMenu: (path: string, e: MouseEvent) => void = () => {};
  /** Copy All Notes: the open notes of all files. */
  onCopyNotes: () => void = () => {};
  /** Gives the entries of an ignored folder. */
  onLoadDir: (dir: string) => Promise<string[]> = async () => [];

  constructor() {
    this.search = h("input", { class: "files-search", type: "search", placeholder: "Find a file", spellcheck: false });
    this.count = h("span", { class: "files-count muted-inline" });
    this.list = h("div", { class: "files-list", tabIndex: 0, role: "tree" });
    copySource(this.list, () => this.selected && repoPath(this.selected));
    this.copyNotes = h("button", { class: "icon-button files-copy-notes", title: "Copy All Notes", disabled: true }, icon("copy"));
    this.copyNotes.addEventListener("click", () => this.onCopyNotes());
    this.el = h("div", { class: "files-panel" }, h("div", { class: "files-head" }, withClear(this.search), this.count, this.copyNotes), this.list);
    this.search.addEventListener("input", () => this.render());
    this.list.addEventListener("keydown", (e) => this.onKey(e));
  }

  /** The selected file, or "". */
  get selectedPath(): string {
    return this.selected;
  }

  /** True after the first list of files. */
  get hasFiles(): boolean {
    return this.loaded;
  }

  /** True when git ignores the file. */
  isIgnored(path: string): boolean {
    return this.ignored.has(path);
  }

  /** The files of the working tree, and the files and folders that git ignores ("a/b/" for a folder). */
  setFiles(paths: string[], ignored: string[] = []) {
    this.loaded = true;
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((p, i) => p === b[i]);
    // The open ignored folders load again, and keep their old entries until then.
    for (const dir of this.ignoredIn.keys()) void this.loadDir(dir);
    if (same(paths, this.paths) && same(ignored, this.ignoredTop)) return;
    this.paths = paths;
    this.ignoredTop = ignored;
    this.build();
  }

  private build() {
    const root: Dir = { dirs: new Map(), files: [] };
    const ignored = new Set<string>();
    for (const p of this.paths) place(root, p, false);
    for (const list of [this.ignoredTop, ...this.ignoredIn.values()]) {
      for (const p of list) {
        place(root, p, true);
        if (!p.endsWith("/")) ignored.add(p);
      }
    }
    this.root = root;
    this.ignored = ignored;
    this.render();
  }

  /** Loads the entries of an ignored folder. */
  private async loadDir(dir: string) {
    if (this.loading.has(dir)) return;
    this.loading.add(dir);
    const entries = await this.onLoadDir(dir).catch(() => null);
    this.loading.delete(dir);
    if (!entries) return;
    const old = this.ignoredIn.get(dir);
    if (old && old.length === entries.length && old.every((p, i) => p === entries[i])) return;
    this.ignoredIn.set(dir, entries);
    this.build();
  }

  /** The local changes: the status letter of each changed path. */
  setStatus(changes: Map<string, string>) {
    const status = new Map<string, string>();
    for (const [path, s] of changes) {
      status.set(path, s);
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/") + "/";
        const old = status.get(dir);
        if (!old || (RANK[s] ?? 0) > (RANK[old] ?? 0)) status.set(dir, s);
      }
    }
    const same = status.size === this.status.size && [...status].every(([k, v]) => this.status.get(k) === v);
    if (same) return;
    this.status = status;
    this.render();
  }

  /** The open notes on local changes: the count of each file, and the sum of each folder (key "a/b/"). */
  setNoteCounts(counts: Map<string, number>) {
    const next = new Map<string, number>();
    for (const [path, n] of counts) {
      if (!n) continue;
      next.set(path, n);
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/") + "/";
        next.set(dir, (next.get(dir) ?? 0) + n);
      }
    }
    const same = next.size === this.notes.size && [...next].every(([k, v]) => this.notes.get(k) === v);
    if (same) return;
    this.notes = next;
    this.copyNotes.disabled = next.size === 0;
    this.render();
  }

  /** The count of notes at the end of a row, or nothing. */
  private noteBadge(key: string): HTMLElement | string {
    const n = this.notes.get(key);
    return n ? h("span", { class: "files-notes", title: `${n} note${n === 1 ? "" : "s"}` }, icon("note"), String(n)) : "";
  }

  /** Marks a file as selected, opens its folders, and scrolls to it. */
  select(path: string) {
    this.selected = path;
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) this.open.add(parts.slice(0, i).join("/") + "/");
    this.render();
    this.list.querySelector<HTMLElement>(`.files-row[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  focus() {
    this.list.focus();
  }

  private render() {
    const q = this.search.value.trim().toLowerCase();
    const items: KeyedItem<HTMLElement>[] = [];
    if (q) {
      // A search shows the matching files as a flat list, with their folders.
      const hits = [...this.paths, ...[...this.ignored].sort()].filter((p) => p.toLowerCase().includes(q));
      this.count.textContent = `${hits.length} of ${this.paths.length}`;
      for (const p of hits.slice(0, 2000)) items.push(this.fileItem(p, 0, true));
    } else {
      this.count.textContent = `${this.paths.length} files`;
      this.walk(this.root, "", 0, items);
    }
    reconcile(this.list, items);
    // The selection changes the class only. A new row under the mouse would lose a text selection.
    for (const r of this.list.querySelectorAll<HTMLElement>(".files-file")) r.classList.toggle("selected", r.dataset.path === this.selected);
  }

  private walk(d: Dir, prefix: string, depth: number, items: KeyedItem<HTMLElement>[], ignored = false) {
    for (const name of [...d.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      const full = `${prefix}${name}/`;
      const isOpen = this.open.has(full);
      const sub = d.dirs.get(name)!;
      const dirIgnored = ignored || !!sub.ignored;
      items.push(this.dirItem(name, full, depth, isOpen, dirIgnored));
      if (isOpen && sub.ignored && !this.ignoredIn.has(full)) void this.loadDir(full);
      if (isOpen) this.walk(sub, full, depth + 1, items, dirIgnored);
    }
    for (const p of [...d.files].sort((a, b) => a.localeCompare(b))) items.push(this.fileItem(p, depth, false));
  }

  private dirItem(name: string, full: string, depth: number, isOpen: boolean, ignored: boolean): KeyedItem<HTMLElement> {
    const s = this.status.get(full) ?? "";
    return {
      key: `d:${full}`,
      sig: `${name}|${depth}|${isOpen}|${s}|${isOpen ? 0 : (this.notes.get(full) ?? 0)}|${ignored}`,
      build: () => {
        const row = h(
          "div",
          { class: "files-row files-dir", "data-dir": full, role: "treeitem", "aria-expanded": String(isOpen), title: full.slice(0, -1), style: { paddingLeft: `${6 + depth * 14}px` } },
          twisty(isOpen),
          h("span", { class: "files-name" + (s ? ` status-text-${s} files-changed` : ignored ? " files-ignored" : "") }, name),
          // An open folder shows its files with their counts: only a closed folder counts its notes.
          isOpen ? "" : this.noteBadge(full),
        );
        row.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          this.toggle(full);
        });
        return row;
      },
    };
  }

  private fileItem(path: string, depth: number, withDir: boolean): KeyedItem<HTMLElement> {
    const s = this.status.get(path) ?? "";
    const slash = path.lastIndexOf("/");
    const ignored = this.ignored.has(path);
    return {
      key: `f:${path}`,
      sig: `${depth}|${withDir}|${s}|${this.notes.get(path) ?? 0}|${ignored}`,
      build: () => {
        const row = h(
          "div",
          { class: "files-row files-file", "data-path": path, role: "treeitem", title: path, style: { paddingLeft: `${6 + depth * 14 + 16}px` } },
          fileIcon(path),
          h("span", { class: "files-name" + (s ? ` status-text-${s} files-changed` : ignored ? " files-ignored" : "") }, path.slice(slash + 1)),
          withDir && slash > 0 ? h("span", { class: "files-dir-hint muted-inline" }, path.slice(0, slash)) : "",
          this.noteBadge(path),
        );
        row.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          this.pick(path);
        });
        row.addEventListener("dblclick", () => this.onActivate(path));
        row.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          this.pick(path);
          this.onMenu(path, e);
        });
        return row;
      },
    };
  }

  private toggle(full: string) {
    if (this.open.has(full)) this.open.delete(full);
    else this.open.add(full);
    this.render();
  }

  private pick(path: string) {
    if (this.selected !== path) {
      this.selected = path;
      this.render();
    }
    this.onOpen(path);
  }

  /** Up and Down move between the rows; Left and Right close and open a folder; Enter opens the file. */
  private onKey(e: KeyboardEvent) {
    const rows = [...this.list.querySelectorAll<HTMLElement>(".files-row")];
    const at = rows.findIndex((r) => r.classList.contains("selected") || r.classList.contains("cursor"));
    const cur = rows[at];
    const go = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!r) return;
      for (const x of rows) x.classList.remove("cursor");
      if (r.dataset.path) this.pick(r.dataset.path);
      else r.classList.add("cursor");
      r.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      go(at < 0 ? 0 : at + (e.key === "ArrowDown" ? 1 : -1));
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && cur?.dataset.dir) {
      e.preventDefault();
      const isOpen = this.open.has(cur.dataset.dir);
      if (isOpen !== (e.key === "ArrowRight")) this.toggle(cur.dataset.dir);
    } else if (e.key === "Enter" && cur?.dataset.path) {
      e.preventDefault();
      this.onActivate(cur.dataset.path);
    }
  }
}
