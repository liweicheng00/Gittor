// Takes the pictures of the app for the brand film, with three times the pixels, in the theme Ember.
// Start a dev server first (see AGENTS.md), then:
//   node scripts/video/film/film-shots.mjs <work-dir> <out-dir> [shot ...]
// Each shot gets its own copy of the repository of make-film-repo.sh. Set FILM_URL to the dev server
// (the default is http://127.0.0.1:5195) and CHROMIUM to a Chromium binary.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const { chromium } = createRequire(join(root, "ui/package.json"))("playwright");
const [, , workArg, outArg, ...only] = process.argv;
if (!workArg || !outArg) throw new Error("usage: film-shots.mjs <work-dir> <out-dir> [shot ...]");
const work = resolve(workArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const base = process.env.FILM_URL ?? "http://127.0.0.1:5195";
const VIEW = { width: 1440, height: 900 };
const row = (subject) => `.log-row:has(.subject-text:text-is("${subject}"))`;
const menu = async (page, label) => {
  await page.waitForTimeout(450);
  await page.click(`.menu-item:has-text("${label}")`);
};

const shots = {
  // The log with the graph, and the diff of a commit.
  async log(page) {
    await page.click(row("Round the distance of a route"));
    await page.waitForTimeout(800);
  },
  // The review of the branch of the agent, with a note on a line.
  async review(page) {
    await page.click(".sidebar .branch:has-text('agent/parse-coordinates') >> nth=0", { button: "right" });
    await menu(page, "Review Branch");
    await page.waitForSelector(".dialog");
    await page.click(".dialog-buttons button >> nth=-1");
    await page.waitForSelector(".review-window");
    const side = ".review-window .diff-host:not([hidden]) .monaco-editor:not(.original)";
    await page.waitForSelector(`${side} .view-line`);
    await page.locator(`${side} .line-numbers`).filter({ hasText: /^4$/ }).first().hover();
    await page.click(`${side} .note-add-icon`);
    await page.waitForSelector(".review-window .note-card.draft textarea");
    await page.keyboard.type("What if the text has no comma? Return undefined, not NaN.");
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector(".review-window .note-card:not(.draft)");
    await page.mouse.move(700, 880);
    await page.waitForTimeout(600);
  },
  // The window of the interactive rebase of the branch.
  async rebase(page) {
    await page.click(row("Add the legs of a route"), { button: "right" });
    await menu(page, "Interactive Rebase");
    await page.waitForSelector(".dialog select");
    if (process.env.FILM_DEBUG) console.log(await page.$$eval(".dialog select >> nth=0 >> option", (o) => o.map((e) => e.textContent)));
    // The two small commits go into the commits before them.
    await page.selectOption(".dialog select >> nth=0", { label: "Fixup" });
    await page.selectOption(".dialog select >> nth=2", { label: "Fixup" });
    await page.mouse.move(980, 700);
    await page.waitForTimeout(1500);
  },
  // A rewrite that would conflict stops before it changes anything.
  async safe(page) {
    await page.click(row("wip"), { button: "right" });
    await menu(page, "Drop Commit");
    await page.waitForSelector(".dialog");
    await page.click(".dialog-buttons button >> nth=-1");
    await page.waitForSelector(".toast");
    await page.waitForTimeout(700);
  },
  // The toast with Undo, after a commit is dropped.
  async undo(page) {
    await page.click(row("fix"), { button: "right" });
    await menu(page, "Drop Commit");
    await page.waitForSelector(".dialog");
    await page.click(".dialog-buttons button >> nth=-1");
    await page.waitForSelector(".toast .toast-action");
    await page.waitForTimeout(700);
  },
};

const FOCUS = { log: ".log-row >> nth=6", review: ".review-window .note-card", rebase: ".dialog", safe: ".toast", undo: ".toast" };
const focusFile = join(out, "focus.json");
const focus = existsSync(focusFile) ? JSON.parse(readFileSync(focusFile, "utf8")) : {};
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
for (const [name, run] of Object.entries(shots)) {
  if (only.length && !only.includes(name)) continue;
  // A new folder for each run: the dev server keeps the data of a repository that it had open.
  const repo = join(work, `${name}-${Date.now()}`, "atlas");
  execFileSync(join(here, "make-film-repo.sh"), [repo], { stdio: "ignore" });
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 3 });
  await context.addInitScript((r) => {
    if (localStorage.getItem("gittor.settings.v1")) return;
    localStorage.setItem("gittor.settings.v1", JSON.stringify({ theme: "ember", leftTab: "branches", recent: [r], tabs: [r], activeTab: r, autoCheckUpdates: false, keyHints: false }));
  }, repo);
  // The status bar shows the path of the work dir, which says nothing to a viewer.
  await context.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = ".statusbar .sb-left, .statusbar .sb-mid { visibility: hidden; }";
    document.head.append(style);
  }));
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`[${name}] pageerror: ${e}`));
  await page.goto(`${base}/`);
  await page.waitForSelector(".log-row", { timeout: 30000 });
  await page.waitForTimeout(1200);
  try {
    await run(page);
    // The place of the part that the film moves to, in CSS pixels.
    const box = await page.locator(FOCUS[name]).first().boundingBox();
    focus[name] = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
    writeFileSync(join(out, "focus.json"), JSON.stringify(focus, null, 2));
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(`${name}.png`);
  } catch (e) {
    await page.screenshot({ path: join(out, `${name}-error.png`) });
    console.log(`${name}: ${String(e).split("\n")[0]}`);
  }
  await context.close();
}
await browser.close();
