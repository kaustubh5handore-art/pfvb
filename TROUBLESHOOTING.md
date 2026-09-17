# Setup issues hit during first-run (and what fixes this)

A record of every real error encountered getting PFVB running locally on
Windows, what caused it, and what's now baked into the repo so it doesn't
happen again. Kept as its own file rather than buried in README history.

---

### 1. `ModuleNotFoundError: No module named 'pyaudioop'`
**Cause:** Python 3.13+ removed the built-in `audioop` module. `pydub`
(used to convert WhatsApp voice notes) depends on it internally.
**Status: fixed in the repo.** `requirements.txt` now includes
`audioop-lts` automatically for Python 3.13+, so a fresh `pip install -r
requirements.txt` never hits this again.

### 2. `pydantic-core` failed to build ("linker not found" / needs Rust+MSVC)
**Cause:** `requirements.txt` originally pinned an exact old `pydantic`
version with no prebuilt wheel for brand-new Python releases (3.14),
forcing pip to compile from source - which needs a C/Rust toolchain most
machines don't have.
**Status: fixed in the repo.** All dependencies use `>=` pins instead of
`==`, so pip always resolves to a version with a prebuilt wheel for
whatever Python is installed.

### 3. `RuntimeWarning: Couldn't find ffmpeg or avconv`
**Cause:** `pydub` wants `ffmpeg` on the system PATH to convert audio.
**Status: not blocking, not fully fixed.** This only matters for the
WhatsApp voice-note feature. It's harmless to ignore for Navigate/Ask/
Document/Grievance testing. The Dockerfile installs `ffmpeg` automatically
for deployed environments; for local Windows dev, install it manually
(e.g. via `winget install ffmpeg` or from ffmpeg.org) only if you need to
test WhatsApp voice notes locally.

### 4. `.env` file not found / "Supabase is not configured" warnings
**Cause:** two compounding problems:
  - `main.py` only checked for `.env` in the project root, not `backend/` -
    if you created it in the wrong folder, it failed silently (the app
    still started, just without your keys).
  - Creating the file via Notepad risks it silently saving as `.env.txt`
    instead of `.env` (a classic Windows Explorer/Notepad extension trap).
**Status: fixed in the repo.** `main.py` now checks both the project root
and `backend/` and loads whichever one actually exists, plus logs a clear
warning if neither is found. Recommended way to create the file going
forward - from the project root, in the terminal (avoids Notepad
entirely):
```
(
echo GEMINI_API_KEY=your_key_here
echo SUPABASE_URL=https://your-project.supabase.co
echo SUPABASE_ANON_KEY=your_anon_key_here
echo FRONTEND_URL=http://localhost:3000
echo BACKEND_URL=http://localhost:8000
echo ENVIRONMENT=development
) > .env
```

### 5. Supabase project showed "paused"
**Cause:** Supabase free-tier projects auto-pause after a period of
inactivity.
**Not a code issue.** Click "Restore project" in the Supabase dashboard
and wait ~1-2 minutes. No fix needed in the repo - just something to
expect if you haven't touched the project in a while.

### 6. Supabase's new "Publishable/Secret" key UI vs. the classic `anon` key
**Cause:** Supabase introduced a new API key system; the classic `anon`
key (what `supabase-py`, and therefore this backend, expects) is now under
a separate "Legacy anon, service_role API keys" tab, not the default view.
**Not a code issue, just a UI location change.** Always grab the key
labeled `anon` `public` from that Legacy tab for `SUPABASE_ANON_KEY`.

