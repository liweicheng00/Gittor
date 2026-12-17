// The review window: the changes of a branch from the commit where it started, as in a pull request. The
// user marks files as viewed, adds notes to lines, and merges the branch from here.

import { copySource, repoPath } from "./copy";
import { visit } from "./nav";
import { branchButton, type PickerSection } from "./branch-picker";
import { onRepoChange, registerWindow } from "./windows";
import type { Change, FileContent, ReviewComment, ReviewDetail, ReviewEdit, ReviewSummary, RevSpec } from "./api";
import { statusName } from "./changes-panel";
import { copyText, dragResize, formatDate, h, icon, infoTip, rowSplitter, twisty } from "./dom";
import { fileIcon } from "./file-icon";
import { buildTree, treeOrder, walkTree } from "./file-tree";
import { sharedDiff } from "./history-view";
import { formatNote, formatNotes } from "./note-format";
import { toast } from "./notify";
import { NotesPanel } from "./notes-panel";
import { showMenu } from "./context-menu";
import { save, settings } from "./settings";

export interface ReviewCallbacks {
  /** All reviews, for the switcher in the header. */
  list: () => ReviewSummary[];
  load: (branch: string) => Promise<ReviewDetail>;
  edit: (e: ReviewEdit) => Promise<void>;
  changes: (left: RevSpec, right: RevSpec) => Promise<Change[]>;
  pair: (left: RevSpec, right: RevSpec, path: string, oldPath: string | null) => Promise<{ left: FileContent; right: FileContent }>;
  /** Opens the Merge dialog. True when the branch was merged. */
  finish: (d: ReviewDetail) => Promise<boolean>;
  showInLog: (oid: string) => void;
  /** Opens the repository in the editor of the settings (the IDE button of the toolbar). */
  openInIde: () => void;
  /** The branches without a review, in groups, for the switcher. */
  branches: () => PickerSection[];
  /** The author of the last commit of a branch. */
  authorOf: (branch: string) => string | undefined;
  /** Fetches a remote branch of a review, and its base when that is a remote branch too. */
  fetch: (branch: string) => Promise<void>;
  /** Starts a review of a branch: the dialog asks for its base. */
  start: (branch: string) => void;
  /** The branches that can be the base of a review of `branch`, in groups. */
  bases: (branch: string) => PickerSection[];
  /** Changes the base (the target branch) of a review. */
  setBase: (branch: string, base: string) => Promise<void>;
  /** Opens the Interactive Rebase editor for the commits of the branch from `oldest` to its tip. */
  rebase: (branch: string, oldest: string) => void;
}

interface Row {
  status: string;
  path: string;
  oldPath: string | null;
  viewed?: boolean;
  comments?: number;
}

let closeOpen: (() => void) | null = null;

