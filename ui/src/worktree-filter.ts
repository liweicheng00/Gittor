// The search, the order and the texts of the cards of the Worktrees tab. This module imports nothing at run time, for its unit tests.

import type { Worktree, WorktreeDetails } from "./api";

/** The text that a search matches: the short name, the path, the branch and the subjects of the commits. */
export function worktreeMatches(w: Worktree, label: string, query: string, subjects: string[] = []): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [label, w.path, w.branch ?? "", ...subjects].some((s) => s.toLowerCase().includes(q));
}

/** The order of the rows: the favorites first, then the others, each in the order of git. */
export function worktreeOrder<T extends { path: string }>(items: T[], favorites: Set<string>): T[] {
  return [...items.filter((w) => favorites.has(w.path)), ...items.filter((w) => !favorites.has(w.path))];
}

/** The line of a card that tells what the worktree is for: its newest commit. `none`: it has none yet. */
export function worktreePurpose(d: WorktreeDetails | undefined): { text: string; none: boolean } {
  if (!d) return { text: "", none: true };
  if (d.subjects[0]) return { text: d.subjects[0], none: false };
  return { text: d.own === 0 ? "No commits of its own" : "", none: true };
}

/** The age of a time in seconds, as short as in a list of mails: "now", "5m", "3h", "2d", "3w", "5mo", "2y". */
export function shortAge(time: number, now: number): string {
  const min = Math.floor((now - time) / 60);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const days = Math.floor(min / 1440);
  if (days < 1) return `${Math.floor(min / 60)}h`;
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}
