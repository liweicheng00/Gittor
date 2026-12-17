// UI scenario for the setting "Open each project in its own window": another project opens in a new
// window, a worktree of the project opens as a tab of its window, and a worktree that another window opens
// goes to the window of its project.
// Start the dev server first (see README). Build a fresh repository with make-demo-repo.sh, then:
// node e2e/project-windows.mjs <repo> <screenshot-dir>. The scenario makes a second project and two
// worktrees next to <repo>, and removes them at the end.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
const [,, repo, outDir] = process.argv;
const run = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
const other = `${repo}-pw-other`;
const wt1 = `${repo}-pw-wt1`;
const wt2 = `${repo}-pw-wt2`;
for (const d of [other, wt1, wt2]) rmSync(d, { recursive: true, force: true });
run(repo, "worktree", "prune");
mkdirSync(other, { recursive: true });
run(other, "init", "-q", "-b", "main");
writeFileSync(`${other}/o.txt`, "o\n");
run(other, "add", ".");
run(other, "commit", "-q", "-m", "Only commit of other");
run(repo, "worktree", "add", "-q", "-b", "pw-one", wt1);
run(repo, "worktree", "add", "-q", "-b", "pw-two", wt2);

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1.5 });
const page = await context.newPage();
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push("pageerror: " + e));
  p.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
};
watch(page);
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(100);
  }
  check(what, false);
};
const url = process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174";
const tabs = (p) => p.$$eval(".tab .tab-name", (els) => els.map((e) => e.textContent));
/** Opens a repository with the path dialog: Mod+O shows the projects, a second Mod+O the dialog. */
const openPath = async (p, path) => {
  await p.keyboard.press("Control+o");
  await p.keyboard.press("Control+o");
  await p.fill(".dialog-input", path);
  await p.keyboard.press("Enter");
};

await page.goto(`${url}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".log-row", { timeout: 30000 });
// Turn the setting on in the Settings dialog.
await page.click("button[title^='Settings']");
await page.check(".settings-row:has-text('Windows') input");
await page.click(".dialog-buttons button:has-text('OK'), .settings-buttons button:has-text('OK')");
await page.waitForSelector(".settings-row", { state: "detached" });
await within("the setting is on", async () => await page.evaluate(() => JSON.parse(localStorage.getItem("gittor.settings.v1") ?? "{}").windowPerProject === true));

// Another project opens in a new window.
const popup = page.context().waitForEvent("page");
await openPath(page, other);
const second = await popup;
watch(second);
await second.waitForSelector(".log-row", { timeout: 30000 });
check("the new window shows the other project", ((await second.textContent(".log-row >> nth=0")) ?? "").includes("Only commit of other"));
check("the first window keeps one tab", (await tabs(page)).length <= 1 && !((await page.textContent(".log-row >> nth=0")) ?? "").includes("Only commit of other"));

// A worktree of the project opens as a tab of its window.
await page.bringToFront();
await openPath(page, wt1);
await within("a worktree of the project opens as a tab of its window", async () => (await tabs(page)).length === 2);
// A worktree that the other window opens goes to the window of its project.
await second.bringToFront();
// The windows write their projects every 3 s: wait until the first window names its project.
await within("the first window wrote its project", async () =>
  await second.evaluate((root) => Object.values(JSON.parse(localStorage.getItem("gittor.windows") ?? "{}")).some((w) => (w.projects ?? []).includes(root) && (w.roots ?? []).length === 2), repo), 8000);
await openPath(second, wt2);
await within("the worktree goes to the window of its project", async () => (await tabs(page)).length === 3, 10000);
check("the other window keeps its one project", (await tabs(second)).length <= 1);
await page.bringToFront();
await page.screenshot({ path: `${outDir}/pw1-project-window.png` });

// Clean up: the setting goes off, and the folders of the scenario go away.
await page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem("gittor.settings.v1") ?? "{}");
  s.windowPerProject = false;
  localStorage.setItem("gittor.settings.v1", JSON.stringify(s));
});
console.log("errors:", JSON.stringify(errors));
await browser.close();
for (const d of [other, wt1, wt2]) rmSync(d, { recursive: true, force: true });
run(repo, "worktree", "prune");
if (errors.length) process.exit(1);
