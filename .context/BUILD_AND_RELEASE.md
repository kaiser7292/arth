# Build & Release Process

## Standard Release Flow (do this every time)

```
1. Make and commit all code changes
   Then run the bug-pattern-reviewer agent once as a FULL review, base = the last release tag
   (reviews during the work cover only each session's own new changes)
2. Bump version in ALL of these (same X.Y.Z everywhere):
     app.json           →  expo.version + expo.android.versionCode + expo.ios.buildNumber
                           (buildNumber = the versionCode, as a string, so iPhone and Android
                           builds of a release carry the same version and build number)
     package.json       →  "version"
     package-lock.json  →  top-level "version" + packages[""].version (first two "version" lines)
3. Commit everything + push:  git push origin master
4. Run expo prebuild (applies config plugins)
5. Run Gradle assembleRelease
6. Upload the AAB to the internal testing track (node scripts/upload-to-play.mjs --notes "..."),
   then record the release on GitHub (notes only, no APK)
7. MINOR releases (and notable PATCH ones): add an entry at the top of docs/whats-new.html
   in plain language: what the user gains, one or two short lines. No technical
   details (sizes, setting names, formats) and no worked examples. Pushing docs/
   to master publishes souravbaid.com.
```

### Version Bump Rules
- **PATCH** (X.Y.Z+1): Bug fixes only
- **MINOR** (X.Y+1.0): 1–5 new features
- **MAJOR** (X+1.0.0): 6+ new features

### versionCode formula
`versionCode = major * 10000 + minor * 100 + patch`

Examples: `2.11.3` → `21103`

```json
"version": "2.11.3",
"android": {
  "versionCode": 21103
}
```

iPhone uses the same numbers: `expo.version` is its version (CFBundleShortVersionString) and `expo.ios.buildNumber` its build (CFBundleVersion); set the build number to the versionCode (`"42800"` for 4.28.0). A build made on the Mac from the released commit then matches the Android release.

`app.json` is what the app actually reads (Settings shows `expoConfig.version`, and prebuild copies it into the Android `versionName`/`versionCode`). `package.json` / `package-lock.json` aren't read at runtime, but keep them in sync — they drifted from 3.12.0 to 3.16.7 unnoticed before being fixed in 3.16.8.

---

## Manual Build Steps (Windows PowerShell — use these)

All commands run from the repo root (`C:\Users\soura\artha`) unless noted.

### Step 1 — Stop Gradle only when needed
```powershell
Get-Process -Name "java" -ErrorAction SilentlyContinue | Stop-Process -Force
```
**Not every build** (Nov 2026): a warm Gradle daemon saves 1–2 minutes. Run it only after a failed build (Gradle can then die in configuration with a bare exit code 255), on `EBUSY` during prebuild, or when another session's build may be holding the daemon. Check first that the Java processes are idle (no CPU use): they may be another session's build.

### Speed (Nov 2026)
- `plugins/withGradleSpeed.js` turns on Gradle's build cache and gives the daemon 4 GB, so outputs are reused even after prebuild regenerates `android/`.
- Build only what's needed: `.\gradlew bundleRelease` for Play. The APK only when the owner wants one to install by hand.
- Windows Defender scans every file a build writes. The owner excludes the build folders once, in an administrator PowerShell (it changes a security setting, so the owner runs it, not Claude):
  ```powershell
  Add-MpPreference -ExclusionPath "C:\Users\soura\artha", "C:\Users\soura\.gradle", "$env:LOCALAPPDATA\Android\Sdk", "$env:TEMP\metro-cache"
  ```

### Step 2 — Expo prebuild
```powershell
npx expo prebuild --platform android
```
- **Do NOT use `--clean`** unless switching branches or after a native dependency change. Clean wipes the entire `android/` folder and triggers a slower full rebuild.
- Prebuild automatically applies all config plugins (`withArmOnly`, `withAapt2Fix`, `withLargeHeap`, etc.) — no manual patching of gradle files needed.
- Prebuild re-generates `android/app/build.gradle` and `android/gradle.properties` — never edit those files by hand between prebuilds, edits will be lost.

### Step 3 — Gradle build (APK + AAB)
```powershell
cd android
.\gradlew assembleRelease bundleRelease
```
Build takes 3–8 minutes. Outputs:
- APK (GitHub): `android/app/build/outputs/apk/release/app-arm64-v8a-release.apk`
- AAB (Play Store): `android/app/build/outputs/bundle/release/app-release.aab`

