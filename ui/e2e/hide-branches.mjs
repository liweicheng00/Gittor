// UI scenario for hidden branches in the log: Hide in Log in the menu of a branch, the eye in the branch
// filter, the label of the filter, and the clear button. A hidden branch takes away only the commits that
// no other ref reaches.
// Start the dev server first (see README). Build a fresh repository with make-demo-repo.sh, then:
// node e2e/hide-branches.mjs <repo> <screenshot-dir>.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
const [,, repo, outDir] = process.argv;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();

/** The number of commits that the refs other than `hidden` reach, as git counts them. */
const reached = (...hidden) => {
  const refs = git("for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags")
    .split("\n")
    .filter((r) => !r.endsWith("/HEAD"))
    .filter((r) => !hidden.some((h) => r === `refs/heads/${h}` || r === `refs/remotes/${h}` || r === `refs/tags/${h}`));
  return Number(git("rev-list", "--count", ...refs));
};

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${outDir}/${name}.png` }); console.log("shot", name); };
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(100);
  }
  check(what, false);
};
const count = () => page.$$eval(".log-row .subject-text", (els) => els.length);
const label = async () => ((await page.textContent(".filter-button:has-text('Branch')")) ?? "").trim();
const branch = (ref) => `.sidebar .branch[data-ref='${ref}']`;
const pickerRow = (name) => `.branch-picker .menu-item:has(.menu-label:text-is('${name}'))`;

await page.goto(`${process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174"}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".log-row", { timeout: 30000 });
const all = reached();
await within("the log shows all commits", async () => (await count()) === all);
const subject = git("log", "-1", "--format=%s", "feature/cli");
check("feature/cli has a commit that no other ref has", reached("feature/cli") === all - 1);

// Hide in Log in the menu of a branch: its own commit goes, and the shared history stays.
await page.click(branch("refs/heads/feature/cli"), { button: "right" });
await page.waitForTimeout(400);
await page.click(".menu-item:has-text('Hide in Log')");
await within("the commit of the hidden branch goes away", async () => (await count()) === all - 1);
check("its commit is not in the log", !(await page.$$eval(".log-row .subject-text", (els, s) => els.some((e) => e.textContent === s), subject)));
await within("the filter says that one branch is hidden", async () => (await label()).includes("1 hidden"));
check("the filter is active", (await page.$(".filter-button.active")) !== null);

// The branch filter has an eye on each branch. The hidden branch shows a closed eye.
await page.click(".filter-button:has-text('Branch')");
await page.waitForSelector(".branch-picker");
check("the hidden branch is marked in the branch filter", (await page.$(`${pickerRow("feature/cli")}.picker-hidden`)) !== null);
// The eye of another branch hides it too. The picker stays open.
check("topic/readme has a commit that no other ref has", reached("feature/cli", "topic/readme") === all - 2);
await page.click(`${pickerRow("topic/readme")} .picker-eye`);
await within("the eye hides a second branch", async () => (await count()) === all - 2);
check("the picker stays open", (await page.$(".branch-picker")) !== null);
check("the eye does not add the branch to the filter", !(await page.$(`${pickerRow("topic/readme")}.current`)));
await within("the filter says that two branches are hidden", async () => (await label()).includes("2 hidden"));
await shot("hb1-picker");
// The eye of a hidden branch shows it again.
await page.click(`${pickerRow("topic/readme")} .picker-eye`);
await within("the eye shows the branch again", async () => (await count()) === all - 1);
await page.keyboard.press("Escape");

// Show in Log in the menu shows the branch again.
await page.click(branch("refs/heads/feature/cli"), { button: "right" });
await page.waitForTimeout(400);
await page.click(".menu-item:has-text('Show in Log')");
await within("Show in Log shows all commits again", async () => (await count()) === all);
await within("the filter says nothing is hidden", async () => !(await label()).includes("hidden"));

// The clear button of the branch filter shows hidden branches again.
await page.click(branch("refs/heads/feature/cli"), { button: "right" });
await page.waitForTimeout(400);
await page.click(".menu-item:has-text('Hide in Log')");
await within("the branch is hidden again", async () => (await count()) === all - 1);
await page.click(".filter-button .filter-x");
await within("the clear button shows all commits", async () => (await count()) === all);

console.log("errors:", JSON.stringify(errors));
await browser.close();
if (errors.length) process.exit(1);
