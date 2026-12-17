/**
 * Play Store phone screenshots, made from the preview harness's invented-data screens.
 *
 *   npm run preview                         (in another terminal; serves :8090)
 *   node scripts/store-shots/make.mjs       writes store/screenshots/phone/01-*.jpg … 08-*.jpg
 *
 * Each screen is captured at 390x844 (x3), then framed by frame.html with its headline at
 * 1080x1920. Upload them with: node scripts/update-play-listing.mjs --screenshots
 */
import { createRequire } from "node:module";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require("/opt/node-tools/node_modules/playwright");
}
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const raw = join(repo, "build-output", "store-shots");
const out = join(repo, "store", "screenshots", "phone");

// [file name, preview page, eyebrow, headline ("|" breaks the line), line under it]
const SHOTS = [
  ["01-catch-up", "shot-catch-up", "Bank SMS, read for you", "Expenses that|log themselves", "Arth reads your bank and UPI messages on your phone. Swipe to approve."],
  ["02-home", "shot-home", "Your month", "Know where|your money went", "Money in, money out and what's left, at a glance."],
  ["03-year-review", "year-review-paper?page=0&clean=1", "Year in review", "Your whole year,|one line a day", "Your habits, top spends and goals, in a story you can share."],
  ["04-budget", "shot-budget", "Budget", "Know what's left|to spend", "A daily limit that keeps you on track, with EMIs counted in."],
  ["05-transactions", "shot-transactions", "Transactions", "Every rupee,|sorted", "Categories filled in for you, month by month."],
  ["06-hisaab", "shot-hisaab", "Hisaab", "Who owes whom,|settled", "Split a bill and each person's share is kept for you."],
  ["07-net-worth", "shot-net-worth", "Net worth", "Watch your|wealth grow", "Banks, cards, loans and investments in one place."],
  ["08-ledger", "shot-ledger", "Private by design", "No bank login.|No ads.", "Everything stays on your phone. Every account, to the rupee."],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(raw, { recursive: true });
const browser = await playwright.chromium.launch();

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
for (const [file, page] of SHOTS) {
  await phone.goto(`http://localhost:8090/${page}`, { waitUntil: "networkidle" });
  await phone.waitForTimeout(3000); // fonts, and the year review's drawing-in animation
  await phone.screenshot({ path: join(raw, `${file}.png`) });
}

const frame = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
for (const [file, , eyebrow, head, sub] of SHOTS) {
  const q = new URLSearchParams({ img: pathToFileURL(join(raw, `${file}.png`)).href, eyebrow, head, sub });
  await frame.goto(`${pathToFileURL(join(here, "frame.html")).href}?${q}`);
  await frame.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
  await frame.screenshot({ path: join(out, `${file}.jpg`), type: "jpeg", quality: 92 });
  console.log(`store/screenshots/phone/${file}.jpg`);
}
await browser.close();
