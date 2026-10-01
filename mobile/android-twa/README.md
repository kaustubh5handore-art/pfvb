# PFVB Android TWA — Bubblewrap scaffold (V3 / M1)

## Purpose

This directory holds the **Android Trusted Web Activity (TWA)** packaging for
PFVB, generated with [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap).
It is the Play-Store-distributable installable app approved in the V3 Mobile
Architecture Report.

**What it is:** a thin native shell whose entire UI is the already-deployed
PFVB website, rendered full-screen in Chrome's engine, cryptographically bound
to the domain via Digital Asset Links.

**What it is NOT:** a second PFVB frontend. There is deliberately:

- no copy of the Next.js app here,
- no second Dora (the Dora brain lives in `frontend/lib/dora/`),
- no second settings store (`pathfinder_settings` is the only store),
- no second API client (`frontend/lib/*.ts` is the only client),
- no business logic of any kind in this directory.

## Architecture

```
Android TWA (app.pfvb.twa)          ← this directory: packaging only
        ↓
https://pfvb.vercel.app/            ← the ONE PFVB frontend (Next.js PWA)
        ↓
existing PFVB backend (Railway)     ← the ONE FastAPI backend
```

The app loads the production website. Fixes deployed to Vercel reach installed
app users immediately, with no store review in the loop.

## Canonical configuration

| Setting | Value |
|---|---|
| Package / application ID | `app.pfvb.twa` |
| Production launch URL | `https://pfvb.vercel.app/` |
| Display mode | `standalone` |
| Icon source | existing PFVB manifest icons (`/icons/icon-512.png`) |
| minSdkVersion | 23 (Android 6.0+) |
| Notifications | **disabled** (`enableNotifications: false`) — PFVB has no notification system; none may be added without explicit product approval |
| Deep links | HTTPS App Links only (no custom `pfvb://` scheme) |
| Location feature | `locationDelegation` enabled — required for the existing web geolocation (journey/weather/travel/SOS) to prompt natively inside a TWA |

`twa-manifest.json` is the hand-maintained source of truth for the wrapper.
Everything else under `android/` is **generated** and git-ignored.

## Prerequisites (build machine only — none of this ships in the app)

- **Node.js 18+** (already required for the PFVB frontend)
- **JDK 17** (Bubblewrap prompts to install/manage its own if missing)
- **Android SDK command-line tools** (Bubblewrap offers to download them)
- `npx @bubblewrap/cli` — run via npx; no repo dependency is added

## Local initialization (owner, one time)

```bash
cd mobile/android-twa
npx @bubblewrap/cli init --manifest=https://pfvb.vercel.app/manifest.json
```

Bubblewrap detects the checked-in `twa-manifest.json` and offers to reuse it —
answer **yes** so the canonical config above is kept. It will then:

1. download the app icon from the PFVB manifest,
2. offer to create a **debug keystore** (safe, local-only, git-ignored),
3. generate the `android/` project (Gradle wrapper) — git-ignored.

Never let Bubblewrap or anything else commit a keystore.

## Debug build

```bash
cd mobile/android-twa
npx @bubblewrap/cli build --skipPwaValidation
```

Output artifacts (git-ignored, generated):

- **debug APK:** `app/build/outputs/apk/debug/app-debug.apk`
- release AAB: `app/build/outputs/bundle/release/app-release-bundle.aab`
  (release signing is **owner-only** — see below; do not build release until M3)

## Install the debug APK on a test device

Enable *Developer options → USB debugging* on the phone, then:

```bash
adb install -r mobile/android-twa/app/build/outputs/apk/debug/app-debug.apk
```

Or simply copy the APK to the device and open it (allow "install unknown apps"
for the file manager).

## Test deep links (HTTPS App Links)

Deep links are the production routes themselves, e.g.
`https://pfvb.vercel.app/navigate`. With the app installed:

```bash
# Verify Android has verified the domain (needs assetlinks.json complete)
adb shell pm verify-app-links --re-verify app.pfvb.twa
adb shell dumpsys package domain-preferred-apps | grep -A3 pfvb

# Open a deep link in the app
adb shell am start -a android.intent.action.VIEW \
  -d "https://pfvb.vercel.app/sos" app.pfvb.twa
```

Canonical deep-link targets (must exist — guarded by
`frontend/tests/deep-links.test.ts`): `/`, `/dora`, `/navigate`, `/grievance`,
`/sos`, `/settings`, `/assist`.

