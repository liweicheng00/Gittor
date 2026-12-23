// The Worktrees tab: the worktrees of the repository, with a search and favorites. Favorite worktrees come
// first. The star filter shows only the favorites and the current worktree. Each worktree is a card: its
// name and the age of its last commit, the subject of its newest commit, and its branch with the counts.
// The cards are in groups by the folder that holds them. One folder alone shows no group.

import { copySource } from "./copy";
import type { Worktree, WorktreeDetails } from "./api";
import { h, icon } from "./dom";
import type { IconName } from "./icons";
import { type KeyedItem, reconcile } from "./keyed";
import { withClear } from "./search-clear";
import { folderTitle, shortAge, worktreeMatches, worktreeOrder, worktreePlaces, worktreePurpose } from "./worktree-filter";

interface Row {
  w: Worktree;
  label: string;
}

export class WorktreePanel {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly favBtn: HTMLButtonElement;
  private readonly count: HTMLElement;
  private worktrees: Worktree[] = [];
  /** The details by path. They load after the list, and the old ones stay until the new ones are there. */
  private details = new Map<string, WorktreeDetails>();
  private favorites = new Set<string>();
  private onlyFavorites = false;
  /** The folders of the closed groups. A search opens them all. */
  private closed = new Set<string>();
  private selected = "";
  onOpen: (w: Worktree) => void = () => {};
  onMenu: (w: Worktree, e: MouseEvent) => void = () => {};
  onAdd: () => void = () => {};
  onToggleFavorite: (w: Worktree) => void = () => {};
  /** The worktrees or the local changes loaded again, so the details can be old. */
  onStale: () => void = () => {};

