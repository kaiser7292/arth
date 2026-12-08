// Uploads the release AAB to a Google Play testing track (internal by default).
//
//   node scripts/upload-to-play.mjs --notes "What changed, in plain words"
//   node scripts/upload-to-play.mjs --notes-file notes.txt
//   node scripts/upload-to-play.mjs --dry-run     (checks everything, uploads nothing)
//
// Run it after verify-release.ps1 passes. It:
//   1. reads the AAB's own package and versionCode and stops unless they match app.json
//      (so a stale, demo or half-bumped build can't go up);
//   2. signs in to the Play Developer API with the service-account key;
//   3. opens an edit, stops if Play already has this versionCode, uploads the AAB,
//      puts it on the track with the release notes, and commits.
// Any failure discards the edit, so nothing is half-published. Production stays a
// manual promotion in Play Console.
//
// Options:
//   --notes "text"         release notes (Play allows 500 characters)
//   --notes-file path      release notes from a UTF-8 text file
//   --track name           internal (default), alpha, beta
//   --draft                create the release as a draft (needed while the app itself
//                          is still a draft in Play Console; roll it out there by hand)
//   --dry-run              do every check and open/discard an edit, but upload nothing
//   --aab path             a different AAB (default: android/app/build/outputs/bundle/release/app-release.aab)
//
// Key: ~/.arth/play-service-account.json, or the path in ARTH_PLAY_KEY. Never commit it.
// One-time setup is in .context/BUILD_AND_RELEASE.md ("Automatic upload to Play").

import { readFileSync, existsSync, statSync } from "node:fs";
import { createSign } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_PACKAGE = "com.souravbaid.arth";
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UPLOAD_API = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
const NOTES_LIMIT = 500;

// ── Output ───────────────────────────────────────────────────────────────────

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const ok = (msg) => console.log(green("  [ok]   ") + msg);
const info = (msg) => console.log("         " + msg);
class Stop extends Error {}
const stop = (msg) => {
  throw new Stop(msg);
};

// ── Arguments ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { track: "internal", draft: false, dryRun: false, notes: null, aab: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) stop(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--notes") args.notes = next();
    else if (a === "--notes-file") args.notes = readFileSync(resolve(next()), "utf8");
    else if (a === "--track") args.track = next();
    else if (a === "--aab") args.aab = resolve(next());
    else if (a === "--draft") args.draft = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n\nimport")[0]);
      process.exit(0);
    } else stop(`Unknown option ${a} (see --help)`);
  }
  if (!["internal", "alpha", "beta"].includes(args.track)) {
    stop(`Track "${args.track}" isn't allowed here. Use internal, alpha or beta; promote to production in Play Console.`);
  }
  if (args.notes != null) {
    args.notes = args.notes.replace(/\r\n/g, "\n").trim();
    if (args.notes.length > NOTES_LIMIT) stop(`Release notes are ${args.notes.length} characters; Play allows ${NOTES_LIMIT}.`);
    if (!args.notes) args.notes = null;
  }
  return args;
}

// ── Reading the AAB (zip + protobuf manifest, no dependencies) ────────────────

function readZipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) stop("The AAB isn't a valid zip file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (p === 0xffffffff) stop("The AAB uses zip64, which this script can't read.");
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) stop("The AAB's zip directory is damaged.");
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      stop(`Unsupported zip compression (${method}) for ${wanted}.`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// Minimal protobuf reader: returns [{ no, wt, value }] for one message.
function pbFields(buf) {
  const out = [];
  let i = 0;
  const varint = () => {
    let v = 0;
    let mul = 1;
    for (;;) {
      if (i >= buf.length) throw new Error("truncated varint");
      const b = buf[i++];
      v += (b & 0x7f) * mul;
      if (!(b & 0x80)) return v;
      mul *= 128;
    }
  };
  while (i < buf.length) {
    const key = varint();
    const no = Math.floor(key / 8);
    const wt = key & 7;
    if (wt === 0) out.push({ no, wt, value: varint() });
    else if (wt === 1) {
      out.push({ no, wt, value: buf.subarray(i, i + 8) });
      i += 8;
    } else if (wt === 2) {
      const len = varint();
      out.push({ no, wt, value: buf.subarray(i, i + len) });
      i += len;
    } else if (wt === 5) {
      out.push({ no, wt, value: buf.subarray(i, i + 4) });
      i += 4;
    } else throw new Error(`unsupported wire type ${wt}`);
  }
  return out;
}
const pbGet = (fields, no) => fields.find((f) => f.no === no)?.value;

// aapt2's proto XML: XmlNode{1: element}; XmlElement{3: name, 4: attribute};
// XmlAttribute{2: name, 3: value, 6: compiled_item}; Item{7: prim}; Primitive{6: int_decimal}.
function readManifest(aabBuf) {
  const raw = readZipEntry(aabBuf, "base/manifest/AndroidManifest.xml");
  if (!raw) stop("The AAB has no base/manifest/AndroidManifest.xml.");
  const element = pbGet(pbFields(raw), 1);
  if (!element) stop("Couldn't read the AAB's manifest.");
  const attrs = {};
  for (const f of pbFields(element)) {
    if (f.no !== 4) continue;
    const a = pbFields(f.value);
    const name = pbGet(a, 2)?.toString("utf8");
    if (!name) continue;
    let value = pbGet(a, 3)?.toString("utf8") ?? "";
    if (!value) {
      const item = pbGet(a, 6);
      const prim = item && pbGet(pbFields(item), 7);
      const n = prim && pbGet(pbFields(prim), 6);
      if (n != null) value = String(n);
    }
    attrs[name] = value;
  }
  return attrs;
}

// ── Google sign-in (service-account JWT) ─────────────────────────────────────

function loadKey() {
  const path = process.env.ARTH_PLAY_KEY || join(homedir(), ".arth", "play-service-account.json");
  if (!existsSync(path)) {
    stop(
      `No Play service-account key at ${path}.\n` +
        `         Follow "Automatic upload to Play" in .context/BUILD_AND_RELEASE.md to create one.`,
    );
  }
  const key = JSON.parse(readFileSync(path, "utf8"));
  if (key.type !== "service_account" || !key.private_key || !key.client_email) {
    stop(`${path} isn't a service-account key (download it as JSON from Google Cloud → Service accounts → Keys).`);
  }
  return key;
}

async function getAccessToken(key) {
  const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = key.token_uri || "https://oauth2.googleapis.com/token";
  const unsigned =
    b64({ alg: "RS256", typ: "JWT" }) +
    "." +
    b64({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    });
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  const jwt = unsigned + "." + signer.sign(key.private_key).toString("base64url");
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    stop(`Google sign-in failed: ${body.error_description || body.error || res.status}`);
  }
  return body.access_token;
}

// ── Play API ─────────────────────────────────────────────────────────────────

class PlayError extends Error {}

function makeApi(token) {
  return async function call(method, url, { json, bytes } = {}) {
    const headers = { Authorization: `Bearer ${token}` };
    let body;
    if (json) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(json);
    } else if (bytes) {
      headers["Content-Type"] = "application/octet-stream";
      body = bytes;
    }
    const res = await fetch(url, { method, headers, body });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new PlayError(data.error?.message || `${method} ${url} → HTTP ${res.status}`);
    return data;
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const aabPath = args.aab || join(ROOT, "android", "app", "build", "outputs", "bundle", "release", "app-release.aab");

  const appJson = JSON.parse(readFileSync(join(ROOT, "app.json"), "utf8")).expo;
  const pkgJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

  console.log(`\nAAB  ${aabPath}`);
  if (!existsSync(aabPath)) {
    if (!args.dryRun) stop("AAB not found - build it first (.\\gradlew assembleRelease bundleRelease).");
    info("No AAB here - skipping the AAB checks; testing the Google sign-in and Play access only.");
    return checkPlay(args, appJson.android.versionCode, null, appJson);
  }
  const st = statSync(aabPath);
  info(`Size: ${(st.size / 1048576).toFixed(1)} MB, built ${st.mtime.toLocaleString()}`);
  const aab = readFileSync(aabPath);

  const manifest = readManifest(aab);
  const versionCode = Number(manifest.versionCode);
  info(`Package ${manifest.package}, version ${manifest.versionName} (versionCode ${manifest.versionCode})`);

  if (manifest.package !== EXPECTED_PACKAGE) {
    stop(`Package is ${manifest.package}, expected ${EXPECTED_PACKAGE} - is this a demo build?`);
  }
  ok(`Package is ${EXPECTED_PACKAGE}`);
  if (versionCode !== appJson.android.versionCode || manifest.versionName !== appJson.version) {
    stop(
      `AAB is ${manifest.versionName} (${manifest.versionCode}) but app.json says ${appJson.version} ` +
        `(${appJson.android.versionCode}).\n         Rebuild after the version bump (prebuild, then Gradle).`,
    );
  }
  if (pkgJson.version !== appJson.version) {
    stop(`package.json is ${pkgJson.version} but app.json is ${appJson.version} - bump both.`);
  }
  ok(`Version ${appJson.version} (${versionCode}) matches app.json and package.json`);
  if (!args.notes) info("No release notes given (--notes / --notes-file); the release will have none.");
  return checkPlay(args, versionCode, aab, appJson);
}

