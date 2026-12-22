// Calls a backend command: through Tauri inside the app, or through the dev server in a browser.

// The types of the command results come from the Rust types (ts-rs); see crates/*/src. The request
// types (RevSpec, LogFilter, ViewSettings, Op, ChangeListOp) stay here, because the front end builds them
// and many of their fields have defaults.
import type { Action } from "./bindings/Action";
import type { BackendSettings } from "./bindings/BackendSettings";
import type { MermaidSvg } from "./bindings/MermaidSvg";
import type { Event as BackendEvent } from "./bindings/Event";
import type { ErrorKind } from "./bindings/ErrorKind";
import type { Blame } from "./bindings/Blame";
import type { BranchInfo } from "./bindings/BranchInfo";
import type { ChangeListView } from "./bindings/ChangeListView";
import type { CommitInfo } from "./bindings/CommitInfo";
import type { El } from "./bindings/El";
import type { FileContent } from "./bindings/FileContent";
import type { HistoryEntry } from "./bindings/HistoryEntry";
import type { Hunk } from "./bindings/Hunk";
import type { LocalChanges } from "./bindings/LocalChanges";
import type { MergeSides } from "./bindings/MergeSides";
import type { MergedBranches } from "./bindings/MergedBranches";
import type { FinishMode } from "./bindings/FinishMode";
import type { ReviewComment } from "./bindings/ReviewComment";
import type { LocalNote } from "./bindings/LocalNote";
import type { CommandPreview } from "./bindings/CommandPreview";
import type { ReviewDetail } from "./bindings/ReviewDetail";
import type { ReviewFile } from "./bindings/ReviewFile";
import type { ReviewSummary } from "./bindings/ReviewSummary";
import type { TagInfo } from "./bindings/TagInfo";
import type { OpOutcome } from "./bindings/OpOutcome";
import type { OpResult } from "./bindings/OpResult";
import type { OutgoingCommit } from "./bindings/OutgoingCommit";
import type { PlanEntry } from "./bindings/PlanEntry";
import type { Prompt } from "./bindings/Prompt";
import type { PushInfo } from "./bindings/PushInfo";
import type { RecentBranch } from "./bindings/RecentBranch";
import type { RefLabel } from "./bindings/RefLabel";
import type { RemoteInfo } from "./bindings/RemoteInfo";
import type { RepoState } from "./bindings/RepoState";
import type { Revision } from "./bindings/Revision";
import type { RewriteRange } from "./bindings/RewriteRange";
import type { RewriteCheck } from "./bindings/RewriteCheck";
import type { StepCheck } from "./bindings/StepCheck";
import type { ConflictFile } from "./bindings/ConflictFile";
import type { Row } from "./bindings/Row";
import type { Stash } from "./bindings/Stash";
import type { StashDetail } from "./bindings/StashDetail";
import type { Submodule } from "./bindings/Submodule";
import type { SubmoduleBranch } from "./bindings/SubmoduleBranch";
import type { SubmoduleRange } from "./bindings/SubmoduleRange";
import type { UndoAction } from "./bindings/UndoAction";
import type { ViewResult } from "./bindings/ViewResult";
import type { Worktree } from "./bindings/Worktree";
import type { WorktreeBlockers } from "./bindings/WorktreeBlockers";
import type { WorktreeDetails } from "./bindings/WorktreeDetails";
import type { GlobalIgnore } from "./bindings/GlobalIgnore";
import type { RepoInfo } from "./bindings/RepoInfo";
import type { IgnoreMatch } from "./bindings/IgnoreMatch";
import type { Change as ChangeResult } from "./bindings/Change";
export type {
  Action,
  BackendEvent,
  ErrorKind,
  BackendSettings,
  Blame,
  BranchInfo,
  ChangeListView,
  CommitInfo,
  El,
  FileContent,
  HistoryEntry,
  Hunk,
  LocalChanges,
  MergeSides,
  MergedBranches,
  MermaidSvg,
  WorktreeBlockers,
  WorktreeDetails,
  GlobalIgnore,
  RepoInfo,
  IgnoreMatch,
  FinishMode,
  ReviewComment,
  LocalNote,
  CommandPreview,
  ReviewDetail,
  ReviewFile,
  ReviewSummary,
  TagInfo,
  OpOutcome,
  OpResult,
  OutgoingCommit,
  PlanEntry,
  Prompt,
  PushInfo,
  RecentBranch,
  RefLabel,
  RemoteInfo,
  RepoState,
  Revision,
  RewriteRange,
  RewriteCheck,
  StepCheck,
  ConflictFile,
  Row,
  Stash,
  StashDetail,
  Submodule,
  SubmoduleBranch,
  SubmoduleRange,
  UndoAction,
  ViewResult,
  Worktree,
};
export type LocalRevision = Revision;
export type AskpassPrompt = Prompt;
export type PlanAction = Action;
/** A changed file. `rightRev` is client side only: a right revision that differs from the compared one. */
export type Change = ChangeResult & { rightRev?: RevSpec };

