// The repositories of each app window. A repository shows in one window only, and a tab closes its
// repository in the backend only when no other window shows it.

import { api, focusWindow, windowLabel } from "./api";
import { toast } from "./notify";
import { settings, soloWindow } from "./settings";

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

// Each window writes the repositories of its tabs here.
const WINDOWS_KEY = "gittor.windows";
const windowId = windowLabel() ?? Math.random().toString(36).slice(2);

/** The repositories of each window, their projects, and when the window wrote them last. */
type WindowRoots = Record<string, { roots: string[]; projects?: string[]; at: number }>;

/** The project of each repository: the folder of its main repository. repo.ts fills it. */
export const projectOf = new Map<string, string>();

/** A window writes its entry every few seconds. An older entry belongs to a window that closed without
 * `beforeunload`. */
const ALIVE_MS = 10_000;

function windowRoots(): WindowRoots {
  try {
    return JSON.parse(localStorage.getItem(WINDOWS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function publishRoots(roots: string[] | null) {
  const all = windowRoots();
  if (roots) all[windowId] = { roots, projects: roots.map((r) => projectOf.get(r) ?? r), at: Date.now() };
  else delete all[windowId];
  try {
    localStorage.setItem(WINDOWS_KEY, JSON.stringify(all));
  } catch {}
}
setInterval(() => publishRoots(settings.tabs), 3000);

/** The other window that shows a repository, or undefined. */
const ownerElsewhere = (root: string) =>
  Object.entries(windowRoots()).find(([id, w]) => id !== windowId && Date.now() - (w.at ?? 0) < ALIVE_MS && w.roots?.includes(root))?.[0];
export const shownElsewhere = (root: string) => ownerElsewhere(root) !== undefined;

/** The other window that shows a repository of a project, or undefined. */
export const windowOfProject = (project: string) =>
  Object.entries(windowRoots()).find(([id, w]) => id !== windowId && Date.now() - (w.at ?? 0) < ALIVE_MS && (w.projects ?? w.roots ?? []).includes(project))?.[0];

// Window per project: a window asks the window of a project to open a repository of that project.
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("gittor.windows") : null;
let onOpenRequest: (path: string) => void = () => {};
channel?.addEventListener("message", (e: MessageEvent<{ to: string; open: string }>) => {
  if (e.data?.to === windowId && typeof e.data.open === "string") onOpenRequest(e.data.open);
});
/** Asks another window to open a repository in a tab. */
export const askToOpen = (window: string, path: string) => channel?.postMessage({ to: window, open: path });
/** Sets what this window does when another window asks it to open a repository. */
export const handleOpenRequests = (fn: (path: string) => void) => (onOpenRequest = fn);

/** A repository shows in one window only. When another window shows it, that window comes to the front
 * and this function returns true. */
export async function inOtherWindow(path: string): Promise<boolean> {
  const root = (await api.repoInfo(path).catch(() => null))?.root ?? path;
  const owner = ownerElsewhere(root);
  if (owner === undefined) return false;
  try {
    await focusWindow(owner);
  } catch {
    // The window is gone: its entry is old.
    return false;
  }
  toast(`${baseName(root)} is open in another window.`, "info");
  return true;
}

/** Starts the list of windows again. The main window calls it at the start of the app. */
export function resetWindowRoots() {
  try {
    localStorage.removeItem(WINDOWS_KEY);
  } catch {}
}

// A window that closes gives its repositories free. A solo window closes those that no other window shows.
window.addEventListener("beforeunload", () => {
  const roots = settings.tabs.filter((r) => !shownElsewhere(r));
  publishRoots(null);
  if (soloWindow) for (const r of roots) void api.close(r).catch(() => {});
});
