// Compare Branches, as IntelliJ's "Compare with Current": the commits that each side has and the other
// has not, the changed files, and the diff of the selected file.

import { copySource, repoPath } from "./copy";
import { visit } from "./nav";
import { onRepoChange, registerWindow } from "./windows";
import { type KeyedItem, reconcile } from "./keyed";
import type { Change, FileContent, OutgoingCommit, RevSpec } from "./api";
import { statusName } from "./changes-panel";
import { dragResize, formatDate, h, icon, infoTip, rowSplitter, twisty } from "./dom";
import { fileIcon } from "./file-icon";
import type { NoteHandlers, NoteItem } from "./note-layer";
import { NotesPanel } from "./notes-panel";
import { LOCAL_NOTES_CHANGED } from "./local-notes";
import { formatNotes } from "./note-format";
import { toast } from "./notify";
import { buildTree, treeOrder, walkTree } from "./file-tree";
import { showMenu } from "./context-menu";
import { save, settings } from "./settings";
import { sharedDiff } from "./history-view";
import { ThreeWayView } from "./three-way-view";

/** The working tree, as the right side. */
export const WORKTREE = "\u0000worktree";

/** The boxes that put the files of a changelist into the next commit. */
export interface CompareChecks {
  /** Why the boxes cannot change, or "". */
  disabled: string;
  /** Null when the changelist does not have the file now. */
  state: (path: string) => "on" | "part" | "off" | null;
  set: (paths: string[], on: boolean) => void;
  /** Calls `fn` when a box can be different. Returns a function that stops the calls. */
  watch: (fn: () => void) => () => void;
}

export interface CompareCallbacks {
  /** The names that the two sides can use: branches and tags. */
  refs: string[];
  compareRefs: (left: string, right: string) => Promise<{ left: string; right: string; base: string | null; onlyLeft: OutgoingCommit[]; onlyRight: OutgoingCommit[] }>;
  changes: (left: RevSpec, right: RevSpec) => Promise<Change[]>;
  /** The files that conflict when the right commit merges into the left commit. */
  conflicts?: (left: string, right: string) => Promise<string[]>;
  pair: (left: RevSpec, right: RevSpec, path: string, oldPath: string | null) => Promise<{ left: FileContent; right: FileContent }>;
  showInLog: (oid: string) => void;
  /** The ref of HEAD, for a comparison with the working tree. */
  head: string;
  /** Makes working-tree files the same as at `rev`, after a question. True when it did. */
  revertFiles: (rev: string, name: string, paths: string[]) => Promise<boolean>;
  /** Writes the text of a working-tree file when the text on disk is still `expected`. True when it did. */
  writeFile: (path: string, text: string, expected: string) => Promise<boolean>;
  openInEditor: (path: string) => void;
  copyText: (text: string) => void;
  /** One changelist of the local changes. With the working tree on the right, the window lists only the
   * files of this changelist. `paths` reads them again at each load. */
  scope?: { name: string; paths: () => Promise<Set<string>>; checks?: CompareChecks };
  /** The notes on the working tree. The window shows them, and the user can add notes, while the right
   * side is the working tree. */
  notes?: {
    list: (path: string) => Promise<NoteItem[]>;
    handlers: (path: string, reload: () => Promise<void>) => NoteHandlers;
    /** The count of open notes of each file. */
    counts: () => Promise<Map<string, number>>;
  };
}