export type RevSpec = { commit: string } | { parentOf: string } | "worktree";

/** The options of the Merge dialog. */
export interface MergeOptions {
  noFf: boolean;
  ffOnly: boolean;
  squash: boolean;
  noCommit: boolean;
  allowUnrelated: boolean;
  message: string;
}

/** The options of the Rebase dialog. `from` moves only the commits after it (git rebase --onto). */
export interface RebaseOptions {
  from: string;
  updateRefs: boolean;
  rebaseMerges: boolean;
  keepEmpty: boolean;
  autosquash: boolean;
}

export interface LogFilter {
  branches: string[];
  /** Branches that the log hides. The history that they share with other branches stays. */
  hidden?: string[];
  author: string;
  text: string;
  path: string;
  since: string;
  /** The text is a regular expression. */
  regex?: boolean;
  matchCase?: boolean;
  noMerges?: boolean;
}

export const inTauri = "__TAURI_INTERNALS__" in window;

/** The repository of the active tab. Each command names it, so an answer that arrives after a tab
 * switch still belongs to the tab that asked. */
let repoRoot: string | null = null;

export function setRepoRoot(root: string | null) {
  repoRoot = root;
}

/** The commands that have not answered yet, for each repository. A close waits for them. */
const pending = new Map<string, Set<Promise<unknown>>>();

async function call<T>(cmd: string, args?: unknown): Promise<T> {
  if (repoRoot && (args === undefined || (typeof args === "object" && args !== null && !Array.isArray(args)))) {
    args = { root: repoRoot, ...(args as object | undefined) };
  }
  // A command that does not answer leaves a part of the window empty; the warning names it.
  const slow = setTimeout(() => console.error(`The command ${cmd} has not answered after 10 s`), 10000);
  const root = (args as { root?: unknown } | undefined)?.root;
  const answer = callNow<T>(cmd, args);
  const set = typeof root === "string" ? (pending.get(root) ?? pending.set(root, new Set()).get(root)!) : null;
  set?.add(answer);
  try {
    return await answer;
  } finally {
    clearTimeout(slow);
    set?.delete(answer);
  }
}

/** Waits until the commands for a repository have answered, 5 s at most. An answer can start a
 * new command (a selection loads its diff), so it waits again until none is left. */
async function settled(root: string) {
  const end = Date.now() + 5000;
  for (let set = pending.get(root); set?.size && Date.now() < end; set = pending.get(root)) await Promise.allSettled([...set]);
  pending.delete(root);
}

/** A failed command, with the kind of the failure from the backend. */
export class ApiError extends Error {
  constructor(message: string, readonly kind: ErrorKind) {
    super(message);
  }
}

/** What the user can do after a failure of this kind, or "" when the message says enough. */
export function errorHint(kind: ErrorKind | undefined): string {
  switch (kind) {
    case "auth":
      return "Check the user name and the password or token, or the SSH key of this remote.";
    case "network":
      return "Check the network connection and the URL of the remote.";
    case "locked":
      return "Another git program uses the repository. When it has ended, delete the .lock file that the message names.";
    default:
      return "";
  }
}

