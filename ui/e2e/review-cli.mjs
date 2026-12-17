// UI scenario for the command line `gittor review`: an agent starts a review and adds notes while the
// app is open. The Reviews tab and the open Review window show the changes without a reload.
// Build the command line first: cargo build -p gittor-service (target/debug/gittor-cli).
// node e2e/review-cli.mjs <repo> <screenshot-dir>.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [,, repo, outDir] = process.argv;
const top = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = join(process.env.CARGO_TARGET_DIR ?? join(top, "target"), "debug", "gittor-cli");
const cli = (...args) => execFileSync(bin, ["-C", repo, "review", ...args], { encoding: "utf8" }).trim();

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e));
page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text()));
const shot = async (name) => { await page.waitForTimeout(600); await page.screenshot({ path: `${outDir}/${name}.png` }); console.log("shot", name); };
const check = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) errors.push("check: " + what); };
const within = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return check(what, true);
    await page.waitForTimeout(200);
  }
  check(what, false);
};
const text = async (sel) => ((await page.textContent(sel).catch(() => "")) ?? "");

await page.goto(`${process.env.GITTOR_E2E_URL ?? "http://127.0.0.1:5174"}/?repo=${encodeURIComponent(repo)}`);
await page.waitForSelector(".sidebar .branch", { timeout: 30000 });
await page.click(".lp-tab[aria-label^='Reviews']");

// The command line starts a review: the open tab shows it.
check("the command starts the review", cli("start", "feature/cli", "--base", "main").startsWith("Started a review of feature/cli against main"));
await within("the Reviews tab shows the new review", async () => (await page.$$(".review-row:has-text('feature/cli')")).length === 1);

// A note from the command line shows in the open Review window.
await page.click(".review-row:has-text('feature/cli')");
await page.waitForSelector(".review-window");
await within("the review shows its file", async () => (await text(".review-window .review-file")).includes("cli.rs"));
check("the command adds a note", cli("note", "cli.rs:2", "-b", "feature/cli", "-m", "Agent: start reading here") === "Added note #1 on cli.rs:2");
await within("the note shows in the Review window", async () => (await text(".review-window .note-card")).includes("Agent: start reading here"));
await within("the file counts the note", async () => (await text(".review-window .review-file")).includes("1"));
await shot("rc1-note-from-cli");

// The command line reads the notes and resolves one: the window shows it as resolved.
const notes = JSON.parse(cli("notes", "feature/cli", "--json"));
check("the command lists the note", notes.length === 1 && notes[0].line === 2);
cli("resolve", "1", "-b", "feature/cli");
await within("a resolved note shows as an icon", async () => (await page.$$(".review-window .note-chip")).length === 1);

// The command line removes the review: the tab drops it.
await page.keyboard.press("Escape");
await page.waitForSelector(".review-window", { state: "detached" });
cli("remove", "feature/cli");
await within("the Reviews tab drops the removed review", async () => (await page.$$(".review-row:has-text('feature/cli')")).length === 0);

await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