/** Opens the window. `path` is the file to show first; without it, the first file. */
export async function openCompare(leftRef: string, rightRef: string, cb: CompareCallbacks, path?: string) {
  const d = sharedDiff();
  let left = leftRef;
  let right = rightRef;
  let fromBase = false;
  /** The view in three columns: left, the common ancestor, right. */
  let threeWay = false;
  /** The common ancestor of the two sides, for the view in three columns. */
  let baseOid: string | null = null;
  /** The files that conflict between the two sides, in the view in three columns. */
  let conflicts = new Set<string>();
  const three = new ThreeWayView();
  three.el.hidden = true;
  let files: Change[] = [];
  let revs: { l: RevSpec; r: RevSpec } | null = null;
  let selected = -1;
  let request = 0;
  /** The files of the comparison, without the files of other changelists. */
  const inScope = async (list: Change[]) => {
    if (!cb.scope || right !== WORKTREE) return list;
    const paths = await cb.scope.paths();
    return list.filter((c) => paths.has(c.path));
  };

  const option = (name: string, value = name) => h("option", { value }, name);
  const leftSel = h("select", { class: "dialog-input compare-select", title: "The left side" }, ...cb.refs.map((r) => option(r)));
  const rightSel = h("select", { class: "dialog-input compare-select", title: "The right side" }, ...cb.refs.map((r) => option(r)), option("Working tree", WORKTREE));
  const swap = h("button", { class: "tb-button", title: "Swap Sides" }, icon("swap"));
  const mode = h(
    "select",
    { class: "dialog-input compare-select", title: "Changes to Show" },
    h("option", { value: "tips" }, "Left → Right"),
    h("option", { value: "base" }, "Base → Right"),
    h("option", { value: "three" }, "3 Columns"),
  );
  const closeBtn = h("button", { class: "tb-button" }, "Close");
  const commitsEl = h("div", { class: "compare-commits" });
  const filesEl = h("div", { class: "history-list compare-files", tabIndex: 0 });
  copySource(filesEl, () => files[selected] && repoPath(files[selected].path));
  const summary = h("span", { class: "muted-inline" }, "");
  const treeBtn = h("button", { class: "icon-button compare-tree-toggle" });
  /** The boxes for the next commit, while the window shows the files of a changelist. */
  const checks = () => (right === WORKTREE ? cb.scope?.checks : undefined);
  /** The files that each box stands for. */
  const boxPaths = new WeakMap<HTMLInputElement, () => string[]>();
  const checkBox = (paths: () => string[]) => {
    const box = h("input", { type: "checkbox", class: "cl-check compare-check" });
    boxPaths.set(box, paths);
    // A press on the box does not select the row and does not close the folder.
    box.addEventListener("mousedown", (e) => e.stopPropagation());
    box.addEventListener("change", () => checks()?.set(paths(), box.checked));
    return box;
  };
  const allBox = checkBox(() => files.map((f) => f.path));
  // Copy All Notes: the open notes on the files of the window, while the right side is the working tree.
  const copyNotesBtn = h("button", { class: "icon-button compare-copy-notes", title: "Copy All Notes", hidden: true }, icon("copy"));
  copyNotesBtn.addEventListener("click", async () => {
    if (!cb.notes) return;
    const lists = await Promise.all(files.map(async (f) => ({ path: f.path, notes: (await cb.notes!.list(f.path).catch(() => [])).filter((n) => !n.resolved) })));
    const open = lists.filter((l) => l.notes.length).sort((a, b) => a.path.localeCompare(b.path));
    if (!open.length) return void toast("These files have no open notes.", "info");
    cb.copyText(open.map((l) => formatNotes(l.path, l.notes)).join("\n\n"));
  });
  const grip = h("div", { class: "vgrip" });
  const side = h("div", { class: "compare-side" });
  const sideGrip = rowSplitter(side, commitsEl, () => settings.compareCommitsHeight, (px) => (settings.compareCommitsHeight = px), save);
  side.append(commitsEl, sideGrip, h("div", { class: "compare-files-title" }, allBox, "Changed files ", summary, h("span", { class: "spacer" }), copyNotesBtn, treeBtn), filesEl);
  // The notes of a local change: the list, Copy All and a note on the whole file, under the diff.
  const notesPanel = new NotesPanel((t) => cb.copyText(t));
  notesPanel.el.hidden = true;
  const rightPane = h("div", { class: "review-right" }, d.el, three.el, notesPanel.el);
  const body = h("div", { class: "history-body" }, side, grip, rightPane);
  const win = h(
    "div",
    { class: "history-window", role: "dialog", "aria-label": "Compare Branches" },
    h("div", { class: "merge-header compare-header" }, h("b", {}, "Compare"), leftSel, swap, rightSel, mode, h("span", { class: "spacer" }), closeBtn),
    body,
  );
  const overlay = h("div", { class: "merge-overlay" }, win);
  document.body.append(overlay);
  // Back and Forward close the window before they open another place.
  // Back and Forward: a place of the same two sides shows here, without a new window.
  const unregister = registerWindow(() => close(), "compare", (key) => {
    const [, l, r, p] = key.split("\0");
    const at = files.findIndex((f) => f.path === p);
    if (l !== left || r !== right || at < 0) return false;
    void select(at);
    return true;
  });
  const setWidth = (px: number) => {
    settings.compareSideWidth = Math.max(260, Math.min(Math.max(260, window.innerWidth - 320), px));
    body.style.gridTemplateColumns = `${settings.compareSideWidth}px 4px minmax(0, 1fr)`;
  };
  setWidth(settings.compareSideWidth);
  let start = 0;
  dragResize(grip, "x", () => (start = settings.compareSideWidth), (dx) => setWidth(start + dx), save);

  const close = () => {
    unregister();
    stopWatching();
    stopChecks?.();
    d.setRevert(null);
    d.el.hidden = false;
    three.dispose();
    overlay.remove();
    window.removeEventListener(LOCAL_NOTES_CHANGED, onNotesChanged);
    document.removeEventListener("keydown", onKey, true);
  };
  closeBtn.addEventListener("click", close);
  const onKey = (e: KeyboardEvent) => {
    // A field of a note handles its keys: Escape cancels the note, and does not close the window.
    if ((e.target as HTMLElement | null)?.closest?.(".note-card, .note-edit, .review-file-note-input")) return;
    if (e.key === "Escape" && !document.querySelector(".overlay")) {
      e.preventDefault();
      close();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && filesEl.contains(document.activeElement)) {
      e.preventDefault();
      void select(Math.max(0, Math.min(files.length - 1, selected + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === " " && document.activeElement === filesEl && files[selected] && checks()) {
      e.preventDefault();
      const c = checks()!;
      if (!c.disabled) c.set([files[selected].path], c.state(files[selected].path) !== "on");
    }
  };
  document.addEventListener("keydown", onKey, true);
  d.onHistory = () => {};
  d.onNextFile = () => void select(Math.min(files.length - 1, selected + 1));
  d.onPrevFile = () => void select(Math.max(0, selected - 1));

  const commitList = (title: string, list: OutgoingCommit[]) => {
    const rows = list.map((c) => {
      const row = h(
        "div",
        { class: "history-row compare-commit", title: `${c.oid}\n${c.subject}\nDouble-click: show in the log` },
        h("code", { class: "rebase-hash" }, c.oid.slice(0, 8)),
        h("span", { class: "rebase-subject" }, c.subject),
        h("span", { class: "rebase-author" }, c.author),
        h("span", { class: "rebase-author" }, formatDate(c.time)),
      );
      row.addEventListener("dblclick", () => {
        close();
        cb.showInLog(c.oid);
      });
      return row;
    });
    return h(
      "section",
      { class: "compare-group" },
      h("div", { class: "compare-group-title" }, title, h("span", { class: "group-count" }, String(list.length) + (list.length >= 1000 ? "+" : ""))),
      ...(rows.length ? rows : [h("div", { class: "muted-inline compare-none" }, "None")]),
    );
  };

  /** Shows a file. `quiet` is a reload after a change outside the app: the list does not scroll, and a
   * diff that is the same stays as it is. */
  const select = async (i: number, quiet = false) => {
    if (i < 0 || i >= files.length || !revs) return;
    selected = i;
    const c = files[i];
    const [l, r, p] = [left, right, c.path];
    if (!quiet) {
      visit({
        key: `compare\0${l}\0${r}\0${p}`,
        label: `Compare ${l} and ${r === WORKTREE ? "the working tree" : r}: ${p}`,
        open: () => openCompare(l, r, cb, p),
        window: "compare",
      });
    }
    // A file in a closed folder opens its folders.
    if (settings.compareAsTree && [...collapsed].some((dir) => c.path.startsWith(dir))) {
      for (const dir of [...collapsed]) if (c.path.startsWith(dir)) collapsed.delete(dir);
      renderFiles();
    }
    for (const el of filesEl.querySelectorAll<HTMLElement>(".compare-file")) el.classList.toggle("selected", Number(el.dataset.index) === i);
    if (!quiet) filesEl.querySelector(`.compare-file[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
    const req = ++request;
    if (threeWay) return showThree(c, req, revs);
    try {
      const pair = await cb.pair(revs.l, revs.r, c.path, c.old_path);
      if (req !== request) return;
      if (quiet && d.currentPath === c.path && d.shows(c, pair.left, pair.right)) return;
      d.setSource(c.status === "D" ? { path: c.old_path ?? c.path, rev: revs.l } : { path: c.path, rev: revs.r });
      d.show(c, pair.left, pair.right);
      const notes = cb.notes;
      const withNotes = !!notes && r === WORKTREE && c.status !== "D" && !pair.right.missing && !pair.right.binary;
      notesPanel.el.hidden = !withNotes;
      if (notes && withNotes) {
        // A reload after an edit shows the notes only while the same file shows.
        const reload = async () => {
          const list = await notes.list(p);
          if (right !== WORKTREE || files[selected]?.path !== p || d.currentPath !== p) return;
          const handlers = notes.handlers(p, reload);
          d.setNotes(list, handlers);
          notesPanel.set(p, list, { ...handlers, reveal: (line) => d.revealLine(line) });
        };
        await reload();
      }
    } catch (err) {
      if (req === request) d.message(String(err));
    }
  };

  /** A message in place of the diff, in both views. */
  const message = (text: string) => {
    d.message(text);
    three.message(text);
  };

  /** Shows a file in three columns. Without a common ancestor, the middle column is empty. */
  const showThree = async (c: Change, req: number, at: { l: RevSpec; r: RevSpec }) => {
    notesPanel.el.hidden = true;
    const none: FileContent = { text: null, binary: false, size: 0, missing: true };
    try {
      const base: RevSpec | null = baseOid ? { commit: baseOid } : null;
      const [a, b] = await Promise.all([
        base ? cb.pair(base, at.l, c.old_path ?? c.path, null) : cb.pair(at.l, at.l, c.old_path ?? c.path, null),
        base ? cb.pair(base, at.r, c.path, c.old_path) : null,
      ]);
      if (req !== request) return;
      const rightContent = b ? b.right : (await cb.pair(at.l, at.r, c.path, c.old_path)).right;
      if (req !== request) return;
      three.show(c.path, [
        { label: left, content: a.right },
        { label: baseOid ? `Common ancestor ${baseOid.slice(0, 8)}` : "No common ancestor", content: base ? a.left : none },
        { label: right === WORKTREE ? "Working tree" : right, content: rightContent },
      ]);
    } catch (err) {
      if (req === request) three.message(String(err));
    }
  };

  /** The open notes of each file, while the right side is the working tree. */
  let noteCounts = new Map<string, number>();
  const loadNoteCounts = async () => {
    const next = cb.notes && right === WORKTREE ? await cb.notes.counts().catch(() => new Map<string, number>()) : new Map<string, number>();
    const same = next.size === noteCounts.size && [...next].every(([k, v]) => noteCounts.get(k) === v);
    noteCounts = next;
    if (!same) renderFiles();
  };
  const noteBadge = (n: number | undefined) => (n ? h("span", { class: "files-notes", title: `${n} note${n === 1 ? "" : "s"}` }, icon("note"), String(n)) : "");
  const onNotesChanged = () => void loadNoteCounts();
  window.addEventListener(LOCAL_NOTES_CHANGED, onNotesChanged);

  /** The menu of a file row; load() sets it for the two sides. */
  let fileMenu: (c: Change, e: MouseEvent) => void = () => {};
  /** The text of the diff when the sides have the same files. */
  let sameText = "";

  /** The folders that the user closed in the tree, by path. */
  const collapsed = new Set<string>();
  /** Puts the files in the order of the list or the tree. The selected file stays selected. */
  const order = (a: Change, b: Change) => (settings.compareAsTree ? treeOrder(a.path, b.path) : a.path.localeCompare(b.path));
  treeBtn.addEventListener("click", () => {
    settings.compareAsTree = !settings.compareAsTree;
    save();
    const keep = files[selected];
    files.sort(order);
    if (keep) selected = files.indexOf(keep);
    renderFiles();
    filesEl.querySelector(".compare-file.selected")?.scrollIntoView({ block: "nearest" });
  });

  const fileRow = (c: Change, i: number, depth: number, withDir: boolean) => {
    const slash = c.path.lastIndexOf("/");
    const conflict = conflicts.has(c.path);
    const row = h(
      "div",
      {
        class: "history-row compare-file" + (i === selected ? " selected" : "") + (checks() ? " checkable" : ""),
        "data-index": i,
        title: c.old_path ? `${c.old_path} → ${c.path}` : c.path,
        // A file has no twisty. In the tree, its box is under the boxes of the folders at its level.
        style: { paddingLeft: `${8 + depth * 14 + (checks() && !withDir ? 18 : 0)}px` },
      },
      checks() ? checkBox(() => [c.path]) : "",
      fileIcon(c.path),
      h("span", { class: `rebase-subject ${conflict ? "status-text-conflict" : `status-text-${c.status}`}` }, c.path.slice(slash + 1)),
      h("span", { class: "rebase-author" }, withDir && slash > 0 ? c.path.slice(0, slash) : ""),
      noteBadge(noteCounts.get(c.path)) || h("span", { class: "files-notes-none" }),
      conflict
        ? h("span", { class: "status status-end status-conflict", title: `Conflicts when ${right} merges into ${left}` }, "C")
        : h("span", { class: `status status-end status-${c.status}`, title: statusName(c.status) }, c.status),
    );
    row.addEventListener("mousedown", (e) => e.button === 0 && void select(i));
    row.addEventListener("contextmenu", (e) => {
      void select(i);
      fileMenu(c, e);
    });
    return row;
  };

  /** Sets the boxes and the count of the checked files. The rows keep their elements and the focus. */
  const paintChecks = () => {
    const c = checks();
    allBox.hidden = !c || !files.length;
    for (const box of c ? side.querySelectorAll<HTMLInputElement>(".compare-check") : []) {
      const states = (boxPaths.get(box)?.() ?? []).map(c!.state).filter((s) => s !== null);
      box.checked = states.length > 0 && states.every((s) => s !== "off");
      box.indeterminate = states.some((s) => s === "part") || (!box.checked && states.some((s) => s === "on"));
      box.disabled = !!c!.disabled || !states.length;
      box.title = c!.disabled || (box === allBox ? "Put all files into the commit" : box.indeterminate ? "Some changes stay out of the commit" : "Put into the commit");
    }
    const on = c && !c.disabled ? files.filter((f) => ["on", "part"].includes(c.state(f.path) ?? "")).length : files.length;
    const text = `${on < files.length ? `${on} of ` : ""}${files.length} file${files.length === 1 ? "" : "s"}${cb.scope && right === WORKTREE ? ` in ${cb.scope.name}` : ""}`;
    if (summary.textContent !== text) summary.textContent = text;
  };
  const stopChecks = cb.scope?.checks?.watch(paintChecks);

  // The list draws in place: a row that did not change keeps its element.
  const renderFiles = () => {
    copyNotesBtn.hidden = !cb.notes || right !== WORKTREE;
    if (treeBtn.dataset.tree !== String(settings.compareAsTree)) {
      treeBtn.dataset.tree = String(settings.compareAsTree);
      treeBtn.replaceChildren(icon(settings.compareAsTree ? "list" : "tree"));
      treeBtn.title = settings.compareAsTree ? "Show as a flat list" : "Group by folder";
    }
    const out: KeyedItem<HTMLElement>[] = [];
    const file = (c: Change, i: number, depth: number, withDir: boolean) => out.push({ key: `f:${c.path}`, sig: JSON.stringify([c, i, depth, withDir, noteCounts.get(c.path) ?? 0, conflicts.has(c.path), !!checks()]), build: () => fileRow(c, i, depth, withDir) });
    const paint = () => {
      reconcile(filesEl, out);
      for (const el of filesEl.querySelectorAll<HTMLElement>(".compare-file")) el.classList.toggle("selected", Number(el.dataset.index) === selected);
      paintChecks();
    };
    if (!settings.compareAsTree) {
      files.forEach((c, i) => file(c, i, 0, true));
      return paint();
    }
    walkTree(buildTree(files.map((c, index) => ({ path: c.path, index }))), collapsed, {
      dir: (label, full, depth, open, count, _viewed, indexes) => {
        // The notes of a closed folder: the sum of its files. An open folder shows its files with their counts.
        let notes = 0;
        if (!open) for (const [p, n] of noteCounts) if (p.startsWith(full.endsWith("/") ? full : `${full}/`)) notes += n;
        const inDir = checks() ? indexes.map((i) => files[i].path) : null;
        out.push({ key: `d:${full}`, sig: JSON.stringify([label, depth, open, count, notes, inDir]), build: () => {
        const row = h(
          "div",
          { class: "history-row compare-dir", style: { paddingLeft: `${8 + depth * 14}px` }, title: full },
          twisty(open),
          inDir ? checkBox(() => inDir) : "",
          h("span", { class: "dir-name" }, label),
          h("span", { class: "dir-count" }, String(count)),
          noteBadge(notes),
        );
        row.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          if (open) collapsed.add(full);
          else collapsed.delete(full);
          renderFiles();
        });
        return row;
      } });
      },
      file: (index, depth) => file(files[index], index, depth, false),
    });
    paint();
  };

  /**
   * After a revert only the files load again, not the commits. The diff stays on the same file, with its
   * scroll position, while the file still differs; else the next file at that place shows.
   */
  const refreshFiles = async (p: string, quiet = false) => {
    if (!revs) return;
    const at = selected;
    try {
      files = await inScope(await cb.changes(revs.l, revs.r));
      files.sort(order);
    } catch (e) {
      return message(String(e));
    }
    const same = files.findIndex((f) => f.path === p);
    selected = same >= 0 ? same : Math.min(at, files.length - 1);
    renderFiles();
    if (selected >= 0) await select(selected, quiet);
    else message(sameText);
  };

  /** The commits that the window shows, to skip a draw of the same commits. */
  let commitsKey = "";
  /** Loads the commits and the files. `quiet` is a reload after a change outside the app: what shows
   * stays until the new data is there, and only what changed draws again. */
  const load = async (quiet = false) => {
    leftSel.value = left;
    rightSel.value = right;
    const req = ++request;
    if (!quiet) {
      commitsKey = "";
      commitsEl.replaceChildren(h("div", { class: "muted-inline" }, "Loading…"));
      filesEl.replaceChildren();
      message("Loading…");
    }
    const worktree = right === WORKTREE;
    const rightName = worktree ? "the working tree" : right;
    try {
      const cmp = await cb.compareRefs(left, worktree ? cb.head : right);
      if (req !== request) return;
      // The commits of the working tree are the commits of HEAD.
      const rightCommits = worktree ? `${cb.head} (worktree)` : right;
      const key = JSON.stringify([cmp, left, rightCommits]);
      if (key !== commitsKey) commitsEl.replaceChildren(
        ...(worktree && cmp.left === cmp.right
          ? [h("div", { class: "muted-inline compare-none" }, "Same commit", infoTip(`The working tree is on ${cb.head}, at the same commit as ${left}. The files below are its local changes.`))]
          : [commitList(`Only in ${left}`, cmp.onlyLeft), commitList(`Only in ${rightCommits}`, cmp.onlyRight)]),
      );
      baseOid = cmp.base;
      conflicts = new Set(threeWay && !worktree && cb.conflicts ? await cb.conflicts(cmp.left, cmp.right).catch(() => []) : []);
      if (req !== request) return;
      d.el.hidden = threeWay;
      three.el.hidden = !threeWay;
      const l: RevSpec = { commit: fromBase && cmp.base ? cmp.base : cmp.left };
      const r: RevSpec = worktree ? "worktree" : { commit: cmp.right };
      commitsKey = key;
      revs = { l, r };
      const leftName = fromBase ? `the common ancestor ${cmp.base?.slice(0, 8) ?? ""}` : left;
      const leftRev = fromBase && cmp.base ? cmp.base : cmp.left;
      // A change of the working tree can go back to the left side.
      // The diff shows a revert at once. A write that fails loads the file again from the disk.
      d.setRevert(
        worktree
          ? async (p, text, expected) => {
              await cb.writeFile(p, text, expected);
              await refreshFiles(p);
            }
          : null,
      );
      fileMenu = (c: Change, e: MouseEvent) => {
        e.preventDefault();
        const paths = c.old_path && c.old_path !== c.path ? [c.path, c.old_path] : [c.path];
        showMenu(e.clientX, e.clientY, [
          {
            label: `Revert to ${leftName}…`,
            disabled: !worktree,
            action: async () => {
              if (await cb.revertFiles(leftRev, leftName, paths)) await refreshFiles(c.path);
            },
          },
          { label: "Open in Editor", disabled: !worktree || c.status === "D", action: () => cb.openInEditor(c.path) },
          { separator: true },
          { label: "Copy Path", action: () => cb.copyText(repoPath(c.path)) },
          { label: "Copy Relative Path", action: () => cb.copyText(c.path) },
        ]);
      };
      files = await inScope(await cb.changes(l, r));
      files.sort(order);
      if (req !== request) return;
      d.setSides(fromBase ? `common ancestor ${cmp.base?.slice(0, 8) ?? "(none)"}` : left, rightName);
      sameText = fromBase ? "No changes" : "No differences";
      const first = path ? files.findIndex((f) => f.path === path) : -1;
      selected = quiet ? Math.max(0, first) : -1;
      renderFiles();
      void loadNoteCounts();
      path = undefined;
      if (files.length) void select(Math.max(0, first), quiet);
      else message(sameText);
    } catch (e) {
      if (req === request) {
        commitsEl.replaceChildren(h("div", { class: "settings-hint error" }, String(e).replace(/^Error: /, "")));
        message("");
      }
    }
  };

  // A change outside the app: a working-tree side loads its files again; a change of refs or commits
  // loads all again. The diff keeps its file and its scroll position.
  const stopWatching = onRepoChange((change) => {
    if (change === "reviews") return;
    const keep = files[selected]?.path;
    if (change === "files" && right !== WORKTREE && left !== WORKTREE) return;
    if (change === "files" && keep) return void refreshFiles(keep, true);
    path = keep;
    void load(true);
  });

  leftSel.addEventListener("change", () => {
    left = leftSel.value;
    void load();
  });
  rightSel.addEventListener("change", () => {
    right = rightSel.value;
    void load();
  });
  mode.addEventListener("change", () => {
    fromBase = mode.value === "base";
    threeWay = mode.value === "three";
    void load();
  });
  swap.addEventListener("click", () => {
    if (right === WORKTREE) return;
    [left, right] = [right, left];
    void load();
  });
  await load();
}