async function callNow<T>(cmd: string, args?: unknown): Promise<T> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      return await invoke<T>("call", { cmd, body: args ?? {} });
    } catch (e) {
      const f = e as { error?: string; kind?: ErrorKind };
      throw new ApiError(f.error ?? String(e), f.kind ?? "other");
    }
  }
  const res = await fetch(`/api/${cmd}`, { method: "POST", body: JSON.stringify(args ?? {}) });
  const body = await res.json();
  if (!res.ok) throw new ApiError(body.error ?? res.statusText, body.kind ?? "other");
  return body as T;
}

export interface ViewSettings {
  intelliSort: boolean;
  showLongEdges: boolean;
  collapseLinear: boolean;
  filter: LogFilter;
}

export type Op =
  | { op: "checkout"; target: string; kind: "local" | "remote" | "commit" }
  | { op: "createBranch"; name: string; at: string; checkout: boolean }
  | { op: "createTag"; name: string; at: string; message: string }
  | { op: "renameBranch"; from: string; to: string }
  | { op: "deleteBranch"; name: string; force: boolean }
  | { op: "deleteTag"; name: string }
  | { op: "merge"; rev: string; options?: MergeOptions }
  | { op: "rebase"; onto: string; options?: RebaseOptions }
  | { op: "fastForward"; branches: string[] }
  | { op: "checkoutRebase"; branch: string; onto: string }
  | { op: "rewriteFiles"; oid: string; paths: string[]; extract?: string }
  | { op: "cherryPick"; oids: string[] }
  | { op: "cherryPickNoCommit"; oids: string[] }
  | { op: "revert"; oids: string[] }
  | { op: "reset"; to: string; mode: "soft" | "mixed" | "hard" | "keep" }
  | { op: "continue" }
  | { op: "abort" }
  | { op: "markResolved"; paths: string[] }
  | { op: "rewrite"; base: string; plan: PlanEntry[]; what: string; expectedHead?: string; stopAtConflict?: boolean }
  | { op: "undo"; actions: UndoAction[] }
  | { op: "checkoutSubmoduleBranch"; path: string; branch: string; remote: boolean }
  | { op: "updateSubmodules"; paths: string[] }
  | { op: "addRemote"; name: string; url: string }
  | { op: "removeRemote"; name: string }
  | { op: "renameRemote"; from: string; to: string }
  | { op: "setRemoteUrl"; name: string; url: string; pushUrl: string }
  | { op: "fetchRemote"; name: string }
  | { op: "fetchBranch"; branch: string }
  | { op: "pushTag"; remote: string; tag: string }
  | { op: "deleteRemoteRef"; remote: string; name: string }
  | { op: "setUpstream"; branch: string; upstream: string | null }
  | { op: "deleteMerged"; upstreams: string[]; keep: string[]; expected: string[] }
  | { op: "deleteMergedInto"; target: string; names: string[] }
  | { op: "deleteRefs"; branches: string[]; tags: string[]; force: boolean }
  | { op: "pushAllTags"; remote: string }
  | { op: "finishReview"; branch: string; mode: FinishMode; message: string; deleteBranch: boolean }
  | { op: "rollbackHunks"; path: string; ids: string[] }
  | { op: "revertLocalHistory"; path: string; blob: string | null }
  | { op: "addWorktree"; path: string; branch: string; newBranch: boolean; at: string }
  | { op: "removeWorktree"; path: string; force: boolean; unlock?: boolean }
  | { op: "pruneWorktrees" }
  | { op: "commit"; paths: string[]; unversioned: string[]; partial?: { path: string; content: string }[]; hunks?: { path: string; ids: string[] }[]; message: string; amend: boolean; signOff?: boolean }
  | { op: "rollback"; paths: string[] }
  | { op: "addFiles"; paths: string[] }
  | { op: "untrackFiles"; paths: string[] }
  | { op: "deleteUnversioned"; paths: string[] }
  | { op: "push"; branch: string; remote: string; remoteBranch: string; force: boolean; setUpstream: boolean; tags: boolean; rev?: string }
  | { op: "update"; mode: "merge" | "rebase"; options?: { ffOnly: boolean; noFf: boolean } }
  | { op: "stashPush"; message: string; paths: string[]; includeUntracked: boolean; keepIndex: boolean }
  | { op: "stashApply"; index: number; pop: boolean; restoreIndex: boolean }
  | { op: "stashDrop"; index: number }
  | { op: "stashBranch"; index: number; branch: string }
  | { op: "resolveText"; path: string; text: string }
  | { op: "resolveSide"; paths: string[]; side: "ours" | "theirs" }
  | { op: "applyFileChanges"; from: string; to: string; paths: string[]; reverse: boolean }
  | { op: "getFromRevision"; rev: string; paths: string[] }
  | { op: "revertToRevision"; rev: string; paths: string[] }
  | { op: "writeFile"; path: string; text: string; expected: string };

