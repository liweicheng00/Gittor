import assert from "node:assert/strict";
import { test } from "node:test";
import type { Worktree, WorktreeDetails } from "../src/api";
import { folderTitle, shortAge, worktreeMatches, worktreeOrder, worktreePlaces, worktreePurpose } from "../src/worktree-filter.ts";

const wt = (path: string, branch: string | null): Worktree => ({ path, head: "abc", branch, detached: !branch, bare: false, locked: false, prunable: false, current: false, main: false });

test("an empty search matches all worktrees", () => {
  assert.equal(worktreeMatches(wt("/w/app", "main"), "app", "  "), true);
});

test("the search matches the name, the path and the branch, without case", () => {
  const w = wt("/work/proj-fix", "feature/Login");
  assert.equal(worktreeMatches(w, "proj-fix", "FIX"), true);
  assert.equal(worktreeMatches(w, "proj-fix", "/work"), true);
  assert.equal(worktreeMatches(w, "proj-fix", "login"), true);
  assert.equal(worktreeMatches(w, "proj-fix", "release"), false);
});

test("a detached worktree matches no branch", () => {
  assert.equal(worktreeMatches(wt("/w/x", null), "x", "main"), false);
});

test("the favorites come first, each part in its order", () => {
  const items = ["/a", "/b", "/c", "/d"].map((path) => ({ path }));
  assert.deepEqual(worktreeOrder(items, new Set(["/d", "/b"])).map((w) => w.path), ["/b", "/d", "/a", "/c"]);
});

test("the search matches the subjects of the commits", () => {
  assert.equal(worktreeMatches(wt("/w/x", "x"), "x", "PASSWORD", ["Check the password"]), true);
});

test("the purpose is the newest commit, and a worktree without a commit says so", () => {
  const d = (own: number | null, subjects: string[]): WorktreeDetails => ({ path: "/w", subjects, own, time: 1, changed: 0, gone: false });
  assert.deepEqual(worktreePurpose(d(2, ["Second", "First"])), { text: "Second", none: false });
  assert.deepEqual(worktreePurpose(d(0, [])), { text: "No commits of its own", none: true });
  assert.deepEqual(worktreePurpose(undefined), { text: "", none: true });
});

test("the age is short", () => {
  const day = 86400;
  const ages: [number, string][] = [[-5, "now"], [59, "now"], [300, "5m"], [3 * 3600, "3h"], [2 * day, "2d"], [21 * day, "3w"], [150 * day, "5mo"], [800 * day, "2y"]];
  for (const [s, text] of ages) assert.equal(shortAge(1e9 - s, 1e9), text);
});

const places = (...paths: string[]) => worktreePlaces(paths.map((path, i) => ({ path, main: i === 0 }))).map((p) => `${p.dir} | ${p.label}`);

test("the folder of a worktree groups it", () => {
  assert.deepEqual(places("/w/app", "/w/app-fix", "/w/app/.trees/one", "/w/app/.trees/two"), [
    "/w | app", "/w | app-fix", "/w/app/.trees | one", "/w/app/.trees | two",
  ]);
});

test("a folder for each worktree with the name of the repository makes no group of its own", () => {
  assert.deepEqual(places("/w/app", "/tool/id-1/app", "/tool/id-2/app"), ["/w | app", "/tool | id-1/app", "/tool | id-2/app"]);
  // The same name in a folder with other worktrees stays in that folder.
  assert.deepEqual(places("/w/app", "/a/fix", "/a/x", "/b/fix", "/b/y"), ["/w | app", "/a | fix", "/a | x", "/b | fix", "/b | y"]);
});

test("the title of a group is short", () => {
  assert.equal(folderTitle("/Users/me/work/app/.claude/worktrees", "/Users/me/work/app"), "app/.claude/worktrees");
  assert.equal(folderTitle("/Users/me/work/app-old", "/Users/me/work/app"), "~/work/app-old");
  assert.equal(folderTitle("/Users/me", "/x/app"), "~");
  assert.equal(folderTitle("/opt/trees", "/x/app"), "/opt/trees");
});
