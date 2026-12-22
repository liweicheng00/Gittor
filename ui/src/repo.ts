// Opening repositories in tabs, loading the log and the refs, and moving in the log.

import { pathLabels } from "./path-labels";
import { api, type BranchInfo, focusWindow, inTauri, type LogFilter, openWindow, pickFolder, type WindowPlace, type RecentBranch, type RepoInfo, setRepoRoot, type Submodule, type ViewResult, type Worktree } from "./api";
import { showMenu } from "./context-menu";
import { h, icon } from "./dom";
import { emptyFilter } from "./filter-bar";
import { loadFavorites, loadStale } from "./remotes";
import { clearCompare } from "./selection";
import { addRecent, save, setRecentProject, settings } from "./settings";
import { authors, banner, centerHooks, commitPanel, repoLabel, details, fetchBtn, filterBar, ideBtn, localHistoryBtn, terminalBtn, log, mod, pushBtn, refreshBtn, remoteBtn, reviewPanel, sidebar, stashPanel, statusActivity, submodulePanel, tabBar, tabScroll, tabsInTitleBar, tabCommit, tabReviews, tabStash, tabWorktrees, task, worktreePanel, updateBtn, updateStatus } from "./shell";
import { app } from "./state";
import { showWorkspace } from "./welcome";
import { formDialog } from "./dialogs";
import { dragTab } from "./tab-drag";
import { askToOpen, handleOpenRequests, inOtherWindow, projectOf, publishRoots, shownElsewhere, windowOfProject } from "./window-roots";
import { toast } from "./notify";

function viewSettings() {
  return { intelliSort: settings.intelliSort, showLongEdges: settings.showLongEdges, collapseLinear: settings.collapseLinear, filter: filterBar.filter };
}

/** What a tab keeps while another tab is active. */
interface TabState {
  filter: LogFilter;
  selected: string | null;
}
const tabStates = new Map<string, TabState>();

/** The worktree and branch of each tab, read without a load of the repository. */
const tabInfo = new Map<string, RepoInfo>();
const asking = new Set<string>();

/** Reads the worktree and branch of a tab again, for example after a checkout. */
export async function refreshTabInfo(root: string) {
  const info = await api.repoInfo(root).catch(() => null);
  if (!info || !settings.tabs.includes(root)) return;
  const old = tabInfo.get(root);
  tabInfo.set(root, info);
  projectOf.set(root, info.mainRoot ?? root);
  setRecentProject(root, info.mainRoot);
  // The tab bar draws again only when the tab changes: a new tab bar under the mouse loses a click.
  if (old?.mainRoot !== info.mainRoot || old?.branch !== info.branch) renderTabs();
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Moves a tab to a new window. The repository stays open in the backend for the new window. */
async function moveToNewWindow(root: string, at: WindowPlace) {
  await closeTab(root, true);
  await openWindow(root, at).catch((e) => toast(`The window did not open: ${String(e).replace(/^Error: /, "")}`, "error"));
}

export function renderTabs() {
  publishRoots(settings.tabs);
  for (const root of settings.tabs) {
    if (tabInfo.has(root) || asking.has(root)) continue;
    asking.add(root);
    void refreshTabInfo(root).finally(() => asking.delete(root));
  }
  // In the title bar, the tab bar always shows: it also holds the window buttons of macOS.
  tabBar.hidden = !tabsInTitleBar && settings.tabs.length < 2;
  // The tab names the repository; the toolbar names it only without tabs.
  repoLabel.hidden = !tabBar.hidden;
  // Two folders with the same name get the folders above them: "work/app" and "old/app".
  const names = new Map(settings.tabs.map((r, i) => [r, pathLabels(settings.tabs)[i]]));
  const scroll = tabScroll.scrollLeft;
  tabScroll.replaceChildren(
    ...settings.tabs.map((root, index) => {
      const name = names.get(root) ?? baseName(root);
      // The number of Alt+<n>: the first eight tabs, and 9 for the last one. It shows while Alt is down.
      const num = index < 8 ? index + 1 : index === settings.tabs.length - 1 ? 9 : 0;
      const info = tabInfo.get(root);
      // A linked worktree shows the worktree icon. Its tooltip names the main repository.
      const worktree = info?.mainRoot ?? null;
      // The folders above the name (for two folders with the same name) hide in the narrow layout.
      const slash = name.lastIndexOf("/");
      const nameEl = h("span", { class: "tab-name" }, slash > 0 ? h("span", { class: "tab-dir" }, name.slice(0, slash + 1)) : "", name.slice(slash + 1));
      const label = worktree ? [icon("worktree", "tab-icon"), nameEl] : [nameEl];
      const title = [worktree ? `Worktree of ${worktree}` : "", info?.branch ? `Branch: ${info.branch}` : info ? "Detached HEAD" : "", root].filter(Boolean).join("\n");
      // Mod+W closes the active tab: its close button names the key.
      const close = h("button", { class: "tab-close", title: "Close the tab", "data-key-action": root === settings.activeTab ? "closeProject" : undefined }, icon("close"));
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        void closeTab(root);
      });
      // CSS draws the number from data-num, so the text of the tab stays its name.
      const badge = num ? h("span", { class: "tab-num", "aria-hidden": "true", "data-num": String(num) }) : "";
      const tab = h("div", { class: "tab" + (root === settings.activeTab ? " on" : "") + (worktree ? " worktree" : ""), title, role: "tab", "data-root": root }, badge, ...label, close);
      tab.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [{ label: "Close Tab", action: () => void closeTab(root) }]);
      });
      tab.addEventListener("mousedown", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          void closeTab(root);
        } else if (e.button === 0) {
          if ((e.target as HTMLElement).closest(".tab-close")) return;
          // No text selection: in WebKitGTK, a selection starts a native drag, and the page gets no mouse moves.
          e.preventDefault();
          dragTab(root, e, {
            detach: (place) => void moveToNewWindow(root, place),
            reorder: (tabs) => {
              settings.tabs = tabs;
              save();
            },
            done: renderTabs,
          });
          if (root !== settings.activeTab) void switchTab(root);
        }
      });
      return tab;
    }),
  );
  tabScroll.scrollLeft = scroll;
  const add = h("button", { class: "tab-add", title: `Open a repository in a new tab (${mod}O)`, "data-key-action": "open" }, "+");
  add.addEventListener("click", () => void askForRepo());
  tabBar.replaceChildren(tabScroll, add);
}