export type ChangeListOp =
  | { op: "create"; name: string; comment?: string; paths?: string[] }
  | { op: "edit"; id: string; name: string; comment: string }
  | { op: "remove"; id: string }
  | { op: "move"; paths: string[]; to: string }
  | { op: "moveLines"; path: string; lines: number[]; to: string }
  | { op: "saveMessage"; id: string; message: string };

export const api = {
  open: (path: string, view: ViewSettings) => call<ViewResult>("open", { path, ...view }),
  /** Makes an open repository active, for a tab switch; opens it when it is not open. */
  activate: (path: string, view: ViewSettings) => call<ViewResult>("activate", { path, ...view }),
  close: async (path: string) => {
    // A command that arrives after the close fails, because the repository is no longer open.
    await settled(path);
    return call<null>("close", { path });
  },
  /** The version of a git program; it changes nothing. Empty means git from PATH. */
  gitVersion: (path: string) => call<string>("git_version", { path }),
  /** A linked worktree and its main repository, and the branch, for the tab of a repository. */
  repoInfo: (path: string) => call<RepoInfo | null>("repo_info", { path }),
  globalIgnore: () => call<GlobalIgnore>("global_ignore"),
  /** Writes the global ignore file. It fails when the file is no longer `expected`. */
  saveGlobalIgnore: (text: string, expected: string) => call<GlobalIgnore>("save_global_ignore", { text, expected }),
  /** The pattern that decides about a path of the active repository; null when no pattern matches. */
  checkIgnore: (path: string) => call<IgnoreMatch | null>("check_ignore", { path }),
  backendSettings: () => call<BackendSettings>("backend_settings"),
  /** The copy of the UI settings in the settings folder; null when there is none. */
  uiSettings: () => call<string | null>("ui_settings"),
  saveUiSettings: (text: string) => call<null>("save_ui_settings", { text }),
  /** Applies and saves the settings of the backend; returns the version of the git program. */
  setBackendSettings: (s: BackendSettings) => call<string>("set_backend_settings", s),
  favorites: () => call<string[] | null>("favorites"),
  setFavorites: (refs: string[]) => call<null>("set_favorites", { refs }),
  staleBranches: () => call<string[]>("stale_branches"),
  setStaleBranches: (refs: string[]) => call<null>("set_stale_branches", { refs }),
  setView: (view: ViewSettings) => call<ViewResult>("set_view", view),
  refresh: () => call<ViewResult>("refresh"),
  fetch: () => call<ViewResult>("fetch"),
  refs: () => call<BranchInfo[]>("refs"),
  rows: (start: number, end: number) => call<Row[]>("rows", { start, end }),
  commit: (oid: string) => call<CommitInfo>("commit", { oid }),
  find: (query: string) => call<{ oid: string | null; row: number | null; rowCount: number | null }>("find", { query }),
  collapse: (mode: "all" | "none" | "row" | "edge", row?: number, up?: number, down?: number) =>
    call<ViewResult>("collapse", { mode, row, up, down }),
  repoState: () => call<RepoState>("repo_state"),
  rewriteRange: (base: string) => call<RewriteRange>("rewrite_range", { oid: base }),
  rewriteCheck: (base: string, plan: PlanEntry[]) => call<RewriteCheck>("rewrite_check", { base, plan }),
  runOp: (op: Op) => call<OpOutcome>("run_op", op),
  worktrees: () => call<Worktree[]>("worktrees"),
  worktreeBlockers: (path: string) => call<WorktreeBlockers>("worktree_blockers", { path }),
  worktreeDetails: () => call<WorktreeDetails[]>("worktree_details"),
  recentBranches: () => call<RecentBranch[]>("recent_branches"),
  localChanges: () => call<LocalChanges>("local_changes"),
  changeListOp: (op: ChangeListOp) => call<LocalChanges>("changelist_op", op),
  headMessage: () => call<string>("head_message"),
  /** The commits whose parent is `oid`. */
  children: (oid: string) => call<string[]>("children", { oid }),
  /** The remote branches that contain a commit, as "origin/main". */
  remoteContaining: (oid: string) => call<string[]>("remote_containing", { oid }),
  /** The paths of all files of a commit. */
  treeFiles: (oid: string) => call<string[]>("tree_files", { oid }),
  /** The paths of the files of the working tree that git tracks or does not ignore. */
  /** The files and folders that git ignores: "" for the whole tree, or an ignored folder ("a/b/"). */
  ignoredFiles: (path: string) => call<string[]>("ignored_files", { path }),
  worktreeFiles: () => call<string[]>("worktree_files"),
  fileAt: (oid: string, path: string) => call<FileContent>("file_at", { oid, path }),
  askpassAnswer: (id: number, answer: string | null, remember: boolean) => call<null>("askpass_answer", { id, answer, remember }),
  watchState: () => call<{ repo: number; files: number } | null>("watch_state"),
  stashes: () => call<Stash[]>("stashes"),
  localHistory: (path: string) => call<LocalRevision[]>("local_history", { path }),
  localHistoryContent: (blob: string | null) => call<Omit<FileContent, "size">>("local_history_content", { blob }),
  submodules: () => call<Submodule[]>("submodules"),
  submoduleBranches: (path: string) => call<SubmoduleBranch[]>("submodule_branches", { path }),
  submoduleRange: (path: string) => call<SubmoduleRange>("submodule_range", { path }),
  remotes: () => call<RemoteInfo[]>("remotes"),
  commitTemplate: () => call<string | null>("commit_template"),
  fileHistory: (path: string) => call<HistoryEntry[]>("file_history", { path }),
  blame: (path: string, rev: RevSpec) => call<Blame>("blame", { path, rev }),
  mergeSides: (path: string) => call<MergeSides>("merge_sides", { path }),
  stashDetail: (index: number) => call<StashDetail>("stash_detail", { index }),
  pushInfo: (branch?: string) => call<PushInfo>("push_info", { branch: branch ?? null }),
  reviews: () => call<ReviewSummary[]>("reviews"),
  review: (branch: string) => call<ReviewDetail>("review", { branch }),
  reviewEdit: (edit: ReviewEdit) => call<null>("review_edit", edit),
  /** The notes on the local changes of a file; the notes of a file that changed are gone. */
  localNotes: (path: string) => call<LocalNote[]>("local_notes", { path }),
  localNoteEdit: (edit: LocalNoteEdit) => call<null>("local_note_edit", edit),
  /** Opens a web page: the default browser in the app, a new tab in a browser. */
  /** Clones a repository; returns the path of the new folder. An empty name uses the name of the URL. */
  cloneRepo: (url: string, parent: string, name: string) => call<string>("clone", { url, parent, name }),
  openInEditor: (path: string, line: number, column: number) => call<null>("open_in_editor", { path, line, column }),
  /** The commands that the Editor and Terminal settings make, for the Settings page. */
  commandPreview: (editor: string, terminal: string) => call<CommandPreview>("command_preview", { editor, terminal }),
  openInTerminal: () => call<null>("open_in_terminal"),
  /** Opens the repository in the editor; with a file, the editor also shows it at the line. */
  openProjectInEditor: (file?: { path: string; line: number; column: number }) => call<null>("open_project_in_editor", file ?? {}),
  openUrl: (url: string) => (inTauri ? call<null>("open_url", { url }) : Promise.resolve(void window.open(url, "_blank", "noopener")).then(() => null)),
  tagInfo: (name: string) => call<TagInfo>("tag_info", { name }),
  /** The tags of a remote. `quiet` asks the user no question: a remote that needs a password fails. */
  remoteTags: (remote: string, quiet = false) => call<string[]>("remote_tags", { remote, quiet }),
  mergedInto: (target: string) => call<MergedBranches>("merged_into", { target }),
  mergedBranches: (upstreams: string[]) => call<MergedBranches>("merged_branches", { upstreams }),
  compareRefs: (left: string, right: string) =>
    call<{ left: string; right: string; base: string | null; onlyLeft: OutgoingCommit[]; onlyRight: OutgoingCommit[] }>("compare_refs", { left, right }),
  compare: (left: RevSpec, right: RevSpec) => call<{ changes: Change[] }>("compare", { left, right }),
  mergeConflicts: (left: string, right: string) => call<string[]>("merge_conflicts", { left, right }),
  filePair: (left: RevSpec, right: RevSpec, path: string, oldPath: string | null) =>
    call<{ left: FileContent; right: FileContent }>("file_pair", { left, right, path, oldPath }),
  /** An image of the repository as a data: URL, for the Markdown preview; null when it is not there. */
  imageData: (rev: RevSpec, path: string) => call<string | null>("image_data", { rev, path }),
  /** A Mermaid diagram of the Markdown preview as SVG, or the reason that it has none. */
  mermaidSvg: (source: string, dark: boolean, bg: string) => call<MermaidSvg>("mermaid_svg", { source, dark, bg }),
};