> **Note:** Both contain arm64-v8a code only. `withArmOnly` pins `reactNativeArchitectures=arm64-v8a` in `gradle.properties`; the React Native gradle plugin turns that into `ndk.abiFilters`, which filters prebuilt libraries (Hermes, libreactnative…) as well as compiled ones, for APK and AAB. This cuts the APK from ~210 MB to ~120 MB. 32-bit-only phones show "not compatible" on Play. The plugin also names the Gradle output `app-arm64-v8a-release.apk`. That APK is only for installing by hand; it never goes on a GitHub release (Step 4).

### Step 3b — Verify before publishing
```powershell
cd ..   # back to repo root
powershell -ExecutionPolicy Bypass -File scripts\verify-release.ps1
```
Checks both files are signed with the Arth release key (see Signing), prints version and size, confirms arm64-only, and checks every native library is 16 KB page aligned (Play rejects uploads that aren't). Don't publish if it fails.

### Step 4 — Create GitHub release
Since 4.45.0 (Nov 2026) Arth is distributed only through Google Play. Never attach an APK to a
GitHub release: the release is a record of the version and its notes. The APK Gradle makes is for
testing on the owner's own phone.

```powershell
gh release create vX.Y.Z --title "vX.Y.Z" --notes "## What's new
..."
```
This creates the git tag and GitHub release in one shot. No separate `git tag` step needed.

---

## Config Plugins (auto-applied by prebuild)

All plugins live in `plugins/` and are registered in `app.json` under `expo.plugins`.

| Plugin | What it does |
|--------|-------------|
| `withArmOnly` | Pins `reactNativeArchitectures=arm64-v8a` in `gradle.properties`, which the React Native gradle plugin turns into `ndk.abiFilters` for the APK and the AAB (~120 MB instead of ~210 MB). Never add APK `splits` back: they conflict with `abiFilters` in AGP 8+ and make the AAB ship all four ABIs (CLAUDE.md lesson 7). |
| `withGradleSpeed` | Gradle build cache on, daemon memory 4 GB (`org.gradle.caching`, `org.gradle.jvmargs`). No configuration cache: RN/Expo plugins aren't reliably compatible. |
| `withAapt2Fix` | Writes `android.aapt2FromMavenOverride` to `gradle.properties` pointing to the SDK build-tools 35.0.0 AAPT2 binary. Prevents the AGP 8.11+ AAPT2 daemon crash on this Windows machine. |
| `withDisableBackup` | Disables Android auto-backup (privacy — no finance data in cloud). |
| `withLargeHeap` | Sets `android:largeHeap="true"` in the manifest. |
| `withOptionalHardware` | Declares telephony and the camera as optional hardware. READ_SMS and CAMERA otherwise imply them as required, and Play hides the app from Wi-Fi-only tablets and devices without a camera (19 devices dropped in 4.23.0). |
| `withShareTarget` | Shares go to a small `ShareTargetActivity` (no React) that forwards them to MainActivity in Arth's own task, so an app that shares "for a result" (Amazon Pay) can't start a second MainActivity. Must be listed before `expo-share-intent` in app.json. |
| `withReleaseSigning` | Signs release builds with the Arth release key from `~/.arth/signing.properties` (see Signing). |
| `withIosBuildFixes` | iOS only. Drops the `aps-environment` (push) entitlement that `expo-notifications` adds, since Arth only schedules local notifications and free Apple IDs can't sign it; raises pods below iOS 15.1 (Xcode 27 rejects under 15.0); sets `ENABLE_USER_SCRIPT_SANDBOXING = NO` so the JS bundle phase can write `main.jsbundle`. Must be listed before `expo-notifications` in app.json. Fails prebuild if the Podfile no longer has `react_native_post_install(...)`. |

**Never edit `android/app/build.gradle` or `android/gradle.properties` directly** — changes are wiped on the next prebuild. All permanent customisations must go through a config plugin.

---

## APK Size Breakdown (v4.11.0)

| Layer | Size (uncompressed) |
|-------|------|
| `lib/arm64-v8a` (native code) | ~20 MB |
| `assets` (JS bundle ~8.6 MB + PdfBox data) | ~13 MB |
| `classes*.dex` (Java/Kotlin, after R8) | ~7.6 MB |
| `res` + `resources.arsc` | ~4.5 MB |
| **APK total** | **~37 MB** (Play AAB ~28 MB) |

History: ~120 MB until v4.10.1. R8 (`plugins/withR8.js`, v4.10.2) cut the dex from 34 MB to 8 MB.
v4.11.0 removed the AI assistant (`llama.rn`, ~66 MB of native libs), switched icon imports to
`@expo/vector-icons/Ionicons` (the package root bundles all 19 icon fonts), dropped unused Expo
libraries, and excluded BouncyCastle's post-quantum data files.

---

## Common Build Failures

| Error | Fix |
|-------|-----|
| `SDK location not found` | Prebuild wiped `android/local.properties`. Re-create it: `"sdk.dir=C:/Users/soura/scoop/apps/android-clt/14742923" \| Out-File android\local.properties -Encoding utf8` |
| `AAPT2 daemon startup failed` | The `withAapt2Fix` plugin should prevent this. If it recurs, verify `android.aapt2FromMavenOverride` is in `android/gradle.properties` after prebuild. |
| `Conflicting configuration: ndk abiFilters cannot be present when splits abi filters are set` | `withArmOnly` now uses `splits` — if an old `ndk { abiFilters }` block remains in `build.gradle`, the plugin's regex didn't remove it. Check `withArmOnly.js`. |
| `EBUSY: resource busy` on prebuild | A Gradle daemon is holding a lock. Run Step 1 (Stop-Process java) and retry. |
| `workflow scope required` | `gh auth refresh -h github.com -s workflow` |
| Build succeeds but wrong APK filename | `withArmOnly` sets the release APK name to `app-arm64-v8a-release.apk`. If you see `app-release.apk`, prebuild didn't run the plugin. |
| expo prebuild fails | Run `npm install` first; check that Node is on PATH. |

---

## Play Store Release

The AAB goes to Play only; never attach it to a GitHub release. Policy form answers are in `docs/PLAY_STORE_SUBMISSION.md`.

- **versionCode must increase on every upload.** Play permanently rejects a versionCode it has seen, even from a failed or discarded upload. The version bump (`MAJOR*10000 + MINOR*100 + PATCH`) handles this; if an upload has to be redone, bump the patch version.
- **First release:** Play Console → Create app → Test and release → Internal testing → create release → upload `app-release.aab`. Under App signing choose **Use your own key** and follow the PEPK export steps with `C:\Users\soura\.arth\arth-release.jks`, so Play signs with the same key as the GitHub APK.
- **Closed test before production:** new personal developer accounts must run a closed test with at least 12 testers for 14 consecutive days before production access is granted.
- **Each release after that:** same build, verify, then upload the AAB to the internal track with `scripts/upload-to-play.mjs` (below) and record the release on GitHub (no APK). Promote to production by hand in Play Console.

### Automatic upload to Play

```powershell
node scripts/upload-to-play.mjs --dry-run                          # checks everything, uploads nothing
node scripts/upload-to-play.mjs --notes "What changed, in plain words"
node scripts/upload-to-play.mjs --notes-file notes.txt
```

Run from the folder the AAB was built in (the script finds `android/app/build/outputs/bundle/release/app-release.aab` next to itself). Before uploading it reads the AAB's own package and version and stops unless they match `app.json` and `package.json`, then stops if Play already has that versionCode (so a used number is never burned). Any failure discards the Play edit, so nothing is half-published. Only `internal`, `alpha` and `beta` tracks are allowed (`--track`); production stays a manual promotion. Notes go in under the listing's default language (500-character limit). `--draft` creates a draft release, needed only while the app itself is still a draft. No npm packages: it uses Node's own `fetch`, `crypto` and `zlib`.

Key: `C:\Users\soura\.arth\play-service-account.json` (or the path in `ARTH_PLAY_KEY`). Outside the repo; never commit it. Anyone with it can publish testing builds of Arth. If it leaks, delete the key in Google Cloud and make a new one.

**One-time setup** (the "Google Auth Platform" / OAuth consent screen is NOT needed; cancel it if it appears):
1. [console.cloud.google.com](https://console.cloud.google.com) → pick a project (any; "My First Project" is fine). The API is free, so an ended free trial doesn't matter.
2. APIs & Services → Library → search **Google Play Android Developer API** → Enable.
3. IAM & Admin → Service accounts → Create service account (e.g. `play-upload`). Skip the optional roles and user-access steps → Done.
4. Open the new account → Keys → Add key → Create new key → JSON. Move the downloaded file to `C:\Users\soura\.arth\play-service-account.json`.
5. Play Console → Users and permissions → Invite new users → paste the service account's email (`…@….iam.gserviceaccount.com`) → App permissions → add Arth → tick **Release apps to testing tracks** → Invite.
6. `node scripts/upload-to-play.mjs --dry-run`. If it says Play refused to open an edit, the permission can take up to a day to take effect; try again later.

---

### Store listing text (name and descriptions)

The listing text lives in `docs/PLAY_STORE_LISTING.md` (English, the default language) and `docs/PLAY_STORE_LISTING.hi-IN.md` (Hindi). After changing either, run `node scripts/update-play-listing.mjs --dry-run` (checks Play's 30/80/4,000 limits and shows what would change), then without `--dry-run` to publish. It uses the same service-account key as the upload. Add `--screenshots` to also replace the phone screenshots with `store/screenshots/phone/*.jpg` (up to 8, uploaded in file-name order). Those are made from the preview harness's invented-data screens: start `npm run preview`, then `node scripts/store-shots/make.mjs` (headlines and order are in that script, the frame in `scripts/store-shots/frame.html`). Other graphics (icon, feature graphic, video) are changed in Play Console.

### Website help pages

`souravbaid.com/help` is made from the in-app help articles. After editing an article in `assets/docs/articles/`, run `node scripts/build-docs-index.mjs && node scripts/build-help-site.mjs`: it rewrites `docs/help/`, `docs/llms.txt`, `docs/llms-full.txt` and `docs/sitemap.xml`.

## Demo build (store screenshots)

A separate "Arth Demo" app (`com.souravbaid.arth.demo`) with **Settings → Demo build → Load sample data**, which fills a fresh install with fictional accounts, three months of transactions, budgets, a loan, goals and a Hisaab (`services/demo-data.ts`). It installs next to the real Arth and never touches its data. Never publish it.

```powershell
$env:ARTH_DEMO = "1"
npx expo prebuild --platform android
cd android; Remove-Item -Recurse -Force app\build\generated\autolinking, build\generated\autolinking -ErrorAction SilentlyContinue
.\gradlew assembleRelease; cd ..
# copy android\app\build\outputs\apk\release\app-arm64-v8a-release.apk somewhere safe, then RESTORE:
Remove-Item Env:ARTH_DEMO
npx expo prebuild --platform android
Remove-Item -Recurse -Force android\app\build\generated\autolinking, android\build\generated\autolinking -ErrorAction SilentlyContinue
```

- The generated autolinking files remember the previous package; delete them whenever the package changes or the build fails with `cannot find symbol ... BuildConfig`.
- `verify-release.ps1` fails any APK whose package isn't `com.souravbaid.arth`, so a demo build can't slip into a release.

---

## Signing

Release builds (APK and AAB) are signed with the **Arth release key** by the `withReleaseSigning` config plugin. The same key signs the GitHub APK and is the Play app signing key, so Play and sideloaded installs update each other.

- Keystore: `C:\Users\soura\.arth\arth-release.jks` (alias `arth`, created 2026-09-26, valid until 2054)
- Build reads `~/.arth/signing.properties` (or the path in `ARTH_SIGNING_PROPERTIES`) with `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. Outside the repo; never commit it.
- SHA-256 fingerprint: `4D:D5:90:CD:90:CA:6F:32:A9:3C:0B:6F:C6:A4:D4:DD:57:AA:52:72:97:74:01:6C:04:9C:34:E6:27:67:FA:EB`
- A release build **fails** if the properties file is missing, rather than falling back to the public debug key (a debug-signed APK can't update release-signed installs). `ARTH_ALLOW_DEBUG_SIGNING=1` overrides this for throwaway builds.
- GitHub Actions doesn't build Android and there is no self-hosted runner. The only workflow is the unsigned iPhone build (`build-ios-unsigned.yml`).
- **The key cannot be recreated.** Losing it means no more updates on Play or GitHub. Backups: password manager + offline copy.

Builds up to v4.1.6 were signed with the public debug key. Moving to the release key requires a one-time backup, uninstall, reinstall, restore.

---

## Git Commit Convention
```
feat(scope): add thing
fix(scope): fix bug
test(scope): add tests
chore(scope): description
chore(release): bump version to X.Y.Z
```

## GitHub Actions

There is no Android build on GitHub: Android releases are built locally with the steps above. The only workflow is `.github/workflows/build-ios-unsigned.yml`, an unsigned iPhone test build started by hand.