function saveTabState() {
  if (!settings.activeTab || !app.view) return;
  tabStates.set(settings.activeTab, { filter: filterBar.filter, selected: app.selected[0]?.oid ?? null });
}

/** Opens a repository in a new tab, or shows its tab when it is open already. */
export async function openRepo(path: string) {
  const known = settings.tabs.find((t) => t === path);
  if (known && known === settings.activeTab && app.view) return;
  if (!known && (await inOtherWindow(path))) return;
  if (!known && settings.windowPerProject && (await toProjectWindow(path))) return;
  saveTabState();
  const r = await task("Opening repository", () => api.open(path, { ...viewSettings(), filter: emptyFilter() }));
  if (!r) return;
  if (!settings.tabs.includes(r.root)) settings.tabs.push(r.root);
  tabStates.delete(r.root);
  await showRepo(r, null);
}

/** Window per project: a repository of another project goes to the window of that project, or to a new
 * window. It returns false when the repository belongs in this window. */
async function toProjectWindow(path: string): Promise<boolean> {
  if (!settings.tabs.length) return false;
  const info = await api.repoInfo(path).catch(() => null);
  if (!info) return false;
  const project = info.mainRoot ?? info.root;
  const first = settings.tabs[0];
  if (!projectOf.has(first)) {
    const own = await api.repoInfo(first).catch(() => null);
    if (own) projectOf.set(first, own.mainRoot ?? own.root);
  }
  if ((projectOf.get(first) ?? first) === project) return false;
  const owner = windowOfProject(project);
  if (owner !== undefined) {
    askToOpen(owner, info.root);
    await focusWindow(owner).catch(() => {});
    return true;
  }
  const at: WindowPlace = { x: window.screenX + 40, y: window.screenY + 40, width: window.outerWidth, height: window.outerHeight, anchor: "window" };
  await openWindow(info.root, at).catch((e) => toast(`The window did not open: ${String(e).replace(/^Error: /, "")}`, "error"));
  return true;
}
handleOpenRequests((path) => void openRepo(path));