/** Calls `handler` for each event of the backend: in the app a window event, in a browser a server-sent
 * event. EventSource connects again by itself after the dev server restarts. */
export async function onBackendEvent(handler: (e: BackendEvent) => void) {
  if (inTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<BackendEvent>("backend-event", (e) => handler(e.payload));
    return;
  }
  const source = new EventSource("/events");
  source.onmessage = (m) => handler(JSON.parse(m.data) as BackendEvent);
}

export async function initialPath(): Promise<string | null> {
  if (!inTauri) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string | null>("initial_path");
}

/** The place and size of a new window, in screen pixels. */
export interface WindowPlace {
  x: number;
  y: number;
  width: number;
  height: number;
  /** In the app, the place comes from the native position of the mouse ("cursor") or of this window
   * ("window"); x and y are a fallback. The web view does not give true screen positions everywhere. */
  anchor?: "cursor" | "window";
}

/** Opens a repository in a new window: an app window, or a browser window for the dev server. */
export async function openWindow(path: string, at: WindowPlace): Promise<void> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_window", { path, ...at });
    return;
  }
  const features = `popup,left=${Math.round(at.x)},top=${Math.round(at.y)},width=${Math.round(at.width)},height=${Math.round(at.height)}`;
  window.open(`${location.pathname}?solo=1&repo=${encodeURIComponent(path)}`, "_blank", features);
}