/** Opens the review of a branch. `path` chooses the file to show first. */
export async function openReview(branch: string, cb: ReviewCallbacks, path?: string) {
  let firstPath = path;
  closeOpen?.();
  const d = sharedDiff();
  let current = branch;
  let detail: ReviewDetail | null = null;
  /** "all" for the changes of the branch, or the oid of one commit. */
  let scope = "all";
  let rows: Row[] = [];
  let selected = -1;
  let request = 0;

  // The switcher: the reviews first, then the branches without a review, which start a new one.
  const switcherBtn = branchButton(
    "review-switcher",
    () => [
      ["Reviews", cb.list().map((r) => ({ value: r.branch, label: `${r.branch} → ${r.base}`, current: r.branch === current, detail: cb.authorOf(r.branch) }))],
      ...cb.branches().map(([title, items]): PickerSection => [`New Review: ${title}`, items]),
    ],
    (b) => {
      if (b === current) return;
      if (!cb.list().some((r) => r.branch === b)) return cb.start(b);
      current = b;
      scope = "all";
      void cb.fetch(b).then(load);
    },
  );
  const switcher = switcherBtn.el;
  switcher.title = "Switch to another review, or start one";
  // The base (the target branch) of the review. A pick changes it, and the review loads again.
  const baseBtn = branchButton(
    "review-base",
    () => cb.bases(current).map(([title, items]): PickerSection => [title, items.map((i) => ({ ...i, current: i.value === baseOf() }))]),
    (b) => {
      if (b === baseOf()) return;
      void cb.setBase(current, b).then(load, (e) => toast(String(e).replace(/^Error: /, ""), "error"));
    },
  );
  baseBtn.el.title = "Target branch";
  const info = h("span", { class: "muted-inline review-info" });
  const finishBtn = h("button", { class: "tb-button primary review-merge" }, "Merge…");
  const closeBtn = h("button", { class: "tb-button" }, "Close");
  const ideBtn = h("button", { class: "tb-button tb-icon review-ide", title: "Open in IDE", "data-key-action": "openProjectInEditor" }, icon("ide"));
  ideBtn.addEventListener("click", () => cb.openInIde());
  const status = h("div", { class: "review-status" });
  const commitsEl = h("div", { class: "review-commits" });
  const filesTitle = h("div", { class: "compare-files-title review-files-title" });
  const treeBtn = h("button", { class: "icon-button review-tree-toggle" });
  treeBtn.addEventListener("click", () => {
    settings.reviewAsTree = !settings.reviewAsTree;
    save();
    const keep = rows[selected]?.path;
    if (settings.reviewAsTree) rows.sort((a, b) => treeOrder(a.path, b.path));
    else rows.sort((a, b) => a.path.localeCompare(b.path));
    selected = keep ? rows.findIndex((r) => r.path === keep) : -1;
    renderFiles();
  });
  // Copy All Notes: the open notes of all files of the review, in the commit or the changes that show.
  const copyAllBtn = h("button", { class: "icon-button review-copy-notes", title: "Copy All Notes" }, icon("copy"));
  copyAllBtn.addEventListener("click", () => {
    const open = (detail?.commentList ?? []).filter((c) => !c.resolved && (c.commit ?? null) === scopeCommit());
    if (!open.length) return void toast("The review has no open notes.", "info");
    const paths = [...new Set(open.map((n) => n.path))].sort();
    void copyText(paths.map((p) => formatNotes(p, open.filter((n) => n.path === p))).join("\n\n"));
  });
  const filesEl = h("div", { class: "history-list review-files", tabIndex: 0 });
  copySource(filesEl, () => rows[selected] && repoPath(rows[selected].path));
  // The notes of the file under the diff, with Copy All and the field for a note on the whole file.
  const notes = new NotesPanel((t) => void copyText(t));
  const side = h("div", { class: "compare-side" });
  const sideGrip = rowSplitter(side, commitsEl, () => settings.reviewCommitsHeight, (px) => (settings.reviewCommitsHeight = px), save);
  // Interactive Rebase of the commits of the review: all of them, or from a commit (its menu).
  const rebaseBtn = h("button", { class: "tb-button review-rebase", title: "Interactive Rebase" }, "Rebase…");
  rebaseBtn.addEventListener("click", () => {
    const oldest = detail?.commitList.at(-1)?.oid;
    if (oldest) cb.rebase(current, oldest);
  });
  side.append(h("div", { class: "compare-files-title" }, "Commits", h("span", { class: "spacer" }), rebaseBtn), commitsEl, sideGrip, filesTitle, filesEl);
  const right = h("div", { class: "review-right" }, d.el, notes.el);
  const grip = h("div", { class: "vgrip" });
  const body = h("div", { class: "history-body" }, side, grip, right);
  const win = h(
    "div",
    { class: "history-window review-window", role: "dialog", "aria-label": "Review" },
    h("div", { class: "merge-header compare-header" }, h("b", {}, "Review"), switcher, h("span", { class: "review-arrow", "aria-label": "into" }, "→"), baseBtn.el, info, h("span", { class: "spacer" }), ideBtn, finishBtn, closeBtn),
    status,
    body,
  );
  const overlay = h("div", { class: "merge-overlay" }, win);
  document.body.append(overlay);
  // Back and Forward close the window before they open another place.
  const unregister = registerWindow(() => close(), "review", (key) => {
    const [, b, p] = key.split("\0");
    const at = rows.findIndex((x) => x.path === p);
    if (b !== current || scope !== "all" || at < 0) return false;
    void select(at);
    return true;
  });
  let width = 420;
  body.style.gridTemplateColumns = `${width}px 4px minmax(0, 1fr)`;
  let start = 0;
  dragResize(grip, "x", () => (start = width), (dx) => {
    width = Math.max(260, Math.min(900, start + dx));
    body.style.gridTemplateColumns = `${width}px 4px minmax(0, 1fr)`;
  }, () => {});

  const close = () => {
    unregister();
    stopWatching();
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    closeOpen = null;
  };
  closeOpen = close;
  closeBtn.addEventListener("click", close);
  const onKey = (e: KeyboardEvent) => {
    if (document.querySelector(".overlay")) return;
    // The text field of a new note handles its keys: Esc cancels the note, and does not close the window.
    if ((e.target as HTMLElement | null)?.closest?.(".note-card, .note-edit, .review-file-note-input")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (document.activeElement === filesEl && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      // Up and down go through the files that show; a closed folder hides its files.
      const shown = [...filesEl.querySelectorAll<HTMLElement>(".review-file")].map((el) => Number(el.dataset.index));
      const at = shown.indexOf(selected);
      const next = shown[Math.max(0, Math.min(shown.length - 1, at < 0 ? 0 : at + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next !== undefined) void select(next);
    } else if (document.activeElement === filesEl && e.key === " " && rows[selected]) {
      e.preventDefault();
      void setViewed(rows[selected], !rows[selected].viewed);
    }
  };
  document.addEventListener("keydown", onKey, true);
  d.onHistory = () => {};
  d.onNextFile = () => void select(Math.min(rows.length - 1, selected + 1));
  d.onPrevFile = () => void select(Math.max(0, selected - 1));

  const baseOf = () => cb.list().find((r) => r.branch === current)?.base ?? detail?.summary.base ?? "";
  const fillSwitcher = () => {
    switcherBtn.set(current);
    baseBtn.set(baseOf());
  };

  const revs = (): { l: RevSpec; r: RevSpec } | null => {
    if (!detail) return null;
    return scope === "all" ? { l: { commit: detail.mergeBase }, r: { commit: detail.head } } : { l: { parentOf: scope }, r: { commit: scope } };
  };

  /** The commit of the scope; null for the changes of the whole branch. */
  const scopeCommit = () => (scope === "all" ? null : scope);
  const progressOf = (oid: string) => detail?.commitProgress.find((p) => p.oid === oid);
  const fileNotes = (path: string): ReviewComment[] =>
    (detail?.commentList ?? []).filter((c) => c.path === path && (c.commit ?? null) === scopeCommit()).sort((a, b) => a.line - b.line);
  /** The first commit, from the oldest, that has files that are not viewed. */
  const nextCommit = () =>
    [...(detail?.commitList ?? [])].reverse().find((c) => {
      const p = progressOf(c.oid);
      return c.oid !== scope && !!p && p.viewed.length < p.files;
    });

  const renderStatus = () => {
    if (!detail) return;
    const s = detail.summary;
    info.textContent = ` ${s.commits} commit(s) · ${s.files} file(s) · ${s.viewed}/${s.files} viewed · ${s.comments} note(s)`;
    const parts: (Node | string)[] = [];
    if (s.merged) parts.push(h("span", { class: "review-ok" }, "✓ Merged", infoTip(`✓ ${s.base} has all the commits of ${s.branch}.`)));
    else if (!s.exists) parts.push(h("span", { class: "danger-text" }, "Branch missing", infoTip(`${s.branch} or ${s.base} does not exist any more.`)));
    else if (s.conflicts.length)
      parts.push(h("span", { class: "danger-text" }, icon("warning"), ` ${s.conflicts.length} conflict${s.conflicts.length === 1 ? "" : "s"}`, infoTip(`${s.conflicts.length} file(s) conflict with ${s.base}: ${s.conflicts.join(", ")}`)));
    else parts.push(h("span", { class: "review-ok" }, "✓ No conflicts"));
    if (s.behind) parts.push(h("span", { class: "muted-inline" }, ` ${s.behind} behind`, infoTip(`${s.base} has ${s.behind} commit(s) that ${s.branch} does not have.`)));
    status.replaceChildren(...parts);
    finishBtn.disabled = !s.exists || s.merged || s.baseIsRemote;
    finishBtn.title = s.baseIsRemote ? `${s.base} is a remote branch. Merge needs a local base` : "";
    const p = scope === "all" ? null : progressOf(scope);
    const [seen, total] = p ? [p.viewed.length, p.files] : [s.viewed, s.files];
    const parts2: (Node | string)[] = [scope === "all" ? `Files · ${seen}/${total} viewed` : `Files of ${scope.slice(0, 8)} · ${seen}/${total} viewed`];
    if (scope !== "all") {
      const next = nextCommit();
      const nextBtn = h(
        "button",
        { class: "tb-button review-next-commit", title: next ? `Review the next commit that has files that are not viewed:\n${next.subject}` : "Show the changes of the whole branch" },
        next ? "Next Commit" : "All Changes",
      );
      nextBtn.addEventListener("click", () => void setScope(next ? next.oid : "all"));
      parts2.push(nextBtn);
    }
    filesTitle.replaceChildren(
      ...parts2,
      copyAllBtn,
      treeBtn,
      h("div", { class: "review-progress" }, h("div", { class: "review-progress-bar", style: { width: `${total ? Math.round((seen / total) * 100) : 0}%` } })),
    );
  };

  const renderCommits = () => {
    if (!detail) return;
    rebaseBtn.disabled = !detail.commitList.length;
    const all = h("div", { class: "history-row review-commit" + (scope === "all" ? " selected" : "") }, h("b", {}, "All changes"), h("span", { class: "muted-inline" }, ` from ${detail.mergeBase.slice(0, 8)}`));
    all.addEventListener("mousedown", () => setScope("all"));
    const list = detail.commitList.map((c) => {
      const p = progressOf(c.oid);
      const done = !!p && p.files > 0 && p.viewed.length >= p.files;
      // The box marks all files of the commit as viewed, or as not viewed.
      const box = h("input", { type: "checkbox", class: "review-viewed", checked: done, disabled: !p?.files, title: "Viewed" });
      box.indeterminate = !!p && p.viewed.length > 0 && !done;
      box.addEventListener("mousedown", (e) => e.stopPropagation());
      box.addEventListener("change", () => void setCommitViewed(c.oid, box.checked));
      const row = h(
        "div",
        { class: "history-row review-commit" + (scope === c.oid ? " selected" : "") + (done ? " viewed" : ""), title: `${c.oid}\n${c.subject}\nDouble-click: show in the log` },
        box,
        h("code", { class: "rebase-hash" }, c.oid.slice(0, 8)),
        h("span", { class: "rebase-subject" }, c.subject),
        p?.comments ? h("span", { class: "review-file-notes", title: `${p.comments} note(s)` }, icon("note"), ` ${p.comments}`) : "",
        h("span", { class: "review-commit-progress", title: "Viewed Files" }, p ? `${p.viewed.length}/${p.files}` : ""),
        h("span", { class: "rebase-author" }, formatDate(c.time)),
      );
      row.addEventListener("mousedown", () => setScope(c.oid));
      row.addEventListener("dblclick", () => {
        close();
        cb.showInLog(c.oid);
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: "Interactive Rebase…", action: () => cb.rebase(current, c.oid) },
          { label: "Show in Log", action: () => { close(); cb.showInLog(c.oid); } },
        ]);
      });
      return row;
    });
    commitsEl.replaceChildren(all, ...list);
  };

  /** The folders that the user closed in the tree, by path. */
  const collapsed = new Set<string>();

  const fileRow = (f: Row, i: number, depth: number, withDir: boolean) => {
    const slash = f.path.lastIndexOf("/");
    // A file that conflicts when the branch merges into the base shows C.
    const conflict = !!detail?.summary.conflicts.includes(f.path);
    const box = h("input", { type: "checkbox", class: "review-viewed", checked: !!f.viewed, title: "Viewed (Space)" });
    box.addEventListener("mousedown", (e) => e.stopPropagation());
    box.addEventListener("change", () => void setViewed(f, box.checked));
    const row = h(
      "div",
      {
        class: "history-row review-file" + (i === selected ? " selected" : "") + (f.viewed ? " viewed" : ""),
        "data-index": i,
        title: f.oldPath ? `${f.oldPath} → ${f.path}` : f.path,
        // In the tree, the box of a file is under the boxes of the folders at its level: 18 px is the arrow
        // of a folder (12 px) and the gap after it (6 px).
        style: { paddingLeft: `${withDir ? 8 : 8 + depth * 20 + 18}px` },
      },
      box,
      fileIcon(f.path),
      h("span", { class: `rebase-subject ${conflict ? "status-text-conflict" : `status-text-${f.status}`}` }, f.path.slice(slash + 1)),
      h("span", { class: "rebase-author" }, withDir && slash > 0 ? f.path.slice(0, slash) : ""),
      f.comments ? h("span", { class: "review-file-notes", title: `${f.comments} note(s)` }, icon("note"), ` ${f.comments}`) : h("span", {}),
      conflict
        ? h("span", { class: "status status-end status-conflict", title: `Conflicts with ${detail?.summary.base}` }, "C")
        : h("span", { class: `status status-end status-${f.status}`, title: statusName(f.status) }, f.status),
    );
    row.addEventListener("mousedown", () => void select(i));
    return row;
  };

  const renderFiles = () => {
    treeBtn.replaceChildren(icon(settings.reviewAsTree ? "list" : "tree"));
    treeBtn.title = settings.reviewAsTree ? "Show as a flat list" : "Group by folder";
    if (!settings.reviewAsTree) {
      filesEl.replaceChildren(...rows.map((f, i) => fileRow(f, i, 0, true)));
      return;
    }
    const tree = buildTree(rows.map((r, index) => ({ path: r.path, index })));
    const out: HTMLElement[] = [];
    walkTree(tree, collapsed, {
      dir: (label, full, depth, open, count, viewed, files) => {
        // The box of a folder marks all of its files as viewed, or as not viewed.
        const box = h("input", { type: "checkbox", class: "review-viewed", checked: count > 0 && viewed === count, title: "Viewed" });
        box.indeterminate = viewed > 0 && viewed < count;
        box.addEventListener("mousedown", (e) => e.stopPropagation());
        box.addEventListener("click", (e) => e.stopPropagation());
        box.addEventListener("change", () => void setViewedMany(files.map((i) => rows[i]), box.checked));
        const row = h(
          "div",
          { class: "history-row review-dir" + (count && viewed === count ? " viewed" : ""), style: { paddingLeft: `${8 + depth * 20}px` }, title: full },
          twisty(open),
          box,
          h("span", { class: "dir-name" }, label),
          h("span", { class: "dir-count" }, `${viewed}/${count}`),
        );
        row.addEventListener("mousedown", () => {
          if (open) collapsed.add(full);
          else collapsed.delete(full);
          renderFiles();
        });
        out.push(row);
      },
      file: (index, depth) => out.push(fileRow(rows[index], index, depth, false)),
      viewed: (index) => !!rows[index].viewed,
    });
    filesEl.replaceChildren(...out);
  };

  const resolveNote = async (id: string, resolved: boolean) => {
    await cb.edit({ action: "resolveComment", branch: current, id, resolved });
    await reload();
  };
  const deleteNote = async (id: string) => {
    await cb.edit({ action: "deleteComment", branch: current, id });
    await reload();
  };
  const editNote = async (id: string, text: string) => {
    if (!text.trim()) return;
    await cb.edit({ action: "editComment", branch: current, id, text: text.trim() });
    await reload();
  };
  const addNote = async (line: number, endLine: number, text: string) => {
    const f = rows[selected];
    if (!f || !text.trim()) return;
    await cb.edit({ action: "comment", branch: current, path: f.path, line, endLine, text: text.trim(), commit: scopeCommit() ?? undefined });
    await reload();
  };

  const renderNotes = () => {
    const f = rows[selected];
    if (!f) return notes.clear();
    const list = fileNotes(f.path);
    const handlers = {
      add: addNote,
      remove: deleteNote,
      edit: editNote,
      resolve: resolveNote,
      copy: (n: { line: number; endLine: number; text: string }) => void copyText(formatNote(f.path, n)),
      reveal: (line: number) => d.revealLine(line),
    };
    notes.set(f.path, list, handlers, `Notes: ${f.path}`);
    // A note on a line: only on a file that the branch has. A deleted file takes notes on the whole file.
    d.setNotes(list, f.status === "D" ? null : handlers);
  };

  const setViewed = (f: Row, viewed: boolean) => setViewedMany([f], viewed);
  const setViewedMany = async (files: Row[], viewed: boolean) => {
    if (!files.length) return;
    await cb.edit({ action: "viewed", branch: current, paths: files.map((f) => f.path), viewed, commit: scopeCommit() ?? undefined });
    await reload();
  };
  /** Marks all files of a commit as viewed, or as not viewed. */
  const setCommitViewed = async (oid: string, viewed: boolean) => {
    const paths = (await cb.changes({ parentOf: oid }, { commit: oid })).map((c) => c.path);
    if (!paths.length) return;
    await cb.edit({ action: "viewed", branch: current, paths, viewed, commit: oid });
    await reload();
  };

  const select = async (i: number) => {
    const rv = revs();
    if (i < 0 || i >= rows.length || !rv) return;
    selected = i;
    for (const el of filesEl.querySelectorAll<HTMLElement>(".review-file")) el.classList.toggle("selected", Number(el.dataset.index) === i);
    filesEl.querySelector(`.review-file[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
    const f = rows[i];
    const b = current;
    if (scope === "all")
      visit({
        key: `review\0${b}\0${f.path}`,
        label: `Review of ${b}: ${f.path}`,
        open: () => openReview(b, cb, f.path),
        window: "review",
      });
    const req = ++request;
    try {
      const pair = await cb.pair(rv.l, rv.r, f.path, f.oldPath);
      if (req !== request) return;
      d.setSource(f.status === "D" ? { path: f.oldPath ?? f.path, rev: rv.l } : { path: f.path, rev: rv.r });
      d.show({ status: f.status, path: f.path, old_path: f.oldPath }, pair.left, pair.right);
      renderNotes();
    } catch (err) {
      if (req === request) d.message(String(err));
    }
  };

  const setScope = async (s: string) => {
    scope = s;
    selected = -1;
    await showFiles();
  };

  /** Fills the file list for the scope, and keeps the selected file when it is still there. */
  const showFiles = async (keep?: string) => {
    if (!detail) return;
    renderCommits();
    renderStatus();
    if (scope === "all") {
      rows = detail.fileList.map((f) => ({ status: f.status, path: f.path, oldPath: f.oldPath, viewed: f.viewed, comments: f.comments }));
      d.setSides(`${detail.summary.base} (from ${detail.mergeBase.slice(0, 8)})`, detail.summary.branch);
    } else {
      const rv = revs()!;
      const p = progressOf(scope);
      const notes = detail.commentList.filter((c) => c.commit === scope);
      rows = (await cb.changes(rv.l, rv.r)).map((c) => ({
        status: c.status,
        path: c.path,
        oldPath: c.old_path,
        viewed: !!p?.viewed.includes(c.path),
        comments: notes.filter((n) => n.path === c.path).length,
      }));
      d.setSides(`${scope.slice(0, 8)}^`, scope.slice(0, 8));
    }
    if (settings.reviewAsTree) rows.sort((a, b) => treeOrder(a.path, b.path));
    const i = keep ? rows.findIndex((r) => r.path === keep) : -1;
    const first = firstPath ? rows.findIndex((r) => r.path === firstPath) : -1;
    firstPath = undefined;
    selected = -1;
    renderFiles();
    if (first >= 0) await select(first);
    else if (i >= 0) {
      selected = i;
      renderFiles();
      renderNotes();
    } else if (rows.length) await select(0);
    else {
      d.message(detail.summary.exists ? "No changes" : "", "", detail.summary.exists ? "The branch has no changes from the merge base." : undefined);
      renderNotes();
    }
  };

  // A change of refs outside the app, for example a new commit on the branch or a fetch that moves the
  // base: the review loads again. The selected file stays, and its diff keeps its scroll position. A
  // commit that is gone (after a rebase) leaves its scope for All changes.
  const stopWatching = onRepoChange((change) => {
    if (change === "repo") void refreshFromOutside();
    else if (change === "reviews") void notesFromOutside();
  });
  /** Notes or viewed files changed outside the app, for example by `gittor review note`. */
  const notesFromOutside = async () => {
    if (!detail) return;
    const sig = (r: ReviewDetail) => JSON.stringify([r.commentList, r.fileList, r.commitProgress, r.summary.base]);
    let next;
    try {
      next = await cb.load(current);
    } catch {
      return;
    }
    if (sig(next) === sig(detail)) return;
    const keep = rows[selected]?.path;
    detail = next;
    await showFiles(keep);
  };
  const refreshFromOutside = async () => {
    if (!detail) return;
    const before = `${detail.head} ${detail.baseOid}`;
    const keep = rows[selected]?.path;
    let next;
    try {
      next = await cb.load(current);
    } catch {
      return;
    }
    if (`${next.head} ${next.baseOid}` === before) return;
    detail = next;
    if (scope !== "all" && !detail.commitList.some((c) => c.oid === scope)) scope = "all";
    firstPath = keep;
    await showFiles();
  };

  /** Loads the review again after a change, and keeps the selected file. */
  const reload = async () => {
    const keep = rows[selected]?.path;
    detail = await cb.load(current);
    await showFiles(keep);
  };

  const load = async () => {
    fillSwitcher();
    commitsEl.replaceChildren(h("div", { class: "muted-inline" }, "Loading…"));
    filesEl.replaceChildren();
    d.message("Loading…");
    try {
      detail = await cb.load(current);
      fillSwitcher();
      await showFiles();
    } catch (e) {
      commitsEl.replaceChildren(h("div", { class: "settings-hint error" }, String(e).replace(/^Error: /, "")));
      d.message("");
    }
  };

  finishBtn.addEventListener("click", async () => {
    if (!detail) return;
    if (await cb.finish(detail)) close();
  });
  await load();
}