/** Clone Repository: asks for the URL and the folder, clones, and opens the clone in a new tab. */
export async function cloneRepo() {
  const recentParent = settings.recent[0]?.replace(/[\\/][^\\/]+[\\/]?$/, "") ?? "";
  const f = await formDialog(
    "Clone Repository",
    [
      { key: "url", label: "URL", placeholder: "https://github.com/owner/repo.git or git@github.com:owner/repo.git" },
      { key: "parent", label: "Into the folder", value: settings.cloneDir || recentParent, placeholder: "/path/to/projects", browse: () => pickFolder("Choose the folder for the clone") },
      { key: "name", label: "Folder name", placeholder: "From the URL" },
    ],
    "Clone",
    "A remote that needs a password or a passphrase asks for it. The clone opens in a new tab.",
  );
  if (!f) return;
  const url = String(f.url).trim();
  const parent = String(f.parent).trim();
  app.busy++;
  statusActivity.textContent = `Cloning ${url}…`;
  statusActivity.className = "sb-activity busy";
  try {
    const path = await api.cloneRepo(url, parent, String(f.name));
    statusActivity.textContent = "";
    statusActivity.className = "sb-activity";
    settings.cloneDir = parent;
    save();
    await openRepo(path);
  } catch (e) {
    const message = String(e).replace(/^Error: /, "");
    statusActivity.textContent = "The clone failed";
    statusActivity.className = "sb-activity error";
    toast(`The clone failed: ${message}`, "error");
  } finally {
    app.busy--;
  }
}

export async function switchTab(root: string) {
  saveTabState();
  const state = tabStates.get(root) ?? null;
  const r = await task("Switching repository", () => api.activate(root, { ...viewSettings(), filter: state?.filter ?? emptyFilter() }));
  if (!r) return;
  await showRepo(r, state);
}

/** Closes a tab. With `keepOpen`, the repository stays open in the backend, for a move to a new window. */
/** Closes the project tab that shows now. The window stays open; without tabs it shows the welcome screen. */
export async function closeActiveTab() {
  if (settings.activeTab) await closeTab(settings.activeTab);
}

async function closeTab(root: string, keepOpen = false) {
  await showing.catch(() => {});
  if (!keepOpen && !shownElsewhere(root)) await api.close(root).catch(() => {});
  const i = settings.tabs.indexOf(root);
  settings.tabs = settings.tabs.filter((t) => t !== root);
  tabStates.delete(root);
  if (root !== settings.activeTab) {
    save();
    renderTabs();
    return;
  }
  settings.activeTab = null;
  setRepoRoot(null);
  save();
  const next = settings.tabs[Math.min(i, settings.tabs.length - 1)];
  if (next) await switchTab(next);
  else {
    app.view = null;
    commitPanel.clear();
    document.title = "Gittor";
    refreshBtn.disabled = fetchBtn.disabled = updateBtn.disabled = pushBtn.disabled = remoteBtn.disabled = localHistoryBtn.disabled = terminalBtn.disabled = ideBtn.disabled = true;
    renderTabs();
    showWorkspace(false);
  }
}

/** Shows the repository of the active tab. `state` restores the filter and the selection of a tab. */
/** The repository that shows now, while it loads. A tab closes only after it, so no request goes to a
 * repository that is closed. */
let showing: Promise<void> = Promise.resolve();

function showRepo(r: ViewResult, state: TabState | null): Promise<void> {
  showing = loadRepo(r, state);
  return showing;
}

async function loadRepo(r: ViewResult, state: TabState | null) {
  setRepoRoot(r.root);
  settings.activeTab = r.root;
  save();
  renderTabs();
  filterBar.set(state?.filter ?? emptyFilter(), false);
  const info = tabInfo.get(r.root);
  addRecent(r.root, info ? info.mainRoot : undefined);
  authors.clear();
  app.watchSeen = null;
  app.lastUndo = null;
  centerHooks.reset();
  // The marks of the tags that the remote does not have: the last answer for this repository, if any.
  const cached = remoteTagsByRoot.get(r.root);
  showRemoteTags(cached?.remote ?? null, cached?.names ?? null);
  commitPanel.clear();
  // The new repository starts at the log; a local change of the last repository does not count.
  app.diffSource = "log";
  showWorkspace(true);
  await applyView(r, false);
  // The watcher counters now are the base: the events after this reload what changed.
  app.watchSeen = await api.watchState().catch(() => null);
  await loadRefs();
  // The first open of a repository asks its remote in the background; it needs the network.
  if (!cached) void loadRemoteTags(undefined, true);
  commitPanel.setTemplate(await api.commitTemplate().catch(() => null));
  const target = state?.selected ?? r.headOid;
  // The user can choose a commit or a local change while the repository loads; that choice stays.
  if (target && !chosen()) await jumpToOid(target, true, true);
}

