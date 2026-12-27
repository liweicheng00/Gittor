// UI scenario for the boxes in the Compare window of a changelist: the window and the Changes tab share
// the checked files, and the commit takes only them.
// Start the dev server first (see README). Build a fresh repository with make-demo-repo.sh, then:
// node e2e/compare-commit-checks.mjs <repo> <screenshot-dir>.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { chromium } from "playwright";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [,, repo, outDir] = process.argv;
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
git("checkout", "-q", "-b", "checks");
const nested = ["src/api/orders.py", "src/api/points.py", "src/jobs/mail.py"];
for (const f of nested) {
  mkdirSync(`${repo}/${f.slice(0, f.lastIndexOf("/"))}`, { recursive: true });
  writeFileSync(`${repo}/${f}`, "a = 1\n");
}
git("add", "src");
git("commit", "-q", "-m", "Add nested files");
for (const f of nested) appendFileSync(`${repo}/${f}`, "b = 2\n");

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: `${outDir}/${name}.png` }); console.log("shot", name); };
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(100);
  }
  check(what, false);
};
const local = (name) => `.cl-file:has(.path:text-is('${name}'))`;
const row = (name) => `.compare-file:has(.rebase-subject:text-is('${name}'))`;
const dir = (name) => `.compare-dir:has(.dir-name:text-is('${name}'))`;
/** "on", "off" or "part". */
const state = (sel) => page.$eval(`${sel} .cl-check`, (b) => (b.indeterminate ? "part" : b.checked ? "on" : "off")).catch(() => "none");
const title = () => page.$eval(".compare-files-title", (e) => e.textContent.replace(/\s+/g, " ").trim());
const selected = () => page.$eval(".compare-file.selected", (e) => e.title).catch(() => "");

await page.goto(`${process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174"}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".log-row", { timeout: 30000 });
await page.keyboard.press("Control+2");
await page.waitForSelector(local("mail.py"));
await page.dblclick(local("mail.py"));
await page.waitForSelector(row("mail.py"));

await within("all files are checked at first", async () => /4 files in Changes/.test(await title()) && !/ of /.test(await title()) && (await state(".compare-files-title")) === "on");
const box = async (sel) => page.$eval(`${sel} .cl-check`, (b) => b.getBoundingClientRect().x);
check("the box of a file is under the boxes of the folders at its level", Math.abs((await box(dir("src"))) - (await box(row("main.rs")))) < 1);

// One file.
const shown = await selected();
await page.click(`${row("orders.py")} .cl-check`);
await within("the title counts the checked files", async () => /3 of 4 files in Changes/.test(await title()));
check("the folders show a part", (await state(dir("api"))) === "part" && (await state(dir("src"))) === "part" && (await state(dir("jobs"))) === "on");
check("a click on a box does not select the file", (await selected()) === shown);
check("the Changes tab shows the same", (await state(local("orders.py"))) === "off" && (await state(local("points.py"))) === "on");
await shot("cc1-one-file-out");

// A folder. A click on its box does not close it.
await page.click(`${dir("api")} .cl-check`);
await within("the box of a folder checks its files", async () => (await state(row("orders.py"))) === "on" && (await state(dir("src"))) === "on");
await page.click(`${dir("api")} .cl-check`);
await within("a second click clears them", async () => /2 of 4/.test(await title()) && (await state(row("points.py"))) === "off");

// The box of the title, and the Space key.
await page.click(".compare-files-title .cl-check");
await within("the box of the title checks all files", async () => !/ of /.test(await title()));
await page.click(row("points.py"));
await page.keyboard.press("Space");
await within("Space clears the selected file", async () => (await state(row("points.py"))) === "off" && /3 of 4/.test(await title()));
await page.click(`${row("main.rs")} .cl-check`);

// The flat list, and a change outside the app: the choice stays.
await page.click(".compare-tree-toggle");
await within("the flat list has the boxes", async () => !(await page.$(".compare-dir")) && (await state(row("points.py"))) === "off" && (await state(row("mail.py"))) === "on");
await shot("cc2-flat-list");
await page.click(".compare-tree-toggle");
appendFileSync(`${repo}/src/api/points.py`, "c = 3\n");
await page.waitForTimeout(2000);
check("a change outside the app keeps the boxes", (await state(row("points.py"))) === "off" && /2 of 4/.test(await title()));

// Two branches have no boxes.
await page.selectOption(".compare-select[title='The right side']", "main");
await within("a comparison of two branches has no boxes", async () => (await page.$$(".compare-file")).length > 0 && !(await page.$(".compare-files .cl-check")) && !(await page.isVisible(".compare-files-title .cl-check")));

// The commit takes the checked files.
await page.keyboard.press("Escape");
await page.fill(".commit-message", "Commit the checked files");
await page.click(".commit-button");
await within("the commit has the checked files only", async () => git("log", "-1", "--format=%s", "--name-only").replace(/\s+/g, " ") === "Commit the checked files src/api/orders.py src/jobs/mail.py");
check("the other files stay as changes", git("diff", "--name-only").replace(/\s+/g, " ") === "main.rs src/api/points.py");
console.log("errors:", JSON.stringify(errors));
await browser.close();
if (errors.length) process.exit(1);
