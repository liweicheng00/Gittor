// The Worktrees tab: the star of a card adds the worktree to the favorites of the repository. The details
// of the cards load only while the tab shows, because git reads the status of each worktree.

import { api } from "./api";
import { toggleWorktreeFavorite } from "./repo";
import { settings } from "./settings";
import { leftTabHooks, worktreePanel } from "./shell";

worktreePanel.onToggleFavorite = (w) => toggleWorktreeFavorite(w.path);

const shows = () => settings.leftTab === "worktrees" && settings.showSidebar;
let stale = true;
let loading = false;

/** One load at a time. A change during a load starts one more after it. */
async function loadDetails() {
  stale = true;
  if (loading) return;
  loading = true;
  while (stale && shows()) {
    stale = false;
    const details = await api.worktreeDetails().catch(() => null);
    if (details && !stale) worktreePanel.setDetails(details);
  }
  loading = false;
}

worktreePanel.onStale = () => void loadDetails();
leftTabHooks.worktrees = () => void loadDetails();
// The watcher does not see the files of the other worktrees, so the way back to the window loads them.
window.addEventListener("focus", () => void loadDetails());