/**
 * Shows a new view of the log. With `keepSelection` it is a reload: the view keeps its place, the same
 * commits stay selected, and the file list and the diff stay as they are. A reload runs after each
 * operation and after a change in the git directory, so it must not move the view of the user.
 */
export async function applyView(r: ViewResult, keepSelection: boolean, background = false) {
  const keepOids = keepSelection ? app.selected.map((s) => s.oid) : [];
  // At the top of the log, the view stays at the top: new commits show there.
  const anchor = keepSelection && !log.atTop ? log.viewAnchor() : null;
  app.view = r;
  const title = `${r.root.split(/[\\/]/).pop()} – Gittor`;
  if (document.title !== title) document.title = title;
  refreshBtn.disabled = fetchBtn.disabled = updateBtn.disabled = pushBtn.disabled = remoteBtn.disabled = localHistoryBtn.disabled = terminalBtn.disabled = ideBtn.disabled = false;
  updateStatus(background);
  log.setCollapsed(r.collapsed);
  if (!keepSelection) {
    log.reset(r.rowCount, r.recommendedWidth);
    app.selected = [];
    return clearCompare();
  }
  // A reload: the rows on the screen stay until the new rows are there, so the log does not go blank.
  const [at, found] = await Promise.all([
    anchor ? api.find(anchor.oid).catch(() => null) : null,
    Promise.all(keepOids.map((o) => api.find(o).catch(() => null))),
  ]);
  const rows = found.map((f) => f?.row ?? null).filter((x): x is number => x !== null);
  const all = rows.length === keepOids.length;
  await log.reload(r.rowCount, r.recommendedWidth, anchor && at?.row != null ? { row: at.row, offset: anchor.offset } : null, all ? rows : []);
  // Nothing was selected: the file list and the diff, for example of a local change, stay.
  if (!keepOids.length) return;
  if (all) {
    app.selected = await log.selectedRows();
    // The labels of the commits can change, so the details load again; the files and the diff stay.
    void details.show(app.selected);
    return;
  }
  // Some selected commits are gone, for example after an amend: a new selection.
  app.selected = [];
  if (rows.length) {
    log.jumpTo(rows[0], false);
    log.select(rows);
  } else clearCompare();
}

/** Loads the state of the repository and the local changes, after an operation that changed only files.
 * The log and the branches stay as they are. */
export async function loadFileState() {
  const root = app.view?.root;
  app.repoState = await api.repoState().catch(() => app.repoState);
  if (app.view?.root !== root) return;
  banner.update(app.repoState);
  updateStatus();
  // A change of files only: the stashes, the reviews and the submodules stay as they are.
  await loadLocalChanges(true);
}

/** Loads the branches, the worktrees and the local changes. `background`: after a change outside the app. */
export async function loadRefs(background = false) {
  const [r, rec, wt, st] = await Promise.all([
    api.refs().catch(() => [] as BranchInfo[]),
    api.recentBranches().catch(() => [] as RecentBranch[]),
    api.worktrees().catch(() => [] as Worktree[]),
    api.repoState().catch(() => null),
  ]);
  try {
    app.refs = r;
    app.recent = rec;
    app.worktrees = wt;
    app.repoState = st;
    sidebar.setRefs(app.refs);
    sidebar.setRecent(app.recent);
    showWorktrees();
    await Promise.all([loadFavorites(), loadStale()]);
    // The tooltip of the tab names the branch; a checkout changes it.
    if (app.view) void refreshTabInfo(app.view.root);
    banner.update(app.repoState);
    updateStatus(background);
  } catch (e) {
    // The local changes still load.
    console.error("Loading the branches failed", e);
  }
  await loadLocalChanges();
}