/** The fixed changelists: ".ignore" holds changes that do not go into a commit, and "Changes" gets all
 * new changes. */
export const IGNORE_LIST = "ignore";
export const DEFAULT_LIST = "default";

/** A new version of the app that the updater found. */
export interface UpdateInfo {
  version: string;
  notes: string;
  /** Downloads the update and installs it. It calls `progress` with the bytes so far and the size. */
  install: (progress: (done: number, total: number | null) => void) => Promise<void>;
}

/** A fake update for the e2e tests in a browser: `window.__GITTOR_FAKE_UPDATE__`. */
interface FakeUpdate {
  version: string;
  notes?: string;
  /** The window sets it when the app restarts. */
  restarted?: boolean;
  /** The time of each step of the fake download of four steps; 50 ms when not set. */
  stepMs?: number;
  /** The number of downloads that fail at half, before one works. */
  failures?: number;
}

const fakeUpdate = (): FakeUpdate | undefined => (window as unknown as { __GITTOR_FAKE_UPDATE__?: FakeUpdate }).__GITTOR_FAKE_UPDATE__;

/** True when this build can check for updates: a release build of the app, or a test with a fake update. */
export async function updatesEnabled(): Promise<boolean> {
  if (!inTauri) return !!fakeUpdate();
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<boolean>("updates_enabled");
}

