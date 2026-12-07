// Per-user preferences, kept in localStorage. Every access is guarded: storage can be unavailable.

import { trimRecent } from "./recent-groups";

export type Theme = "system" | "light" | "dark" | "plasma" | "ember";

export interface Settings {
  intelliSort: boolean;
  /** Show branches with a prefix in folders. */
  groupBranchesByPrefix: boolean;
  /** Glob patterns of protected branch names, separated by spaces. */
  protectedBranches: string;
  /** The Date column shows the commit time, not the author time. */
  commitTimestamp: boolean;
  showLongEdges: boolean;
  collapseLinear: boolean;
  theme: Theme;
  showAuthor: boolean;
  showDate: boolean;
  showHash: boolean;
  showSidebar: boolean;
  leftTab: "branches" | "commit" | "stash" | "reviews" | "files" | "worktrees";
  updateMode: "merge" | "rebase";
  autoRefresh: boolean;
  changesAsTree: boolean;
  /** The file list of a review is a tree of folders. */
  reviewAsTree: boolean;
  /** The Changes tab groups the files of a changelist by folder. */
  localChangesAsTree: boolean;
  /** The Submodules section of the Changes tab shows its header only. */
  submodulesCollapsed: boolean;
  sideBySide: boolean;
  /** A Markdown file shows rendered in the diff panel, not as source. */
  markdownPreview: boolean;
  ignoreWhitespace: boolean;
  collapseUnchanged: boolean;
  sidebarWidth: number;
  rightWidth: number;
  diffRatio: number;
  /** The diff panel below the log is shown. Its size (diffRatio) stays while it is hidden. */
  showDiff: boolean;
  /** The zoom of the window: 1 is 100%. */
  zoom: number;
  /** The height of the commit lists of the Compare and Review windows, in pixels. */
  compareCommitsHeight: number;
  /** The width of the left column of the compare window. */
  compareSideWidth: number;
  compareAsTree: boolean;
  reviewCommitsHeight: number;
  detailsRatio: number;
  /** The height (px) of the commit details under the log, in the medium and narrow layouts. */
  logDetailsHeight: number;
  /** The largest width of the graph column, in pixels. The subject covers the rest of the graph. 0 shows all of the graph. */
  graphWidth: number;
  authorWidth: number;
  dateWidth: number;
  recent: string[];
  /** The main repository of each recent path: "" for a main repository, the main repository for a linked
   * worktree. The Open menu and the welcome screen put the recent paths in groups by it. */
  recentProjects: Record<string, string>;
  /** The git program; empty means git from PATH. */
  gitPath: string;
  /** The command of Open in Editor, with {file}, {line} and {column}. Empty uses the default app. The
   * backend keeps it; this is a copy for the dialog. */
  editor: string;
  /** The command of Open in Terminal, with {dir}. Empty uses the terminal app of the system. The backend
   * keeps it; this is a copy for the dialog. */
  terminal: string;
  /** The folder of the last clone, for the next Clone Repository. */
  cloneDir: string;
  /** Fetch all remotes of the active repository every this many minutes; 0 turns it off. */
  autoFetchMinutes: number;
  /** Check for a new version of the app at the start and every few hours. */
  autoCheckUpdates: boolean;
  /** After a click on a button that has a shortcut, show the shortcut next to the mouse. */
  keyHints: boolean;
  /** Each project opens in its own window: the worktrees of a project share its window. */
  windowPerProject: boolean;
  diffFontSize: number;
  /** Empty means the default monospace font. */
  diffFontFamily: string;
  /** Local History keeps versions this many days, and at most this many MB. */
  historyDays: number;
  historyMaxMb: number;
  /** Favorite branches and tags by repository root, as full ref names. A repository without an entry has
   * main and master as favorites. */
  favorites: Record<string, string[]>;
  /** A local branch without a commit for this many days shows in the Stale group; 0 turns it off. */
  staleDays: number;
  /** Favorite worktrees by the path of the main worktree, as paths. */
  favoriteWorktrees: Record<string, string[]>;
  /** The last commit messages, newest first. */
  messageHistory: string[];
  /** Add "Signed-off-by" to commits. */
  signOff: boolean;
  /** Commit message checks: the longest subject and body line; 0 turns a check off. */
  subjectLimit: number;
  bodyLimit: number;
  /** Check for a blank line between the subject and the body. */
  blankAfterSubject: boolean;
  /** The keys of the actions that the user changed, by action id. */
  keymap: Record<string, string[]>;
  /** The repositories open in tabs, and the active one. They open again at the next start. */
  tabs: string[];
  activeTab: string | null;
}

