// UI scenario for the cards of the Worktrees tab: the subject of the newest commit, the counts of commits
// and changed files, a branch that is gone, and the groups by folder that open and close.
// Start the dev server first (see README). Build a fresh repository with make-demo-repo.sh, then:
// node e2e/worktree-cards.mjs <repo> <screenshot-dir>. The scenario makes worktrees in and next to <repo>.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
const [,, repo, outDir] = process.argv;
const at = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const git = (...args) => at(repo, ...args);
const base = (p) => p.split("/").pop();
const tool = `${repo}-tool`;
const login = `${repo}/.trees/login-form`;
const empty = `${repo}/.trees/new-idea`;
const old = `${repo}-fix-total`;
const byTool = [`${tool}/id-1/${base(repo)}`, `${tool}/id-2/${base(repo)}`];
const clean = () => {
  for (const p of [`${repo}/.trees`, tool, old]) rmSync(p, { recursive: true, force: true });
  git("worktree", "prune");
};
clean();
writeFileSync(`${repo}/.git/info/exclude`, ".trees/\n");
const add = (p, b) => git("worktree", "add", "-q", "-b", b, p, "main");
const commit = (p, m) => at(p, "commit", "-q", "--allow-empty", "-m", m);
add(login, "feat/login-form");
commit(login, "Add the login form");
commit(login, "Reject an empty password and show the reason next to the field");
writeFileSync(`${login}/draft.txt`, "x\n");
add(empty, "new-idea");
add(old, "fix/PROJ-9470");
commit(old, "Fix the wrong total");
at(old, "push", "-q", "-u", "origin", "fix/PROJ-9470");
at(old, "push", "-q", "origin", "--delete", "fix/PROJ-9470");
byTool.forEach((p, i) => add(p, `agent/task-${i + 1}`));
commit(byTool[0], "Move the parser into its own module");

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
const shot = async (n) => { await page.waitForTimeout(400); await page.screenshot({ path: `${outDir}/${n}.png` }); console.log("shot", n); };
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(100);
  }
  check(what, false);
};
const card = (p) => `.worktree[data-path='${p}']`;
const text = async (p, part) => ((await page.textContent(`${card(p)} ${part}`).catch(() => "")) ?? "").trim();
const names = () => page.$$eval(".worktree .branch-name", (els) => els.map((e) => e.textContent));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const header = (dir) => `.worktree-group[data-dir='${dir}']`;

await page.goto(`${process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174"}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".log-row", { timeout: 30000 });
await page.click(".lp-tab[aria-label^='Worktrees']");

await within("a card shows the subject of its newest commit", async () => (await text(login, ".worktree-purpose")).startsWith("Reject an empty password"));
check("the card shows its branch", (await text(login, ".worktree-branch")) === "feat/login-form");
check("the card counts its own commits", (await text(login, ".worktree-count.own")) === "2");
check("the card counts the files that are not committed", (await text(login, ".worktree-count.changed")) === "1");
check("the tooltip has the path and both commits", await page.$eval(card(login), (e) => e.title.includes("/.trees/login-form") && e.title.includes("• Add the login form")));
check("a worktree without a commit says so", (await text(empty, ".worktree-purpose")) === "No commits of its own");
check("a branch that is gone from the remote shows", (await text(old, ".worktree-gone")) === "gone");
check("the main worktree shows its last commit", (await text(repo, ".worktree-purpose")) === git("log", "-1", "--format=%s"));

const parent = repo.slice(0, repo.lastIndexOf("/"));
const titles = await page.$$eval(".worktree-group .worktree-folder", (els) => els.map((e) => e.textContent));
check("the folders group the worktrees, the folder of the main worktree first", titles.length === 3 && (await page.$$eval(".worktree-group", (els) => els[0].dataset.dir)) === parent);
check("a folder in the repository starts at its name", titles.includes(`${base(repo)}/.trees`));
check("a long path keeps its last folders in view", await page.$$eval(".worktree-folder-end", (els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1)));
const toolNames = byTool.map((p) => p.split("/").slice(-2).join("/"));
check("a folder for each worktree makes one group", (await page.textContent(`${header(tool)} .group-count`)) === "2" && same((await names()).filter((n) => n.startsWith("id-")), toolNames));
await shot("wc1-cards");

// A click closes a group. The search finds a worktree in it, also by the subject of a commit.
await page.click(header(tool));
await within("a click on the folder closes the group", async () => !(await names()).some((n) => n.startsWith("id-")));
await page.fill(".worktree-search", "own module");
await within("the search finds a commit in a closed group", async () => same(await names(), [toolNames[0]]));
await page.fill(".worktree-search", "");
await within("the group is closed again after the search", async () => (await names()).length === 4);
await page.click(header(tool));
await within("a second click opens the group", async () => (await names()).length === 6);

// The way back to the window loads the state of the other worktrees.
writeFileSync(`${login}/more.txt`, "x\n");
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
await within("the focus of the window counts the files again", async () => (await text(login, ".worktree-count.changed")) === "2");

// Dark, and the narrowest layout.
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await shot("wc2-dark");
await page.setViewportSize({ width: 320, height: 900 });
await page.waitForTimeout(400);
check("no card is wider than the list", await page.$eval(".worktree-list", (l) => l.scrollWidth <= l.clientWidth));
await shot("wc3-narrow");

console.log("errors:", JSON.stringify(errors));
await browser.close();
clean();
if (errors.length) process.exit(1);