  constructor() {
    this.search = h("input", { class: "worktree-search", type: "search", placeholder: "Search worktrees", spellcheck: false });
    this.search.addEventListener("input", () => this.render());
    this.search.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.list.focus();
        this.move(1);
      } else if (e.key === "Enter") {
        const first = this.visible()[0];
        if (first && !first.current) this.onOpen(first);
      }
    });
    this.favBtn = h("button", { class: "icon-button fav-filter", title: "Favorites Only" }, icon("star"));
    this.favBtn.addEventListener("click", () => {
      this.onlyFavorites = !this.onlyFavorites;
      this.favBtn.classList.toggle("on", this.onlyFavorites);
      this.render();
    });
    const add = h("button", { class: "icon-button worktree-add", title: "Add a worktree" }, "+");
    add.addEventListener("click", () => this.onAdd());
    this.count = h("span", { class: "group-count" });
    this.list = h("div", { class: "worktree-list", tabIndex: 0 });
    copySource(this.list, () => this.selected);
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    this.el = h(
      "div",
      { class: "worktree-panel" },
      h("div", { class: "pane-title" }, "Worktrees", this.count, h("span", { class: "spacer" }), add),
      h("div", { class: "sidebar-search-row" }, withClear(this.search), this.favBtn),
      this.list,
    );
  }

  /** The number of worktrees. */
  get size(): number {
    return this.worktrees.length;
  }

  setWorktrees(w: Worktree[], favorites: string[]) {
    const fav = new Set(favorites);
    if (JSON.stringify(w) === JSON.stringify(this.worktrees) && [...fav].sort().join("\n") === [...this.favorites].sort().join("\n")) return;
    this.worktrees = w;
    this.favorites = fav;
    this.render();
  }

  setDetails(details: WorktreeDetails[]) {
    this.details = new Map(details.map((d) => [d.path, d]));
    this.render();
  }

  focus() {
    this.search.focus();
    this.search.select();
  }

  /** The groups that show now, the folder of the main worktree first. Each has its favorites first. */
  private groups(): { dir: string; open: boolean; rows: Row[] }[] {
    const places = worktreePlaces(this.worktrees);
    const q = this.search.value;
    const byDir = new Map<string, (Row & { path: string })[]>();
    this.worktrees.forEach((w, i) => {
      const { dir, label } = places[i];
      if (!worktreeMatches(w, label, q, this.details.get(w.path)?.subjects)) return;
      if (this.onlyFavorites && !w.current && !this.favorites.has(w.path)) return;
      byDir.set(dir, [...(byDir.get(dir) ?? []), { w, label, path: w.path }]);
    });
    return [...byDir].map(([dir, rows]) => ({ dir, open: !!q.trim() || !this.grouped() || !this.closed.has(dir), rows: worktreeOrder(rows, this.favorites) }));
  }

  /** The worktrees are in more than one folder. */
  private grouped(): boolean {
    return new Set(worktreePlaces(this.worktrees).map((p) => p.dir)).size > 1;
  }

  private visible(): Worktree[] {
    return this.groups().flatMap((g) => (g.open ? g.rows.map((r) => r.w) : []));
  }

  private render() {
    this.count.textContent = String(this.worktrees.length);
    const groups = this.groups();
    const grouped = this.grouped();
    const main = this.worktrees.find((w) => w.main)?.path ?? "";
    const rows = groups.flatMap((g) => (g.open ? g.rows : []));
    if (!rows.some((r) => r.w.path === this.selected)) this.selected = "";
    const items: KeyedItem<HTMLElement>[] = [];
    for (const g of groups) {
      if (grouped) {
        const title = folderTitle(g.dir, main);
        items.push({ key: `\0group:${g.dir}`, sig: JSON.stringify([title, g.open, g.rows.length]), build: () => this.header(g.dir, title, g.open, g.rows.length) });
      }
      if (!g.open) continue;
      for (const { w, label } of g.rows) {
        const fav = this.favorites.has(w.path);
        const d = this.details.get(w.path);
        const age = d?.time ? shortAge(d.time, Date.now() / 1000) : "";
        items.push({ key: w.path, sig: JSON.stringify([w, label, fav, d, age]), build: () => this.row(w, label, fav, d, age) });
      }
    }
    if (!groups.length) {
      const text = this.worktrees.length ? "No worktree matches" : "No worktrees";
      items.push({ key: "\0empty", sig: text, build: () => h("div", { class: "worktree-empty muted-inline" }, text) });
    }
    reconcile(this.list, items);
    // The selection changes the class only. A new row under the mouse would lose a text selection.
    for (const r of this.list.querySelectorAll<HTMLElement>(".worktree")) r.classList.toggle("selected", r.dataset.path === this.selected);
  }

  private header(dir: string, title: string, open: boolean, n: number): HTMLElement {
    const start = title.match(/^.*\/(?=[^/]+\/[^/]+$)/)?.[0] ?? "";
    const el = h(
      "div",
      { class: "group-header worktree-group", "data-dir": dir, title: dir },
      icon(open ? "chevron-down" : "chevron-right"),
      // A long path loses its start: the last two folders tell the groups apart.
      h("span", { class: "worktree-folder" }, h("span", { class: "worktree-folder-start" }, start), h("span", { class: "worktree-folder-end" }, title.slice(start.length))),
      h("span", { class: "group-count" }, String(n)),
    );
    el.addEventListener("click", () => {
      if (this.closed.has(dir)) this.closed.delete(dir);
      else this.closed.add(dir);
      this.render();
    });
    return el;
  }

  private row(w: Worktree, label: string, fav: boolean, d: WorktreeDetails | undefined, age: string): HTMLElement {
    const branch = w.branch ?? (w.detached ? `detached ${w.head?.slice(0, 8) ?? ""}` : w.bare ? "bare" : "");
    const purpose = w.prunable ? { text: "The folder is missing", none: true } : worktreePurpose(d);
    const count = (cls: string, name: IconName, n: number, title: string) => h("span", { class: `worktree-count ${cls}`, title }, icon(name), String(n));
    const tooltip = [w.path];
    if (w.locked) tooltip.push("locked");
    if (w.prunable) tooltip.push("prunable: the folder is missing");
    if (d?.subjects.length) tooltip.push("", w.main ? "Last commit:" : "Newest commits:", ...d.subjects.map((t) => `• ${t}`));
    const favBtn = h("button", { class: "fav-toggle" + (fav ? " on" : ""), title: fav ? "Remove from favorites" : "Add to favorites" }, icon(fav ? "star-filled" : "star"));
    favBtn.addEventListener("dblclick", (e) => e.stopPropagation());
    favBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onToggleFavorite(w);
    });
    const el = h(
      "div",
      {
        class: "branch worktree" + (w.current ? " current" : "") + (fav ? " favorite" : ""),
        "data-path": w.path,
        title: tooltip.join("\n"),
      },
      h(
        "div",
        { class: "worktree-line" },
        h("span", { class: "branch-icon" + (w.current ? " current" : "") }, icon("worktree")),
        h("span", { class: "branch-name" }, label),
        w.locked ? h("span", { class: "muted-inline", title: "Locked" }, icon("lock")) : "",
        favBtn,
        age ? h("span", { class: "worktree-age", title: `Last commit: ${new Date(d!.time * 1000).toLocaleString()}` }, age) : "",
      ),
      h("div", { class: "worktree-purpose" + (purpose.none ? " none" : "") }, purpose.text),
      h(
        "div",
        { class: "worktree-line worktree-facts" },
        h("span", { class: "worktree-branch" }, branch),
        w.prunable ? h("span", { class: "behind" }, "missing") : "",
        d?.gone ? h("span", { class: "worktree-gone", title: "The tracked branch is gone from the remote" }, "gone") : "",
        d?.own ? count("own", "log", d.own, `${d.own} commit${d.own === 1 ? "" : "s"} that the main branch does not have`) : "",
        d?.changed ? count("changed", "edit", d.changed, `${d.changed} file${d.changed === 1 ? "" : "s"} with changes that are not committed`) : "",
      ),
    );
    el.addEventListener("click", () => this.select(w.path));
    el.addEventListener("dblclick", () => !w.current && this.onOpen(w));
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.select(w.path);
      this.onMenu(w, e);
    });
    return el;
  }

  private select(path: string) {
    if (this.selected === path) return;
    this.selected = path;
    this.render();
  }

  private move(step: number) {
    const rows = this.visible();
    if (!rows.length) return;
    const at = rows.findIndex((w) => w.path === this.selected);
    const next = at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step));
    this.select(rows[next].path);
    this.list.querySelector(".worktree.selected")?.scrollIntoView({ block: "nearest" });
  }

  private onKey(e: KeyboardEvent) {
    const w = this.worktrees.find((x) => x.path === this.selected);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter" && w && !w.current) {
      e.preventDefault();
      this.onOpen(w);
    }
  }
}
