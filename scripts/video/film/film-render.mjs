// Draws the brand film frame by frame: film.html shows any moment with window.seek(seconds).
//   node scripts/video/film/film-render.mjs <shots-dir> <out.mp4>            the film, without sound
//   node scripts/video/film/film-render.mjs <shots-dir> <out-dir> 1.5 12 30  pictures of some moments
//   FILM_FROM=19 FILM_TO=24.6 node ... <shots-dir> <part.mp4>                a part of the film, to put
//                                         into the film of an earlier run (film-splice.sh)
//   FILM_VERTICAL=1 node ... <shots-dir> <out.mp4>                           the upright film, 1080x1920
// <shots-dir> has the pictures and focus.json of film-shots.mjs. ffmpeg must be on the PATH.
// Set CHROMIUM to a Chromium binary when Playwright has no downloaded browser.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const { chromium } = createRequire(join(root, "ui/package.json"))("playwright");
const [, , shotsArg, outArg, ...moments] = process.argv;
if (!shotsArg || !outArg) throw new Error("usage: film-render.mjs <shots-dir> <out.mp4 | out-dir> [seconds ...]");
const shots = resolve(shotsArg);
const out = resolve(outArg);
const FPS = 30;

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"], ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) });
const vertical = Boolean(process.env.FILM_VERTICAL);
const page = await browser.newPage({ viewport: vertical ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 } });
page.on("pageerror", (e) => console.log(`pageerror: ${e}`));
await page.addInitScript((film) => { window.FILM = film; }, {
  dir: pathToFileURL(shots).href,
  icon: pathToFileURL(join(root, "crates/app/icons/icon.png")).href,
  focus: JSON.parse(readFileSync(join(shots, "focus.json"), "utf8")),
  vertical,
});
await page.goto(pathToFileURL(join(here, "film.html")).href);
// All pictures and fonts are there before the first frame.
await page.evaluate(async () => {
  await document.fonts.ready;
  const urls = [...document.querySelectorAll(".win, .mini")].map((e) => e.style.backgroundImage.slice(5, -2));
  await Promise.all([...new Set(urls)].map((u) => new Promise((done, fail) => { const i = new Image(); i.onload = done; i.onerror = () => fail(new Error(`no picture: ${u}`)); i.src = u; })));
});
const end = await page.evaluate(() => window.CUT.end);

if (moments.length) {
  mkdirSync(out, { recursive: true });
  for (const m of moments) {
    await page.evaluate((t) => window.seek(t), Number(m));
    await page.screenshot({ path: join(out, `t${Number(m).toFixed(2).padStart(5, "0")}.png`) });
  }
} else {
  // PNG frames go to ffmpeg through a pipe, so no frame is on the disk.
  const ffmpeg = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "8", "-pix_fmt", "yuv420p", out], { stdio: ["pipe", "inherit", "inherit"] });
  const first = Math.round(Number(process.env.FILM_FROM ?? 0) * FPS);
  const total = Math.round(Number(process.env.FILM_TO ?? end) * FPS);
  for (let f = first; f < total; f++) {
    await page.evaluate((t) => window.seek(t), f / FPS);
    const png = await page.screenshot({ type: "png" });
    if (!ffmpeg.stdin.write(png)) await new Promise((r) => ffmpeg.stdin.once("drain", r));
    if (f % 150 === 0) console.log(`frame ${f} of ${total}`);
  }
  ffmpeg.stdin.end();
  await new Promise((r) => ffmpeg.once("exit", r));
  console.log(out);
}
await browser.close();
