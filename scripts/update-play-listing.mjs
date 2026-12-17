// Updates Arth's Play Store listing text (name, short and full description) from the docs.
//
//   node scripts/update-play-listing.mjs --dry-run   (checks lengths, shows what would change, changes nothing)
//   node scripts/update-play-listing.mjs             (publishes the text)
//
// Sources, one per language:
//   docs/PLAY_STORE_LISTING.md        → the app's default language (English)
//   docs/PLAY_STORE_LISTING.hi-IN.md  → hi-IN (Hindi)
// Each file has "## App name", "## Short description" and "## Full description" sections. In the
// first two, the first line that doesn't start with "(" is the value; the full description is the
// whole section. Screenshots and graphics are not touched.
//
// Key: ~/.arth/play-service-account.json, or the path in ARTH_PLAY_KEY (same as upload-to-play.mjs).
// Any failure discards the edit, so nothing is half-published.

import { readFileSync, existsSync } from "node:fs";
import { createSign } from "node:crypto";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = "com.souravbaid.arth";
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const LIMITS = { title: 30, shortDescription: 80, fullDescription: 4000 };
const SOURCES = [
  { file: "docs/PLAY_STORE_LISTING.md", language: null /* the app's default */ },
  { file: "docs/PLAY_STORE_LISTING.hi-IN.md", language: "hi-IN" },
];

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
class Stop extends Error {}
const stop = (msg) => {
  throw new Stop(msg);
};

/** Play counts characters as people see them, not bytes. */
const length = (s) => [...s].length;

function section(text, heading, file) {
  const start = text.indexOf(`\n## ${heading}`);
  if (start < 0) stop(`${file} has no "## ${heading}" section.`);
  const body = text.slice(text.indexOf("\n", start + 1) + 1);
  const end = body.search(/\n## /);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

const firstValue = (block) => block.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("("));

export function readListing(file) {
  const text = "\n" + readFileSync(join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
  const listing = {
    title: firstValue(section(text, "App name", file)),
    shortDescription: firstValue(section(text, "Short description", file)),
    fullDescription: section(text, "Full description", file),
  };
  for (const [k, max] of Object.entries(LIMITS)) {
    if (!listing[k]) stop(`${file}: ${k} is empty.`);
    if (length(listing[k]) > max) stop(`${file}: ${k} is ${length(listing[k])} characters; Play allows ${max}.`);
  }
  return listing;
}

function loadKey() {
  const path = process.env.ARTH_PLAY_KEY || join(homedir(), ".arth", "play-service-account.json");
  if (!existsSync(path)) stop(`No Play service-account key at ${path}. See "Automatic upload to Play" in .context/BUILD_AND_RELEASE.md.`);
  const key = JSON.parse(readFileSync(path, "utf8"));
  if (key.type !== "service_account" || !key.private_key || !key.client_email) stop(`${path} isn't a service-account key.`);
  return key;
}

async function getAccessToken(key) {
  const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = key.token_uri || "https://oauth2.googleapis.com/token";
  const unsigned =
    b64({ alg: "RS256", typ: "JWT" }) +
    "." +
    b64({ iss: key.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: tokenUri, iat: now, exp: now + 3600 });
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  const jwt = unsigned + "." + signer.sign(key.private_key).toString("base64url");
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) stop(`Google sign-in failed: ${body.error_description || body.error || res.status}`);
  return body.access_token;
}

function makeApi(token) {
  return async (method, path, json) => {
    const res = await fetch(`${API}/${PACKAGE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(json ? { "Content-Type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) stop(data.error?.message || `${method} ${path} → HTTP ${res.status}`);
    return data;
  };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const listings = SOURCES.map((s) => ({ ...s, listing: readListing(s.file) }));
  for (const l of listings) {
    console.log(green("  [ok]   ") + `${l.file}: name ${length(l.listing.title)}/30, short ${length(l.listing.shortDescription)}/80, full ${length(l.listing.fullDescription)}/4000`);
  }

  const api = makeApi(await getAccessToken(loadKey()));
  const edit = await api("POST", "/edits");
  const editPath = `/edits/${edit.id}`;
  try {
    const details = await api("GET", `${editPath}/details`);
    const defaultLanguage = details.defaultLanguage;
    console.log(`         Default language on Play: ${defaultLanguage}`);
    for (const l of listings) {
      const language = l.language ?? defaultLanguage;
      const live = await api("GET", `${editPath}/listings/${language}`).catch(() => null);
      for (const k of Object.keys(LIMITS)) {
        const before = live?.[k] ?? "(none)";
        if (before !== l.listing[k]) console.log(`         ${language} ${k}: ${k === "fullDescription" ? `${length(before)} → ${length(l.listing[k])} characters` : `"${before}" → "${l.listing[k]}"`}`);
      }
      if (!dryRun) await api("PUT", `${editPath}/listings/${language}`, { language, ...l.listing });
    }
    if (dryRun) {
      await api("DELETE", editPath);
      console.log(green("\nDry run passed - nothing was changed."));
      return;
    }
    await api("POST", `${editPath}:commit`);
    console.log(green("\nListing text published. Play may take a few hours to show it."));
  } catch (e) {
    await api("DELETE", editPath).catch(() => {});
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(red("\n  [FAIL] ") + (e instanceof Stop ? e.message : e?.stack || e));
    console.error(red("Nothing was published."));
    process.exit(1);
  });
}