/** Sets the label and the count of a left tab. The same label again makes no new elements. */
/** The key of the favorite worktrees: the path of the main worktree, the same in each worktree. */
function worktreeKey(): string {
  return app.worktrees.find((w) => w.main)?.path ?? app.view?.root ?? "";
}

/** Shows the worktrees in the Worktrees tab. The tab shows a count when there is more than one. */
export function showWorktrees() {
  worktreePanel.setWorktrees(app.worktrees, settings.favoriteWorktrees[worktreeKey()] ?? []);
  setTabLabel(tabWorktrees, "Worktrees", app.worktrees.length > 1 ? app.worktrees.length : 0);
}

/** Adds a worktree to the favorites, or removes it. */
export function toggleWorktreeFavorite(path: string) {
  const key = worktreeKey();
  const now = settings.favoriteWorktrees[key] ?? [];
  const next = now.includes(path) ? now.filter((p) => p !== path) : [...now, path];
  if (next.length) settings.favoriteWorktrees[key] = next;
  else delete settings.favoriteWorktrees[key];
  save();
  showWorktrees();
}

function setTabLabel(tab: HTMLElement, label: string, count: number) {
  const key = `${label}:${count}`;
  if (tab.dataset.label === key) return;
  tab.dataset.label = key;
  // The icon and the name stay; only the count changes.
  tab.querySelector(".lp-count")?.remove();
  if (count) tab.append(h("span", { class: "lp-count" }, String(count)));
  tab.setAttribute("aria-label", count ? `${label} (${count})` : label);
}

/**
 * Loads the local changes, the stashes, the reviews and the submodules. With `filesOnly`, only files
 * of the working tree changed: the stashes and the reviews are refs, so they do not load again.
 */
export async function loadLocalChanges(filesOnly = false) {
  try {
    commitPanel.set(await api.localChanges().catch(async () => {
      // One retry: the first call can meet a repository that is still opening.
      await new Promise((r) => setTimeout(r, 400));
      return api.localChanges();
    }));
  } catch (e) {
    commitPanel.clear(`The local changes could not be loaded: ${String(e).replace(/^Error: /, "")}`);
  }
  worktreePanel.onStale();
  const n = commitPanel.changeCount;
  setTabLabel(tabCommit, "Changes", n);
  if (filesOnly) {
    // Without submodules, only a change of .gitmodules can bring one.
    if (submodulePanel.count > 0 || commitPanel.hasPath(".gitmodules")) await loadSubmodules();
    return;
  }
  try {
    stashPanel.set(await api.stashes());
  } catch {
    stashPanel.set([]);
  }
  setTabLabel(tabStash, "Stash", stashPanel.count);
  await loadReviews();
  await loadSubmodules();
}

/** Loads the Submodules section of the Changes tab. It shows only when the repository has submodules. */
export async function loadSubmodules() {
  const subs = await api.submodules().catch(() => [] as Submodule[]);
  submodulePanel.set(subs);
  // The commits of the selected submodule load again: its checked-out commit can have changed.
  const s = submodulePanel.selectedSubmodule;
  if (s) submodulePanel.onSelect(s);
}

/** Loads the reviews for the Reviews tab. The count on the tab is the reviews that are not merged. */
export async function loadReviews() {
  try {
    reviewPanel.set(await api.reviews());
  } catch {
    reviewPanel.set([]);
  }
  setTabLabel(tabReviews, "Reviews", reviewPanel.open);
}

export async function reloadView() {
  const r = await task("Updating the log", () => api.setView(viewSettings()));
  if (r) await applyView(r, true);
  sidebar.setFilter(filterBar.filter.branches);
}

export async function refresh() {
  if (!app.view) return;
  const r = await task("Refreshing", () => api.refresh());
  if (r) {
    await applyView(r, true);
    await loadRefs();
    // A tag can go to the remote outside the app (git push in a terminal): no local ref shows it.
    void loadRemoteTags(app.remoteTags?.remote, true);
  }
}

export async function fetchAll() {
  if (!app.view) return;
  const r = await task("Fetching all remotes", () => api.fetch());
  if (r) {
    await applyView(r, true);
    await loadRefs();
    statusActivity.textContent = "Fetch finished";
    void loadRemoteTags();
  }
}

