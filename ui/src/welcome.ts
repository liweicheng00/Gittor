// The welcome screen. Mod+O shows it over an open repository too, to choose another project.

import { h, icon } from "./dom";
import { askForRepo, cloneRepo, openRepo } from "./repo";
import { learnRecentProjects, recentRows } from "./recent";
import { removeRecent } from "./settings";
import { settingsBtn, statusBar, toolbar, welcome, workspace } from "./shell";
import { app } from "./state";

/** Shows the workspace of a repository, or the welcome screen. The toolbar and the status bar are for a
 * repository: the welcome screen has none. */
export function showWorkspace(show: boolean) {
  workspace.hidden = !show;
  welcome.hidden = show;
  toolbar.hidden = !show;
  statusBar.hidden = !show;
  if (!show) renderWelcome();
}

/** Mod+O: the welcome screen with the recent projects. Without an open repository, the page shows
 * already: then the folder picker of the system opens. */
export function showProjectPicker() {
  if (!app.view || !welcome.hidden) return void askForRepo();
  showWorkspace(false);
  welcome.querySelector<HTMLElement>(".recent-item")?.focus();
}

/** The page shows over an open repository: Back or Escape shows that repository again. */
const overRepo = () => !welcome.hidden && !!app.view;
const back = () => showWorkspace(true);

// The keys of the page: the arrows move between the recent projects, Enter opens one, Escape goes back.
welcome.addEventListener("keydown", (e) => {
  const items = [...welcome.querySelectorAll<HTMLElement>(".recent-item")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = at < 0 ? 0 : Math.max(0, Math.min(items.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
    items[next]?.focus();
  } else if (e.key === "Enter" && at >= 0) {
    e.preventDefault();
    items[at].click();
  }
});
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Escape" || !overRepo() || document.querySelector(".overlay")) return;
    e.preventDefault();
    e.stopPropagation();
    back();
  },
  true,
);

function renderWelcome() {
  void learnRecentProjects().then((changed) => changed && !welcome.hidden && renderWelcome());
  const open = h("button", { class: "primary big" }, "Open Repository…");
  open.addEventListener("click", () => void askForRepo());
  const clone = h("button", { class: "big" }, "Clone Repository…");
  clone.addEventListener("click", () => void cloneRepo());
  // The toolbar does not show here: this link opens Settings, for example for the git program.
  const settingsLink = h("button", { class: "welcome-settings", "data-key-action": "settings" }, icon("settings"), "Settings…");
  // Over an open repository: a way back to it.
  const name = app.view?.root.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const backBtn = app.view ? h("button", { class: "welcome-back", title: "Back (Escape)" }, icon("back"), `Back to ${name}`) : "";
  if (backBtn) backBtn.addEventListener("click", back);
  settingsLink.addEventListener("click", () => settingsBtn.click());
  const recentList = h("div", { class: "recent" });
  const rows = recentRows();
  for (const r of rows) {
    const item = h(
      "div",
      { class: "recent-item" + (r.project ? " worktree" : "") + (r.path === app.view?.root ? " current" : ""), tabIndex: 0, title: r.project ? `Worktree of ${r.project}\n${r.path}` : r.path },
      r.project ? icon("worktree", "recent-icon") : "",
      h("span", { class: "recent-name" }, r.name),
      h("span", { class: "recent-path" }, r.path),
    );
    const remove = h("button", { class: "icon-button", title: r.project ? "Remove from the list" : "Remove the project and its worktrees from the list" }, icon("close"));
    remove.addEventListener("click", (e) => {
      e.stopPropagation();
      removeRecent(...(r.project ? [r.path] : rows.filter((o) => o.path === r.path || o.project === r.path).map((o) => o.path)));
      renderWelcome();
    });
    item.append(remove);
    // The repository that shows already: the page goes back to it.
    item.addEventListener("click", () => (r.path === app.view?.root ? back() : void openRepo(r.path)));
    recentList.append(item);
  }
  welcome.replaceChildren(
    backBtn,
    h(
      "div",
      { class: "welcome-card" },
      h("div", { class: "welcome-logo" }, h("span", { class: "dot a" }), h("span", { class: "dot b" }), h("span", { class: "dot c" })),
      h("h1", {}, "Gittor"),
      h("p", { class: "muted-inline" }, "A light git log viewer with the commit graph of IntelliJ."),
      h("div", { class: "welcome-actions" }, open, clone),
      settingsLink,
      rows.length ? h("div", { class: "recent-title" }, "Recent repositories") : "",
      recentList,
    ),
  );
}
