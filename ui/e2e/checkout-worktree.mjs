// UI scenario: Checkout of a branch that another worktree has checked out opens that worktree, and git
// does not refuse it. The same holds for Checkout as Local of its remote branch.
// Start the dev server first (see README). Build a fresh repository with make-demo-repo.sh, then:
// node e2e/checkout-worktree.mjs <repo> <screenshot-dir>. The scenario makes a worktree next to <repo>.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
const [,, repo, outDir] = process.argv;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const wt = `${repo}-wt-checkout`;
const wtName = wt.split("/").pop();
rmSync(wt, { recursive: true, force: true });
git("worktree", "prune");
git("worktree", "add", "-q", wt, "fix/readme");

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: `${outDir}/${n}.png` }); console.log("shot", n); };
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(200);
  }
  check(what, false);
};
const shown = async () => ((await page.textContent(".tb-repo").catch(() => "")) ?? "").trim();
const checkout = async (ref, item) => {
  await page.click(`.sidebar .branch[data-ref='${ref}'] >> nth=-1`, { button: "right" });
  await page.waitForTimeout(400);
  await page.click(`.menu-item:has(.menu-label:text-is('${item}'))`);
};

await page.goto(`${process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174"}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".sidebar .branch", { timeout: 30000 });
const mainName = await shown();

// Checkout of the local branch opens its worktree.
await checkout("refs/heads/fix/readme", "Checkout");
await within("the worktree of the branch shows", async () => (await shown()) === wtName);
check("no error toast", (await page.$(".toast.error")) === null);
check("the main repository stays on main", git("branch", "--show-current") === "main");
await shot("cw1-worktree-opened");

// Back in the main repository: Checkout as Local of the remote branch opens the worktree too.
await page.click(`.tab:has-text('${mainName}') >> nth=0`);
await within("the main repository shows again", async () => (await shown()) === mainName);
await checkout("refs/remotes/origin/fix/readme", "Checkout as Local");
await within("the remote branch opens the same worktree", async () => (await shown()) === wtName);
check("still no error toast", (await page.$(".toast.error")) === null);
check("the main repository is still on main", git("branch", "--show-current") === "main");

// A branch that no other worktree has still checks out here.
await page.click(`.tab:has-text('${mainName}') >> nth=0`);
await within("the main repository shows once more", async () => (await shown()) === mainName);
await checkout("refs/heads/topic/readme", "Checkout");
await within("a free branch checks out in this repository", async () => git("branch", "--show-current") === "topic/readme");

await browser.close();
git("checkout", "-q", "main");
git("worktree", "remove", "--force", wt);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
