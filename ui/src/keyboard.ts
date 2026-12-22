// The keymap actions and the key handler.

import { cycleWindow } from "./api";
import { back, forward } from "./nav";
import { copySource, itemCopyText } from "./copy";
import { copyText } from "./dom";
import { openInEditorHere, openProjectInEditor } from "./editor-flow";
import { openInTerminal } from "./terminal-flow";
import { showLocalHistory } from "./history-flow";
import { isMac, type KeyAction, Keymap } from "./keymap";
import { newBranchHere, undoLast } from "./operations";
import { closeActiveTab, fetchAll, refresh, switchTab } from "./repo";
import { showProjectPicker } from "./welcome";
import { settings } from "./settings";
import { openSettings } from "./settings-flow";
import { centerHooks, changes, commitPanel, diff, fileHost, filesPanel, filterBar, log, worktreePanel, openBtn, showLeftTab, statusActivity, submodulePanel, toggleDiff, diffShown } from "./shell";
import { diffViewAt } from "./diff-view";
import { showFileFinder } from "./file-finder";
import { app } from "./state";
import { pushBranch, updateBranch } from "./sync";
import { resetZoom, zoomBy } from "./zoom";

export const keymap = new Keymap();
const typing = (t: HTMLElement) => t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || !!t.closest(".monaco-editor");
/** The next open project, with the key left of 1 (Alt+` by default). With one project open, the Open menu shows the recent ones. */
const switchProject = (d: number) => {
  if (settings.tabs.length < 2) return openBtn.click();
  nextTab(d);
};
const nextTab = (d: number) => {
  if (settings.tabs.length < 2) return;
  const i = settings.tabs.indexOf(settings.activeTab ?? "");
  void switchTab(settings.tabs[(i + d + settings.tabs.length) % settings.tabs.length]);
};
/** The project tab at a place of the tab bar, from 1. The key for 9 goes to the last tab, as in a browser. */
const goToProject = (n: number) => {
  const root = n === 9 ? settings.tabs.at(-1) : settings.tabs[n - 1];
  if (root && root !== settings.activeTab) void switchTab(root);
};
const projectKeys = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
  id: `project${n}`,
  label: n === 9 ? "Last Project Tab" : `Project Tab ${n}`,
  defaults: [`Alt+${n}`],
  run: () => goToProject(n),
}));
for (const a of [
  { id: "open", label: "Open Repository", defaults: ["Mod+O"], run: () => showProjectPicker() },
  { id: "refresh", label: "Refresh", defaults: ["Mod+R", "F5"], run: () => void refresh() },
  { id: "fetch", label: "Fetch", defaults: [], run: () => app.view && void fetchAll() },
  { id: "update", label: "Update Branch", defaults: ["Mod+T"], run: () => app.view && void updateBranch() },
  { id: "push", label: "Push", defaults: ["Mod+Shift+K"], run: () => app.view && void pushBranch() },
  { id: "newBranch", label: "New Branch", defaults: ["Mod+B"], run: () => app.view && void newBranchHere() },
  { id: "undo", label: "Undo", defaults: ["Mod+Z"], run: () => app.view && void undoLast(), when: (t: HTMLElement) => !typing(t) },
  {
    id: "filter",
    label: "Find",
    hint: "Find in the open file, or in the log filter.",
    defaults: ["Mod+F"],
    // A file that shows in the center panel, or a diff that has the focus, gets its find widget.
    run: (t: HTMLElement) => {
      const view = diffViewAt(t) ?? (fileHost.hidden ? undefined : diffViewAt(fileHost.querySelector(".diff")));
      if (view) return view.find();
      filterBar.text.focus();
      filterBar.text.select();
    },
    when: (t: HTMLElement) => !t.closest(".monaco-editor"),
  },
  { id: "goToFile", label: "Go to File", hint: "Double Shift also opens it.", defaults: ["Mod+Shift+O"], run: () => void showFileFinder() },
  { id: "files", label: "Files Tab", defaults: ["Mod+Shift+E"], run: () => { showLeftTab("files"); filesPanel.focus(); } },
  {
    id: "branches",
    label: "Branches Tab",
    defaults: ["Mod+1"],
    // A second press stays on the tab. View › Sidebar hides the left panel.
    run: () => showLeftTab("branches"),
  },
  {
    id: "commit",
    label: "Changes Tab",
    hint: "Shows the Changes tab and puts the focus in the commit message.",
    defaults: ["Mod+2", "Mod+K"],
    run: () => {
      showLeftTab("commit");
      commitPanel.focusMessage();
    },
  },
  { id: "worktrees", label: "Worktrees Tab", defaults: ["Mod+3"], run: () => { showLeftTab("worktrees"); worktreePanel.focus(); } },
  { id: "stash", label: "Stash Tab", defaults: ["Mod+4"], run: () => showLeftTab("stash") },
  { id: "reviews", label: "Reviews Tab", defaults: ["Mod+5"], run: () => showLeftTab("reviews") },
  {
    id: "submodules",
    label: "Submodules",
    defaults: ["Mod+6"],
    run: () => {
      if (submodulePanel.el.hidden) return;
      showLeftTab("commit");
      submodulePanel.focus();
    },
  },
  { id: "diffPanel", label: "Toggle Diff Panel", defaults: [], run: () => toggleDiff() },
  { id: "hideDiff", label: "Hide Diff Panel", defaults: ["Escape"], run: () => toggleDiff(false), when: (t: HTMLElement) => !typing(t) && diffShown() },
  {
    id: "closeProject",
    label: "Close Tab",
    hint: "Closes the open file, or else the project tab.",
    defaults: ["Mod+W"],
    // An open file of the center panel closes first. Without one, the project tab closes.
    run: () => {
      if (!centerHooks.closeFile()) void closeActiveTab();
    },
  },
  { id: "switchProject", label: "Switch Project", defaults: ["Alt+`"], run: () => switchProject(1) },
  { id: "switchProjectBack", label: "Switch Project (back)", defaults: ["Alt+Shift+`"], run: () => switchProject(-1) },
  { id: "switchWindow", label: "Switch Window", defaults: ["Mod+`"], run: () => void cycleWindow(1) },
  { id: "switchWindowBack", label: "Switch Window (back)", defaults: ["Mod+Shift+`"], run: () => void cycleWindow(-1) },
  ...projectKeys,
  { id: "openInEditor", label: "Open in Editor", defaults: ["F4"], run: (t: HTMLElement) => app.view && openInEditorHere(t) },
  {
    id: "openProjectInEditor",
    label: "Open in IDE",
    defaults: ["Mod+E", "Shift+F4"],
    run: (t: HTMLElement) => app.view && openProjectInEditor(t),
  },
  { id: "openInTerminal", label: "Open in Terminal", defaults: ["Alt+F12"], run: () => app.view && openInTerminal() },
  { id: "localHistory", label: "Local History", defaults: [], run: () => app.view && showLocalHistory("") },
  { id: "nextTab", label: "Next Tab", defaults: ["Mod+PageDown"], run: () => nextTab(1) },
  { id: "previousTab", label: "Previous Tab", defaults: ["Mod+PageUp"], run: () => nextTab(-1) },
  { id: "nextChange", label: "Next Change", defaults: ["F7"], run: () => diff.goToDiff("next") },
  { id: "previousChange", label: "Previous Change", defaults: ["Shift+F7"], run: () => diff.goToDiff("previous") },
  { id: "nextFile", label: "Next File", defaults: ["Alt+ArrowDown"], run: () => (app.diffSource === "local" ? commitPanel.move(1) : changes.move(1)) },
  { id: "previousFile", label: "Previous File", defaults: ["Alt+ArrowUp"], run: () => (app.diffSource === "local" ? commitPanel.move(-1) : changes.move(-1)) },
  {
    id: "copyHash",
    label: "Copy",
    hint: "Copies the revision number, the path or the name of the selection.",
    defaults: ["Mod+C"],
    run: (t: HTMLElement) => void copyText(itemCopyText(t)),
    // A text selection and a text field keep the key: the browser copies the text.
    when: (t: HTMLElement) => !!itemCopyText(t),
  },
  { id: "navigateBack", label: "Back", defaults: isMac ? ["Mod+[", "Mod+Alt+ArrowLeft"] : ["Mod+Alt+ArrowLeft"], run: () => void navigate(-1) },
  { id: "navigateForward", label: "Forward", defaults: isMac ? ["Mod+]", "Mod+Alt+ArrowRight"] : ["Mod+Alt+ArrowRight"], run: () => void navigate(1) },
  { id: "zoomIn", label: "Zoom In", defaults: ["Mod+=", "Mod+Shift+="], run: () => zoomBy(1) },
  { id: "zoomOut", label: "Zoom Out", defaults: ["Mod+-"], run: () => zoomBy(-1) },
  { id: "zoomReset", label: "Actual Size", defaults: ["Mod+0"], run: () => resetZoom() },
  { id: "settings", label: "Settings", defaults: [isMac ? "Mod+Comma" : "Mod+Alt+S"], run: () => void openSettings() },
] as KeyAction[]) keymap.add(a);