### 7. `ERROR: 42P07: relation "sessions" already exists`
**Cause:** re-running the table-creation SQL after a partial success (e.g.
one table got created before an earlier attempt failed).
**Not a code issue.** The README's SQL now uses `create table if not
exists` for all four tables, so re-running it is always safe.

### 8. Row Level Security (RLS) warning when creating tables
**Not an error** - Supabase's SQL editor warns by default whenever a table
is created without RLS policies. Since only the backend (never the
browser) talks to Supabase, and the backend's key is never exposed to
clients, this doesn't create a real vulnerability yet. Click **"Run
without RLS."** Worth adding real RLS policies before scaling past a demo,
listed as an open item in the main README's Security section.

### 9. `/api/tts` returning `503 Service Unavailable`
**Not an error** - this is the optional Sarvam cloud-voice feature, which
requires `SARVAM_API_KEY` to be set. Without it, the app is designed to
fall back to the browser's built-in voice automatically. No fix needed
unless you specifically want the higher-quality cloud voice.

---

### 10. `google.genai.errors.ClientError: 404 NOT_FOUND ... This model models/gemini-2.5-flash is no longer available to new users`
**Cause:** Google retired `gemini-2.5-flash` for new API keys and moved to
`gemini-3.6-flash`. This surfaced as every AI feature failing at once (Ask:
"Failed to fetch", Document: "signal timed out", Navigate: stuck at "0
frames · 0 cues") because all three route through the same two service
files.
**Status: fixed in the repo.** `services/gemini_text.py` and
`services/gemini_vision.py` now default to `gemini-3.6-flash`.
**This will happen again eventually** - Google (and every AI provider)
periodically retires older model names. If every AI feature suddenly fails
the same way, check the **backend terminal** first (not the browser) - the
real error, including the exact replacement model name Google recommends,
is always printed there, same as it was this time. To override the model
without editing code, set `GEMINI_MODEL=<name>` in `.env`.

**One thing to watch with `gemini-3.6-flash` specifically:** it "reasons
before answering" on harder prompts, which adds latency and counts
reasoning tokens as output tokens. Navigate's 2-second capture loop has
little room for that - if navigation cues start lagging noticeably behind
real-time, that's the likely cause, and worth investigating a
`thinking_config`/reasoning-effort override (check the current
`google-genai` SDK docs for the exact parameter name, since this evolves).

### 11. `signal timed out` on Document Reader (or Ask, on a slow response)
**Cause:** the frontend's fetch calls had a 20-second timeout, but
`gemini-3.6-flash` genuinely takes longer than that on harder inputs -
dense/text-heavy images especially, since it reasons internally before
responding.
**Status: fixed in the repo.** Ask/Document/Grievance timeouts raised to
45s in `frontend/lib/voicebridgeApi.ts`. Navigate's frame-analysis timeout
was deliberately left short (10s) since that endpoint fires every 2 seconds
in a live loop - a 45s wait there would make navigation useless anyway, so
it's better to fail fast and let the next frame try again. If Navigate
starts timing out frequently in practice, that's a sign the model itself
is too slow for a real-time loop, not a timeout-tuning problem - see the
comment in `frontend/lib/api.ts` for the suggested next step (a lighter
model via `GEMINI_MODEL`, scoped to just that endpoint).

### 12. `429 RESOURCE_EXHAUSTED ... GenerateRequestsPerDayPerProjectPerModel-FreeTier ... quotaValue: '20'`
**Cause:** `gemini-3.6-flash`'s free tier allows only **20 requests per day**
(as of Sept 2026). That sounds like a lot until you count how many Gemini
calls one interaction actually makes: a single Ask does 3 (emotion
detection, the answer, the safety-check pass), Document does 2, and
Navigate fires **one call every 2 seconds** while running - so a few
minutes of normal testing exhausts the entire daily quota.
**Status: fixed in the repo, two ways:**
1. Default model switched to **`gemini-3.5-flash-lite`**, which gets **500
   requests/day** on the free tier - 25x more headroom, same free price.
2. Every Gemini call site now catches the 429 and raises a
   `QuotaExceededError` with a clear message, which routers turn into a
   clean `429` response (web) or a friendly WhatsApp text ("I've reached my
   daily limit...") instead of a raw 500/crash. Navigate already had a
   safe-fallback-cue pattern for any error, so it degrades gracefully by
   design rather than going silent.

**If you still hit this** (500 req/day can still run out with heavy
Navigate testing): daily quotas reset at **midnight Pacific time**. To
avoid waiting, either enable billing on the Google Cloud project backing
your API key (free tier remains free until you exceed quota - billing
mainly raises the *rate*, not necessarily the daily cap, so check current
numbers on Google's rate-limits page) or switch `GEMINI_MODEL` to another
Flash-Lite variant with its own separate quota.

## Still open (known, not yet fixed)

- **Gemini's actual runtime behavior is unverified.** Everything above got
  the app *running*; whether Gemini reliably returns the strict JSON the
  Navigate and Grievance features depend on has not been confirmed against
  a live key end-to-end. Test this first if picking the project back up.
- No auth, no encryption-at-rest policy, no per-user language memory on
  the web app - see the main README's Security section for the full list.