async function checkPlay(args, versionCode, aab, appJson) {
  console.log(`\nPlay  ${EXPECTED_PACKAGE} → ${args.track} track${args.draft ? " (draft)" : ""}${args.dryRun ? " [dry run]" : ""}`);
  const key = loadKey();
  info(`Service account ${key.client_email}`);
  const call = makeApi(await getAccessToken(key));
  ok("Signed in to Google");

  const base = `${API}/${EXPECTED_PACKAGE}/edits`;
  let editId;
  try {
    editId = (await call("POST", base)).id;
  } catch (e) {
    if (e instanceof PlayError) {
      stop(
        `Play refused to open an edit: ${e.message}\n` +
          "         Check the service account is invited in Play Console → Users and permissions, with release access to Arth.",
      );
    }
    throw e;
  }
  ok("Opened a Play edit");

  let committed = false;
  try {
    const details = await call("GET", `${base}/${editId}/details`);
    const language = details.defaultLanguage || "en-US";

    const existing = await call("GET", `${base}/${editId}/bundles`);
    const seen = (existing.bundles || []).map((b) => b.versionCode);
    if (!aab) {
      ok(`Play access works (default language ${language}, highest versionCode on Play ${seen.length ? Math.max(...seen) : "none"})`);
      console.log(green("\nDry run passed - Google sign-in and Play access work. Nothing was uploaded."));
      return;
    }
    if (seen.includes(versionCode)) {
      stop(`Play already has versionCode ${versionCode}. Nothing uploaded. Bump the patch version to release a new build.`);
    }
    const highest = seen.length ? Math.max(...seen) : null;
    if (highest != null && versionCode < highest) {
      stop(`versionCode ${versionCode} is lower than ${highest}, which Play already has. Nothing uploaded.`);
    }
    ok(`versionCode ${versionCode} is new to Play${highest != null ? ` (highest so far ${highest})` : ""}`);

    if (args.dryRun) {
      console.log(
        green(`\nDry run passed - ${aab ? "everything is ready" : "Google sign-in and Play access work"}. Nothing was uploaded.`),
      );
      return;
    }

    info("Uploading the AAB (Play checks it while uploading; this can take a few minutes)…");
    const uploaded = await call("POST", `${UPLOAD_API}/${EXPECTED_PACKAGE}/edits/${editId}/bundles?uploadType=media`, {
      bytes: aab,
    });
    if (uploaded.versionCode !== versionCode) {
      stop(`Play read versionCode ${uploaded.versionCode} from the upload, expected ${versionCode}. Not published.`);
    }
    ok(`Uploaded (sha256 ${uploaded.sha256})`);

    const release = {
      name: `${appJson.version}`,
      versionCodes: [String(versionCode)],
      status: args.draft ? "draft" : "completed",
    };
    if (args.notes) release.releaseNotes = [{ language, text: args.notes }];
    await call("PUT", `${base}/${editId}/tracks/${args.track}`, { json: { track: args.track, releases: [release] } });
    ok(`Release ${appJson.version} set on the ${args.track} track${args.notes ? ` with ${language} notes` : ""}`);

    try {
      await call("POST", `${base}/${editId}:commit`);
    } catch (e) {
      if (e instanceof PlayError && /changesNotSentForReview/.test(e.message)) {
        await call("POST", `${base}/${editId}:commit?changesNotSentForReview=true`);
        committed = true;
        ok("Committed");
        info("Play wants this change sent for review by hand: Play Console → Publishing overview → Send for review.");
        return finish(args);
      }
      if (e instanceof PlayError && /draft app/i.test(e.message)) {
        stop(`${e.message}\n         The app is still a draft in Play Console: run again with --draft, then roll out by hand.`);
      }
      throw e;
    }
    committed = true;
    ok("Committed");
    finish(args);
  } finally {
    if (!committed && editId) {
      await call("DELETE", `${base}/${editId}`).catch(() => {});
    }
  }
}

function finish(args) {
  console.log(
    green(`\nPublished to the ${args.track} track${args.draft ? " as a draft" : ""}.`) +
      `\nTesters get it within minutes. Promote to production in Play Console when ready.`,
  );
}

main().catch((e) => {
  if (e instanceof Stop || e instanceof PlayError) console.error(red("\n  [FAIL] ") + e.message);
  else console.error(red("\n  [FAIL] ") + (e?.stack || e));
  console.error(red(process.argv.includes("--dry-run") ? "\nDry run FAILED - nothing was uploaded." : "\nUpload FAILED - nothing was published."));
  process.exit(1);
});