// Mod+C in the log copies the revision numbers of the selected commits.
copySource(log.el, () => app.selected.map((s) => s.oid).join(" "));

/** The dialogs and windows that were open when the key came. A window can close on the key (Esc) before
 * the handler below runs; the key still belongs to that window then. The capture phase of the window
 * comes before all other handlers. */
let openAtKey = { dialog: false, window: false };
window.addEventListener("keydown", () => (openAtKey = { dialog: !!document.querySelector(".overlay"), window: !!document.querySelector(".merge-overlay") }), true);

/** The actions whose keys work in a window such as Compare or Review. */
const inWindow = (id: string) => id === "copyHash" || id === "openInEditor" || id === "openProjectInEditor" || id.startsWith("zoom") || id.startsWith("navigate");

/** The key of an action works at this element now: the same rules as the key handler below. */
export function keyWorksAt(id: string, target: HTMLElement): boolean {
  const a = keymap.actions.find((x) => x.id === id);
  if (!a || target.closest(".overlay")) return false;
  if (target.closest(".merge-overlay") && !inWindow(id)) return false;
  return !a.when || a.when(target);
}

window.addEventListener("keydown", (e) => {
  // An open dialog handles its own keys. A window, such as Compare or Review, takes the keys of the editor only.
  if (openAtKey.dialog || document.querySelector(".overlay")) return;
  // The zoom keys work in every window, as in a browser.
  if (keymap.handle(e, (a) => a.id.startsWith("zoom") || a.id.startsWith("navigate"))) return;
  if (openAtKey.window || document.querySelector(".merge-overlay")) return void keymap.handle(e, (a) => inWindow(a.id));
  keymap.handle(e);
});

/** Back and Forward, from a key or a mouse button. The status bar names the place. */
async function navigate(step: -1 | 1) {
  const label = await (step < 0 ? back() : forward());
  if (label) statusActivity.textContent = `${step < 0 ? "Back" : "Forward"}: ${label}`;
}

// The Back and Forward buttons of a mouse (buttons 3 and 4). A dialog keeps them; the browser does not
// leave the page.
for (const type of ["mousedown", "mouseup", "auxclick"] as const) {
  window.addEventListener(type, (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (type !== "mouseup" || document.querySelector(".overlay")) return;
    void navigate(e.button === 3 ? -1 : 1);
  });
}