/** Asks a remote for its tags, so the Tags group marks the tags that are only local. It needs the network,
 * so it runs after a fetch, after a push of tags, and on request. Without `remote`: the remote of the
 * current branch, else origin, else the first remote. */
export async function loadRemoteTags(remote?: string, quiet = false) {
  const root = app.view?.root;
  const cur = app.refs.find((b) => b.current);
  let name = remote ?? cur?.upstream?.split("/")[0];
  if (!name) {
    const remotes = (await api.remotes().catch(() => [])).map((r) => r.name);
    name = remotes.includes("origin") ? "origin" : remotes[0];
  }
  if (!name) return showRemoteTags(null, null);
  if (root) lastTagCheck.set(root, Date.now());
  try {
    const tags = await api.remoteTags(name, quiet);
    if (root) remoteTagsByRoot.set(root, { remote: name, names: tags });
    if (app.view?.root === root) showRemoteTags(name, tags);
  } catch {
    // No network, or the remote refuses: no message. A quiet check keeps the marks of the last answer.
    if (app.view?.root === root && !quiet) showRemoteTags(null, null);
  }
}

/** The time of the last check of the remote tags of each repository. */
const lastTagCheck = new Map<string, number>();

// When the window gets the focus again, check the remote tags again, at most once a minute: a push of
// a tag in a terminal changes no file that the watcher sees.
window.addEventListener("focus", () => {
  const root = app.view?.root;
  if (!root || Date.now() - (lastTagCheck.get(root) ?? 0) < 60_000) return;
  void loadRemoteTags(app.remoteTags?.remote, true);
});

/** The answer of the last check of the remote tags of each repository, so a switch of tabs asks no remote. */
const remoteTagsByRoot = new Map<string, { remote: string; names: string[] }>();

/** Marks the tags that the remote does not have: in the Branches tab, in the log and in the details. */
function showRemoteTags(remote: string | null, names: string[] | null) {
  sidebar.setRemoteTags(remote, names);
  const next = remote && names ? { remote, names: new Set(names) } : null;
  const same = (next === null && app.remoteTags === null) || (!!next && !!app.remoteTags && next.remote === app.remoteTags.remote && next.names.size === app.remoteTags.names.size && [...next.names].every((n) => app.remoteTags!.names.has(n)));
  if (same) return;
  app.remoteTags = next;
  log.refsVersion++;
  log.redraw();
}

/** True when the user chose what the diff shows: a commit in the log, or a local change. */
function chosen(): boolean {
  return log.hasSelection() || app.diffSource === "local";
}

/** Shows a commit in the log, and selects it when `select` is set. With `unlessChosen`, it does nothing
 * when the user chose a commit or a local change while the log looked for this one. */
export async function jumpToOid(oid: string, select: boolean, unlessChosen = false): Promise<boolean> {
  const f = await api.find(oid);
  if (unlessChosen && chosen()) return false;
  if (f.row === null) {
    if (f.oid) statusActivity.textContent = `${f.oid.slice(0, 8)} filtered out`;
    return false;
  }
  if (f.rowCount !== null && app.view) {
    // Finding the commit expanded a collapsed branch.
    app.view = { ...app.view, rowCount: f.rowCount };
    log.reset(f.rowCount, app.view.recommendedWidth, true);
    updateStatus();
  }
  log.jumpTo(f.row, select, unlessChosen);
  return true;
}

export async function askForRepo() {
  const picked = await pickFolder();
  if (picked) return void openRepo(picked);
  if (!inTauri) showPathDialog();
}

function showPathDialog() {
  const input = h("input", { class: "dialog-input", placeholder: "/path/to/repository", spellcheck: false, value: settings.recent[0] ?? "" });
  const close = () => overlay.remove();
  const ok = h("button", { class: "primary" }, "Open");
  const cancel = h("button", {}, "Cancel");
  const overlay = h(
    "div",
    { class: "overlay" },
    h("div", { class: "dialog" }, h("div", { class: "dialog-title" }, "Open Git Repository"), input, h("div", { class: "dialog-buttons" }, cancel, ok)),
  );
  ok.addEventListener("click", () => {
    close();
    void openRepo(input.value.trim());
  });
  cancel.addEventListener("click", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") ok.click();
    if (e.key === "Escape") close();
  });
  document.body.append(overlay);
  input.focus();
  input.select();
}