**Deep links can never bypass authorization:** grievance/history require the
per-call session secret, and SOS/grievance confirmations live inside their
flows. A deep link is exactly as privileged as typing the URL.

## Signing certificate SHA-256 fingerprint (owner action required)

The real fingerprint is **not known yet** — do not fabricate one.

1. Get it from the debug keystore Bubblewrap generated:

   ```bash
   cd mobile/android-twa
   keytool -list -v -keystore android.keystore -alias android | grep "SHA256:"
   ```

   (For release later: the Play App Signing **app signing key** fingerprint
   comes from Play Console → Setup → App signing.)

2. Insert it into `frontend/public/.well-known/assetlinks.json` — replace the
   `REPLACE_WITH_OWNER_SIGNING_CERT_SHA256_FINGERPRINT` placeholder inside
   `sha256_cert_fingerprints`. List **both** the debug fingerprint (for local
   testing) and the release app-signing fingerprint (for production) as
   separate array entries.

3. Deploy the updated file (it ships with the frontend — `public/` is served
   verbatim by Vercel).

## Verify assetlinks

```bash
# The file must be reachable and parse as JSON:
curl -s https://pfvb.vercel.app/.well-known/assetlinks.json

# On the device, after re-verification:
adb shell pm verify-app-links --re-verify app.pfvb.twa

# Then confirm https://pfvb.vercel.app/ opens IN THE APP (no browser bar):
adb shell am start -a android.intent.action.VIEW \
  -d "https://pfvb.vercel.app/" app.pfvb.twa
```

Google's Digital Asset Links tester also accepts the deployed URL:
https://developers.google.com/digital-asset-links/tools/generator

App Link verification **fails safely** until the placeholder is replaced —
the app still works (fallbackType: customtabs), links just open in the browser
until verification succeeds.

## Security rules (non-negotiable)

- **No keys in Git.** `*.jks`, `*.keystore`, `keystore.properties`,
  `signing.properties` and all generated Android build output are git-ignored
  (see root `.gitignore`). Never remove those entries.
- **Release signing is owner-only.** The assistant never generates, holds, or
  commits production signing keys or passwords.
- **Play App Signing is owner-owned.** The upload key lives in the owner's
  secure local secret store; Play holds the app signing key.
- **The app contains no secrets.** It carries no code of its own beyond
  packaging; all PFVB secrets (Gemini, Sarvam, Supabase service-role, Twilio,
  Bhashini) are server-side environment variables and must stay there.
- **Debug vs release:** the debug APK is for local QA only and must never be
  distributed to testers via the store (use the internal testing track with a
  real signed build for that).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `bubblewrap init` fails to download the icon | The manifest icon URL must be reachable; check `https://pfvb.vercel.app/icons/icon-512.png` |
| Deep link opens the browser, not the app | assetlinks.json still has the placeholder fingerprint, or hasn't been deployed — see "fingerprint" section above, then re-run `pm verify-app-links` |
| Deep link verification stays "none" | The device re-verifies lazily; ensure the deployed assetlinks matches the **installed** build's signing cert (debug fingerprint for debug builds) |
| Camera/microphone prompts never appear in the app | These are Chrome runtime permissions tied to the origin; confirm Asset Link verification passes, and that permission was not permanently denied in Android app settings |
| Geolocation prompt never appears | `locationDelegation` must stay enabled in `twa-manifest.json`; rebuild after changing features |
| Voice input unavailable on some devices | Web Speech API quality varies by OEM/browser build — this is pre-existing PWA behavior, unchanged by the TWA; PFVB degrades honestly to text input |
| `JDK` version errors during build | Use JDK 17; point `JAVA_HOME` at it (Bubblewrap can manage this) |
| Gradle build errors after changing `twa-manifest.json` | Run `npx @bubblewrap/cli update` to regenerate the wrapper, then build again |
| Version bump for a store submission | Increment `appVersionCode` (integer) and `appVersionName` in `twa-manifest.json`, then `bubblewrap update` + rebuild |

## Release checklist pointer (M3 — not part of M1)

Play App Signing enrollment, store listing, privacy declarations, and the
internal-testing track are **owner-executed** steps documented in the V3
Mobile Architecture Report §14. Do not treat a debug APK as a release.