/** The version of the app. */
export async function appVersion(): Promise<string> {
  if (!inTauri) return "dev";
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

/** Asks the update server for a newer version. Null when the app is up to date. */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!inTauri) {
    const fake = fakeUpdate();
    if (!fake) return null;
    return {
      version: fake.version,
      notes: fake.notes ?? "",
      install: async (progress) => {
        for (let done = 0; done <= 100; done += 25) {
          progress(done, 100);
          await new Promise((r) => setTimeout(r, fake.stepMs ?? 50));
          if (done === 50 && (fake.failures ?? 0) > 0) {
            fake.failures!--;
            throw new Error("The connection was lost");
          }
        }
      },
    };
  }
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body ?? "",
    install: async (progress) => {
      let total: number | null = null;
      let done = 0;
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? null;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          progress(done, total);
        }
      });
    },
  };
}

/** Starts the app again, for example after an update. */
export async function restartApp(): Promise<void> {
  if (!inTauri) {
    const fake = fakeUpdate();
    if (fake) fake.restarted = true;
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("restart_app");
}

/** The label of the app window, or null in a browser. */
export function windowLabel(): string | null {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } }).__TAURI_INTERNALS__;
  return internals?.metadata?.currentWindow?.label ?? null;
}

/** Brings an app window to the front. A browser cannot do this for another page. */
export async function focusWindow(label: string): Promise<void> {
  if (!inTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("focus_window", { label });
}

/** Brings the next app window to the front, or the one before with step -1. A browser cannot. */
export async function cycleWindow(step: 1 | -1): Promise<void> {
  if (!inTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("cycle_window", { step });
}

/** Zooms the window. A browser has its own zoom keys, so the dev server zooms the page with CSS. */
export async function setZoom(level: number): Promise<void> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_zoom", { level });
    return;
  }
  document.documentElement.style.zoom = level === 1 ? "" : String(level);
}

/** Asks for a folder with the native dialog. Returns null in a browser, where the caller shows a text field. */
/** Asks for a file with the native dialog. Returns null in a browser. */
export async function pickFile(title: string): Promise<string | null> {
  if (inTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: false, multiple: false, title });
    return typeof r === "string" ? r : null;
  }
  return null;
}

export async function pickFolder(title = "Open Git Repository"): Promise<string | null> {
  if (inTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title });
    return typeof r === "string" ? r : null;
  }
  return null;
}

/** A change to the review data. */
export type ReviewEdit =
  | { action: "start"; branch: string; base: string }
  | { action: "remove"; branch: string }
  | { action: "archive"; branch: string; archived: boolean }
  | { action: "viewed"; branch: string; paths: string[]; viewed: boolean; commit?: string }
  | { action: "comment"; branch: string; path: string; line: number; endLine?: number; text: string; commit?: string }
  | { action: "deleteComment"; branch: string; id: string }
  | { action: "editComment"; branch: string; id: string; text: string }
  | { action: "resolveComment"; branch: string; id: string; resolved: boolean };

export type LocalNoteEdit =
  | { action: "add"; path: string; line: number; endLine?: number; text: string }
  | { action: "delete"; path: string; id: string }
  | { action: "edit"; path: string; id: string; text: string }
  | { action: "resolve"; path: string; id: string; resolved: boolean };
