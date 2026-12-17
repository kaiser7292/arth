// Records Arth's promo video from scripts/promo/stage.html, with the music from
// scripts/make-year-review-music.py --promo. Needs the web preview running (npm run preview, port 8090),
// Playwright's Chromium and ffmpeg.
//
//   python scripts/make-year-review-music.py --promo
//   node scripts/promo/record.mjs            → build-output/promo/arth-promo-landscape.mp4 and -portrait.mp4
//
// Frames come from Chrome's screencast at full quality with their own timestamps, so the video keeps
// the real timing even when frames arrive unevenly; ffmpeg then makes a steady 30 fps.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";

// Playwright is installed globally on the machines that record (require finds it, ESM import may not).
const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = join(ROOT, "build-output", "promo");
const MUSIC = join(OUT, "year-review-promo-music.wav");
if (!existsSync(MUSIC)) throw new Error("Make the music first: python scripts/make-year-review-music.py --promo");

// Serve the repo so the stage can load the logo and the Play badge.
const TYPES = { ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer((req, res) => {
  const p = join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(ROOT) || !existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[extname(p)] ?? "application/octet-stream" }).end(readFileSync(p));
});
await new Promise((r) => server.listen(8079, r));

async function record(orientation) {
  const [w, h] = orientation === "land" ? [960, 540] : [540, 960];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await page.goto(`http://localhost:8079/scripts/promo/stage.html?o=${orientation}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.ready === true, null, { timeout: 240_000 });
  await page.waitForTimeout(2500); // fonts and the first page settle

  const frames = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    frames.push({ t: metadata.timestamp, data });
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: w * 2, maxHeight: h * 2, everyNthFrame: 1 });
  await page.waitForTimeout(300);
  const t0 = Date.now() / 1000;
  const length = await page.evaluate(() => window.start());
  await page.waitForTimeout(length * 1000 + 300);
  await cdp.send("Page.stopScreencast");
  await browser.close();

  // Keep the frame on screen when the timeline started, then every frame after.
  const dir = join(OUT, `frames-${orientation}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const start = frames.findLastIndex((f) => f.t <= t0);
  const used = frames.slice(Math.max(0, start));
  let list = "ffconcat version 1.0\n";
  used.forEach((f, i) => {
    const name = `f${String(i).padStart(5, "0")}.jpg`;
    writeFileSync(join(dir, name), Buffer.from(f.data, "base64"));
    const from = Math.max(f.t, t0);
    const next = i + 1 < used.length ? used[i + 1].t : t0 + length;
    list += `file ${name}\nduration ${Math.max(0.001, next - from).toFixed(4)}\n`;
  });
  writeFileSync(join(dir, "list.txt"), list);
  const out = join(OUT, `arth-promo-${orientation === "land" ? "landscape" : "portrait"}.mp4`);
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-y",
    "-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"),
    "-i", MUSIC,
    "-vf", `fps=30,scale=${w * 2}:${h * 2}:flags=lanczos,format=yuv420p`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-profile:v", "high",
    "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out,
  ]);
  rmSync(dir, { recursive: true, force: true });
  console.log(`${out}: ${used.length} frames over ${length.toFixed(1)} s (${(used.length / length).toFixed(0)} fps captured)`);
}

for (const o of process.argv.slice(2).length ? process.argv.slice(2) : ["land", "port"]) await record(o);
server.close();