const DEFAULTS: Settings = {
  intelliSort: true,
  groupBranchesByPrefix: false,
  protectedBranches: "main master",
  commitTimestamp: false,
  showLongEdges: false,
  collapseLinear: false,
  theme: "system",
  showAuthor: true,
  showDate: true,
  showHash: true,
  showSidebar: true,
  leftTab: "branches",
  updateMode: "merge",
  autoRefresh: true,
  changesAsTree: true,
  reviewAsTree: true,
  localChangesAsTree: true,
  submodulesCollapsed: false,
  sideBySide: true,
  markdownPreview: true,
  ignoreWhitespace: false,
  collapseUnchanged: false,
  sidebarWidth: 280,
  rightWidth: 360,
  diffRatio: 0.42,
  showDiff: true,
  zoom: 1,
  compareCommitsHeight: 300,
  compareSideWidth: 460,
  compareAsTree: true,
  reviewCommitsHeight: 180,
  detailsRatio: 0.55,
  logDetailsHeight: 220,
  graphWidth: 0,
  authorWidth: 150,
  dateWidth: 125,
  recent: [],
  recentProjects: {},
  tabs: [],
  activeTab: null,
  gitPath: "",
  editor: "",
  terminal: "",
  cloneDir: "",
  autoFetchMinutes: 0,
  autoCheckUpdates: true,
  keyHints: true,
  windowPerProject: false,
  diffFontSize: 12,
  diffFontFamily: "",
  historyDays: 5,
  historyMaxMb: 200,
  keymap: {},
  favorites: {},
  favoriteWorktrees: {},
  staleDays: 30,
  messageHistory: [],
  signOff: false,
  subjectLimit: 72,
  bodyLimit: 72,
  blankAfterSubject: true,
};

const KEY = "gittor.settings.v1";

/** The storage had no settings at the start: a new install, or a new app such as Gittor Dev. */
export const firstStart = (() => {
  try {
    return localStorage.getItem(KEY) === null;
  } catch {
    return false;
  }
})();

/**
 * Called with the saved settings, after `startSettingsCopy`. The app keeps a copy of them in the settings
 * folder of the backend, so another app (Gittor Dev) can start with them.
 */
let copyHook: ((text: string) => void) | null = null;

/** Starts the copy of the settings. */
export function startSettingsCopy(hook: (text: string) => void) {
  copyHook = hook;
  hook(localStorage.getItem(KEY) ?? JSON.stringify(settings));
}

/** Puts settings from the copy into the storage. The settings take effect after a reload. */
export function restoreSettings(text: string) {
  localStorage.setItem(KEY, text);
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s: Settings = { ...DEFAULTS, ...JSON.parse(raw) };
      // The Submodules tab is now a section of the Changes tab.
      if ((s.leftTab as string) === "submodules") s.leftTab = "commit";
      return s;
    }
  } catch {}
  return { ...DEFAULTS };
}

/** Data that the app gives to a window that it opens for one repository. */
declare global {
  interface Window {
    __GITTOR_WINDOW__?: { repo: string };
  }
}

/** A window for one repository, for example a submodule. It does not keep the tabs of the session. */
export const soloWindow = !!window.__GITTOR_WINDOW__ || new URLSearchParams(location.search).has("solo");

/** The settings that each window has for itself. */
const PER_WINDOW = ["tabs", "activeTab"] as const;

function stored(): Partial<Settings> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

export const settings: Settings = load();
if (soloWindow) {
  settings.tabs = [];
  settings.activeTab = null;
}

export function save() {
  try {
    // A solo window keeps the tabs of the session as they are in the storage.
    const out = soloWindow ? { ...settings, ...Object.fromEntries(PER_WINDOW.map((k) => [k, stored()[k] ?? DEFAULTS[k]])) } : settings;
    const text = JSON.stringify(out);
    localStorage.setItem(KEY, text);
    copyHook?.(text);
  } catch {}
}

// Another window saved the settings: take its values, except the tabs of this window.
window.addEventListener("storage", (e) => {
  if (e.key !== KEY || !e.newValue) return;
  try {
    const next = { ...DEFAULTS, ...JSON.parse(e.newValue) } as Settings;
    for (const k of PER_WINDOW) (next as unknown as Record<string, unknown>)[k] = settings[k];
    Object.assign(settings, next);
  } catch {}
});

/** Puts a path at the top of the recent list. `main` is its main repository ("" for a main repository),
 * when it is known. */
export function addRecent(path: string, main?: string | null) {
  if (main !== undefined) settings.recentProjects = { ...settings.recentProjects, [path]: main ?? "" };
  setRecent([path, ...settings.recent.filter((p) => p !== path)]);
}

/** Records the main repository of a recent path. */
export function setRecentProject(path: string, main: string | null) {
  if (!settings.recent.includes(path) || settings.recentProjects[path] === (main ?? "")) return;
  settings.recentProjects = { ...settings.recentProjects, [path]: main ?? "" };
  setRecent(settings.recent);
}

export function removeRecent(...paths: string[]) {
  setRecent(settings.recent.filter((p) => !paths.includes(p)));
}

function setRecent(recent: string[]) {
  settings.recent = trimRecent(recent, settings.recentProjects);
  settings.recentProjects = Object.fromEntries(Object.entries(settings.recentProjects).filter(([p]) => settings.recent.includes(p)));
  save();
}
