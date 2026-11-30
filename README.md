# 🧭 PFVB — PathFinder + VoiceBridge

**Real-time AI navigation, plus spoken help with government processes, for Indians.**

## What is PFVB? (plain language)

PFVB is a free web app that turns any phone or laptop into a personal
assistant for people with disabilities — no extra hardware, no wearable,
nothing to buy. A **blind** person opens PFVB and the app *talks*: it warns
them about obstacles ahead, reads their documents and banknotes aloud, and
guides them turn-by-turn to any destination. A **Deaf** person sees their
conversations appear as live captions, and feels their phone vibrate when a
loud sound happens nearby. Someone who is **DeafBlind** gets a vibration
language — counted pulses and distinct patterns they can feel. Everyone gets
plain-language help with government services (Aadhaar, ration card,
pensions), emergency SOS, transport, weather, and job guidance — in Hindi,
Marathi, Tamil, or English.

Everything runs in the browser: install nothing, just open the link. Where
AI is used (vision, Q&A), it uses a free-tier cloud model; where speed or
privacy matters (obstacle pre-alert, sound alerts, wake-word commands), the
intelligence is **our own code running on the device** — no cloud, no cost,
works instantly.

**Who it serves:** blind & low-vision · Deaf & hard-of-hearing · DeafBlind ·
motor-impaired · cognitive disabilities · elderly users.

## Judge demo — 5 minutes

1. **Access Mode** (`/access`): verify the owner's face → the app *speaks
   the menu* → say "navigate" → it routes you. Feel the vibration language
   with the "Feel it" buttons.
2. **Walk safely** (`/navigate`): point the camera — obstacles are spoken
   ("RUKO!…"), a fast local motion pre-alert fires on sudden movement, and
   "Pathfinder, stop" pauses everything hands-free. Watch the HUD chip: Gemini
   latency **and** the live motion score — two independent detection systems.
3. **Guided Journey** (`/journey`): say a destination → PFVB plans a real
   route, speaks the distance and every turn until arrival.
4. **Deaf features** (`/captions`, `/sound`): speak — words appear as live
   captions; clap — a big banner + vibration fires.
5. **Daily life** (`/money` with any ₹ note · `/simplify` with any
   government letter · `/sos` · `/guide`): photo → spoken denomination;
   dense text → simple language; one tap → emergency contacts.
6. **Impact** (`/impact`): live, real analytics from the running backend.

PFVB combines two products into one app:

- **PathFinder** (original): 6 crore visually impaired Indians cannot walk
  outside safely — there is no real-time obstacle warning in Indian
  languages. Point your phone camera ahead; Gemini Vision describes only
  what is dangerous or important in the next 2 metres, spoken aloud
  instantly in Hindi, Marathi, Tamil, or English.
- **VoiceBridge** (merged in): speak a question about Aadhaar, ration
  cards, MGNREGA, or any government process and get a plain-language
  spoken answer; photograph a document for spoken next steps; speak a
  complaint and get it formatted for CPGRAMS submission — on the web app
  or over WhatsApp.
- **Portal Guide** (the digital guide): pick a service — Aadhaar update,
  ration card, MGNREGA job card, income/caste/domicile certificate,
  pension, PM-KISAN — and PFVB walks you through the whole online process
  step by step, spoken aloud. Show it the portal screen (photo or
  screenshot) and it works out which step you are on, what information or
  document is needed, where on the screen to enter it, and what happens
  next. Sensitive actions — OTPs, passwords, PINs, document uploads — are
  never taken by PFVB: the user types/uploads personally, with an explicit
  confirmation gate before submitting.
- **Assistive suite** (for Deaf users and daily life): live speech-to-text
  captions, on-device sound alerts (loud sounds → visual banner +
  vibration, no AI, no cloud), currency reader (photo → spoken
  denomination, never guesses), text simplifier, voice reminders, SOS
  panel with emergency contacts, jobs & freelance directory, lost-phone
  finder with an app-wide "if found, tap to call" banner, weather, and
  accessible transport/jobs hubs.
- **Access Mode** (the blind user's front door): the app *speaks the
  menu*, you *say* where to go (English or Hindi keywords). Owner
  face-unlock keeps voice commands personal. A vibration language
  (counted menu pulses, distinct confirm/warning/danger patterns) serves
  DeafBlind users. Deaf users get the same menu as huge visual buttons.
- **Guided Journey**: PFVB plans a real route (OSRM/OpenStreetMap),
  announces distance and time, then guides turn-by-turn by voice +
  vibration — with GPS progress tracking — until arrival is detected and
  celebrated. Alert delivery everywhere adapts to the user's mode
  (blind / deaf / deafblind / motor): voice, ring, vibration, screen
  flash — their choice, tested live in the app.

No GPS. No wearable. No white cane upgrade. Just a browser (or WhatsApp).

## Every route — the problem → solution map

| Route | Solves (from the 20 real disability problems) | Serves |
|---|---|---|
| `/navigate` | #1 obstacle detection, #3 scene description, #12 voice control ("Pathfinder, stop/repeat…") | Blind |
| `/journey` | #6 navigating unfamiliar places — guided turn-by-turn **until arrival** | Blind, motor |
| `/travel` | #6 Google Maps deep links + nearby accessible places | All |
| `/money` | #5 identifying currency | Blind |
| `/document` | #2 reading printed text | Blind |
| `/captions` | #9 understanding speech | Deaf |
| `/sound` | #10 missing alarms/doorbells | Deaf, DeafBlind |
| `/guide` | #18 step-by-step instructions (govt processes) | Blind, cognitive |
| `/ask` | #16 complex information | Blind, cognitive |
| `/simplify` | #16 simplifying dense text | Cognitive |
| `/reminders` | #17 remembering tasks/medicine | Cognitive, elderly |
| `/sos` | #14 emergency help | All |
| `/jobs` | work & earning (jobs, freelance, schemes) | All |
| `/transport` | accessible train/bus/cab/metro booking guidance | All |
| `/lost` | lost phone: find-my-device + "if found" banner | All |
| `/weather` | knowing conditions before going out | Blind, Deaf |
| `/access` | #15 the app itself usable without sight/hearing | Blind, Deaf, DeafBlind |
| `/modes` | alert channels matched to the body (eye/ear/hand) | All |
| `/grievance` | #20 reporting accessibility problems (CPGRAMS) | All |
| `/impact` | transparency dashboard | All |

## Screenshots

| Desktop landing | Navigate (live camera) | Demo Mode | Impact |
|---|---|---|---|
| ![Desktop landing](docs/screenshots/landing-desktop.png) | ![Navigate page](docs/screenshots/navigate.png) | ![Demo Mode](docs/screenshots/demo-mode.png) | ![Impact page](docs/screenshots/impact.png) |

---

## How it works

### Navigate (PathFinder)
```
Phone camera (rear, WebRTC)
        │  JPEG frame every 2s (640×480, quality 0.7)
        ▼
FastAPI backend  ──►  magic-byte + size validation ──►  Redis / memory cache
        │                                                      │ (hit? return instantly)
        ▼                                                      ▼
Gemini Vision (gemini-3.5-flash-lite) ──► spoken cue (max 10 words)
        │                               e.g. "RUKO! Aage seedi hai neeche."
        ▼
Danger level: critical | warning | normal | clear
        ▼
Web Speech API priority queue ──► CRITICAL interrupts everything, spoken at max volume
```

**Danger priority in the voice queue:**

| Level | Prefix | Trigger | Speech behaviour |
|---|---|---|---|
| CRITICAL | "RUKO!" | stairs down, open pit, fast vehicle | Interrupts current speech instantly |
| WARNING | "Savdhan!" | slow vehicle, person nearby | Queued next |
| NORMAL | — | poles, walls, parked objects | Queued after warnings |
| CLEAR | "Raasta saaf hai" | nothing important | Spoken only when queue is empty |

### Ask / Document / Grievance (VoiceBridge)
```
Browser mic (Web Speech API)  ──text──▶  FastAPI backend  ──▶  Gemini
       or WhatsApp (Twilio)                    │
       (voice note ──Bhashini ASR──▶ text)      ├─▶ Hallucination Shield (2nd Gemini pass)
                                                 ├─▶ Emotion Detection (tone steering)
                                                 └─▶ Supabase (language pref + grievance history)
```

### Portal Guide (/guide)
```
User picks a service ──▶ GET /api/guide/services/{id}   (curated playbook, no AI needed)
        │                       ▲ ground truth: numbered steps, sensitive flags
        ▼                       │
Screenshot / camera photo of the portal screen (JPEG/PNG/WEBP ≤ 5 MB)
        ▼
POST /api/guide/screen ──▶ Gemini Vision (JSON mode) ──▶ which playbook step
        │                   + screen summary + what to enter, where, what next
        ▼
Spoken guidance + sensitive-step gate: OTP/password/PIN/upload are NEVER
entered through PFVB — the user does it personally, then taps "I have done
it myself" before the guide moves on. Submit-like actions always require
explicit confirmation.
```
Progress (last completed step per service) is stored locally in the browser
only — no personal data leaves the device except the screenshot, which goes
to Gemini for the single analysis pass (same free-tier caveat as below).

---

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 14 (App Router), TypeScript, Tailwind CSS, PWA + service worker |
| Camera | WebRTC (`facingMode: environment`), 2-second capture loop |
| Voice out | Web Speech API (`hi-IN` / `mr-IN` / `ta-IN` / `en-IN`), priority queue |
| Voice in | Web Speech API (browser); Bhashini ASR (WhatsApp voice notes) |
| Backend | Python FastAPI, slowapi rate limiting |
| AI | Google Gemini, free tier (`gemini-3.5-flash-lite`) — vision for Navigate + Document Reader; text for Ask/Grievance/safety layers |
| Messaging | Twilio WhatsApp |
| Database | Supabase (PostgreSQL) — sessions/events, users, grievances |
| Routing (Guided Journey) | OSRM + Nominatim (OpenStreetMap, free, key-less) |
| Weather | Open-Meteo (free, no account) |
| Cache | Redis (with in-memory fallback) |
| Deploy | Frontend → Vercel · Backend → Railway · DB → Supabase |

---

## Project structure

```
pfvb/
├── frontend/
│   ├── app/
│   │   ├── page.tsx              # Landing page (links to all features)
│   │   ├── navigate/page.tsx     # Camera + voice screen (PathFinder)
│   │   ├── guide/page.tsx        # Portal Guide: step-by-step govt-service navigator
│   │   ├── ask/page.tsx          # Ask a question (VoiceBridge)
│   │   ├── document/page.tsx     # Photograph a document (VoiceBridge)
│   │   ├── grievance/page.tsx    # Speak a complaint (VoiceBridge)
│   │   ├── impact/page.tsx       # Usage analytics dashboard
│   │   ├── layout.tsx            # PWA metadata, SW registration
│   │   └── globals.css           # Design tokens + component classes (both products)
│   ├── components/                # CameraFeed, LanguagePicker, VoiceAlert, SettingsPanel
│   ├── hooks/
│   │   ├── useFrameCapture.ts    # 2s capture loop (Navigate)
│   │   ├── useVoiceOutput.ts     # Speech synthesis priority queue (shared)
│   │   └── useSpeechInput.ts     # Speech recognition (Ask/Grievance)
│   ├── lib/
│   │   ├── api.ts                # Navigate/Impact/TTS client
│   │   └── voicebridgeApi.ts     # Ask/Document/Grievance client
│   └── public/sw.js              # Offline service worker
├── backend/
│   ├── main.py                   # FastAPI entry point, all routers
│   ├── routers/
│   │   ├── navigate.py           # POST /api/navigate/analyze
│   │   ├── analytics.py          # GET /api/analytics/stats
│   │   ├── tts.py                # POST /api/tts
│   │   ├── guide.py              # GET /api/guide/services[/{id}], POST /api/guide/screen
│   │   ├── ask.py                # POST /api/ask
│   │   ├── document.py           # POST /api/document
│   │   ├── grievance.py          # POST /api/grievance, POST /api/grievance/history
│   │   ├── session.py            # POST /api/session/init (Phase B credential)
│   │   └── whatsapp.py           # POST /api/whatsapp/inbound
│   │   ├── identify.py           # POST /api/identify (currency)
│   │   ├── simplify.py           # POST /api/simplify
│   │   └── verify.py             # POST /api/verify/face
│   ├── services/
│   │   ├── gemini_vision.py      # Gemini Vision (Navigate)
│   │   ├── gemini_text.py        # Gemini text + document vision (Ask/Document/Grievance)
│   │   ├── hallucination_shield.py
│   │   ├── emotion_detection.py
│   │   ├── stt_bhashini.py       # WhatsApp voice-note transcription
│   │   ├── audio_convert.py      # ogg → wav for Bhashini
│   │   ├── priority_queue.py     # Danger level detection (Navigate)
│   │   ├── cache.py              # Redis + memory fallback (Navigate)
│   │   ├── db.py                 # Supabase: sessions/events + users/grievances
│   │   ├── guide_playbooks.py    # Curated Portal Guide step playbooks
│   │   └── tts.py                # Sarvam cloud TTS (audio synthesis)
│   ├── middleware/security.py    # Rate limiting, CORS, sanitisation, Twilio signature check
│   ├── tests/test_navigate.py    # pytest suite
│   └── requirements.txt
├── docker-compose.yml
├── .env.example
├── AI_DECLARATION.md
└── README.md
```

---

## API

### `POST /api/navigate/analyze`

```json
// Request
{
  "image_base64": "<JPEG frame, base64>",
  "language": "hindi",
  "session_id": "uuid"
}

// Response
{
  "description": "RUKO! Aage seedi hai neeche.",
  "danger_level": "critical",
  "language": "hindi",
  "cached": false,
  "response_ms": 420
}
```

Validation: JPEG magic bytes enforced, 2 MB decoded limit, language whitelist,
UUID session id, 30 requests/minute per IP.

### `GET /api/guide/services`
Static service list for the Portal Guide picker: id, name, description,
documents, fee, step count, sensitive-step count. No AI involved.

### `GET /api/guide/services/{service_id}`
Full playbook: numbered steps (with `sensitive` flags on OTP/password/upload
steps), portal URL, documents, fee.

### `POST /api/guide/screen`
```json
// Request
{
  "image_base64": "<JPEG/PNG/WEBP screenshot of the portal, base64>",
  "service_id": "aadhaar-address-update",
  "language": "hindi",
  "current_step": 3
}

// Response — matched against the curated playbook, never free-invented
{
  "matched_step": 4,
  "confidence": "high",
  "screen_summary": "यह पता भरने का पेज है।",
  "actions": ["पहले खाने में नया पता भरें", "लाल तारे वाले सारे खाने भरें"],
  "sensitive_warning": "",
  "needs_confirmation": false,
  "next_step_hint": "अगले स्टेप में दस्तावेज़ अपलोड करना है।",
  "language": "hindi"
}
```
Validation: base64 decode + magic-byte type detection + 5 MB limit, service
whitelist, language whitelist, 10 requests/minute per IP. The system prompt
forbids the model from ever requesting OTP/password/PIN values, and the
response carries a sensitive-step warning that the frontend turns into a
mandatory confirmation gate.

### `GET /api/analytics/stats`
Aggregated impact numbers: total sessions, cues spoken, breakdown by danger
level and language, average response time.

### `POST /api/ask`
```json
// Request: { "text": "...", "language": "hindi" }
// Response: { "answer": "...", "risk_flag": "low" }
```

### `POST /api/document`
Multipart form: `file` (JPEG/PNG/WEBP, max 8MB), `language`.
Response: `{ "guidance": "...", "risk_flag": "low" }`.

### `POST /api/grievance`
```json
// Request: { "spoken_complaint": "...", "language": "hindi", "session_id": "..." }
// Response: { "id": "...", "ministry_or_department": "...", "urgency": "...",
//             "subject": "...", "formal_complaint_text": "...", "missing_information": [] }
```

### `POST /api/grievance/history`
Body: `{ "session_id": "<uuid>", "session_secret": "<secret>" }` — both
halves of the session credential are required (a valid session_id with a
wrong or missing secret is rejected with a generic 401). Returns past
grievances for that session, newest first. It is a POST by security design:
the credential travels in the body, never in access-logged URLs. See
SECURITY_STATUS.md §6.

### `POST /api/whatsapp/inbound`
Twilio webhook (signature-verified). Handles plain text, voice notes,
`language <name>` to set a preference, `complaint: <text>` to file one.

### `GET /api/health`
Returns `{"status": "ok", "service": "pfvb"}`.

---

## Local setup

### 1. Backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp ../.env.example ../.env    # then fill in GEMINI_API_KEY etc.
uvicorn main:app --reload --port 8000
```

> **Python version note:** `requirements.txt` uses `>=` pins on purpose.
> Compiled packages (like `pydantic-core`) publish wheels for each Python
> version some time after that version ships, so pinning an old exact
> version on a brand-new interpreter (e.g. Python 3.14) forces pip to
> compile from Rust source, which fails without a C/Rust toolchain
> installed. If you hit a "linker not found" build error, either use
> Python 3.11–3.12, or make sure `pydantic` resolves to `>=2.12.0`.

### 2. Frontend

```bash
cd frontend
npm install
NEXT_PUBLIC_BACKEND_URL=http://localhost:8000 npm run dev
```

Open http://localhost:3000. **Navigate** needs camera access (localhost or
HTTPS). **Ask** and **Grievance** need a mic and work best in Chrome or Edge
(Web Speech API support elsewhere is inconsistent).

### 3. Supabase tables

Run in the Supabase SQL editor:

```sql
create table sessions (
  id uuid primary key default gen_random_uuid(),
  language text default 'hindi',
  created_at timestamptz default now()
);

create table navigation_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions(id),
  danger_level text,
  language text,
  response_ms integer,
  created_at timestamptz default now()
);

-- VoiceBridge: one row per user (identified by WhatsApp number or a random
-- web-browser id), one row per filed grievance. Deliberately minimal -
-- document photos and ask/answer Q&A history are never persisted.
create table pfvb_users (
  id uuid primary key default gen_random_uuid(),
  identifier text unique not null,
  channel text not null,
  language text not null default 'hi',
  created_at timestamptz default now()
);

create table pfvb_grievances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references pfvb_users(id),
  ministry_or_department text,
  urgency text,
  subject text,
  formal_complaint_text text,
  missing_information jsonb default '[]',
  created_at timestamptz default now()
);
```

### 4. WhatsApp bridge (optional)

1. Create a Twilio account, enable the WhatsApp sandbox (or a production
   sender), and set `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` /
   `TWILIO_WHATSAPP_NUMBER` in `.env`.
2. Set `PUBLIC_BASE_URL` to your backend's public HTTPS URL (needed to
   verify Twilio's webhook signature) and point Twilio's WhatsApp webhook
   at `<PUBLIC_BASE_URL>/api/whatsapp/inbound`.
3. For voice notes, register free at https://bhashini.gov.in and set
   `BHASHINI_USER_ID` / `BHASHINI_API_KEY`. Text-only works without this.
4. `ffmpeg` must be on the host/container (already handled in the
   Dockerfile) - `pydub` needs it to convert WhatsApp's ogg/opus audio.

### 5. Tests

```bash
cd backend
pytest -v
```

Frontend tests:

```bash
cd frontend
npx vitest run
npm run lint
npm run build
npm run a11y
```

### 6. CI

A GitHub Actions workflow (`.github/workflows/ci.yml`) runs on every push
and pull request. It has two jobs:

- **backend** — installs `backend/requirements.txt` and runs `pytest -v`
- **frontend** — installs with `npm ci`, then runs Vitest, lint, build, and
  the accessibility check

The workflow uses `contents: read` permissions and contains no deployment
or publishing steps.

### Docker Compose (Full Stack Startup)

You can launch the complete, production-grade PFVB stack (Frontend, Backend, and Redis) with a single command:

```bash
# Optional: copy sample environment variables (safe defaults are built-in)
cp .env.example .env

# Build and start all services
docker compose up --build
```

**Services launched:**
- **Frontend (Next.js 14 Web App):** [http://localhost:3000](http://localhost:3000)
- **Backend API (FastAPI + Uvicorn):** [http://localhost:8000](http://localhost:8000) (Interactive Swagger docs: [http://localhost:8000/docs](http://localhost:8000/docs))
- **Redis (In-memory cache & rate limiter):** `localhost:6379`

> **Zero-Secret Startup Guarantee:** The application starts gracefully even without secret API keys. If `GEMINI_API_KEY` or `SARVAM_API_KEY` are not provided, PFVB automatically activates its local fallback engines (on-device motion pre-alerting, Web Speech API Indic TTS, and local storage state), allowing full local UI evaluation and gaze testing.

---

## Testing & Verification

PFVB has extensive automated test coverage across both frontend and backend pipelines.

### Frontend Test Suite (776 tests across 40 files)
```bash
cd frontend
# Run full Vitest suite
npm test
# Or run focused gaze and accessibility tests
npx vitest run tests/gaze-onnx-contract.test.ts tests/gaze-blink-and-pipeline.test.ts tests/gaze-panel.test.tsx
# Verify Next.js production build (29 prerendered static routes)
npm run build
```

### Backend Test Suite (150 tests across 16 test files)
```bash
cd backend
# Activate virtual environment
source .venv/bin/activate   # Windows: .venv\Scripts\activate
# Run pytest with async and security assertions
pytest -v
```

---

## Deployment

- **Frontend (Vercel):** import the repo, set root dir `frontend`,
  env `NEXT_PUBLIC_BACKEND_URL=https://<your-railway-app>.up.railway.app`.
- **Backend (Railway):** deploy `backend/` (Dockerfile included), set env vars
  `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `REDIS_URL`,
  `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER`,
  `PUBLIC_BASE_URL`, `BHASHINI_USER_ID`, `BHASHINI_API_KEY`,
  `FRONTEND_URL=https://<your-vercel-app>.vercel.app`, `ENVIRONMENT=production`,
  and optionally `SARVAM_API_KEY` for native cloud voices.
- **Redis (Railway):** add the Redis plugin and copy its URL into `REDIS_URL`.

---

## Voice — how pronunciation works

PFVB has a three-layer voice strategy so cues are always pronounceable:

1. **Cloud voice (best):** set `SARVAM_API_KEY` (free tier at
   [dashboard.sarvam.ai](https://dashboard.sarvam.ai)) and the backend
   synthesises audio with **Sarvam bulbul** — native-speaker voices built for
   Hindi, Marathi and Tamil. `POST /api/tts` returns WAV; the app caches and
   plays it. Toggle in **Accessibility settings → Natural Indian voice**.
2. **Browser voices:** without a cloud key, the app picks the best installed
   voice for the language (exact `hi-IN`/`mr-IN`/`ta-IN` → same-script
   fallback → Indian English) via the Settings → Device voice picker.
3. **Romanised fallback:** if the device has no Indic voice at all (common on
   Windows), cues are spoken in romanised script ("RUKO! Gaadi aa rahi hai")
   with an Indian-English voice — always intelligible.

Tip for the clearest browser-only audio: install native voices —
**Windows:** Settings → Time & Language → Language & region → add हिन्दी /
मराठी / தமிழ் with Text-to-Speech. **Android:** Google Text-to-Speech includes
them by default.

## Security

- Rate limiting per IP (slowapi) on every endpoint
- JPEG/PNG/WEBP magic-byte + size validation on all image uploads (Navigate frames, documents)
- Language whitelist and UUID validation on Navigate inputs
- CORS restricted to the deployed frontend origin
- Security headers on every page: HSTS, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Permissions-Policy: camera=(self), microphone=(self)`
- Twilio webhook signature verification - rejects forged WhatsApp messages
- All DB writes go through Supabase PostgREST (parameterised — no SQL string building)
- No API keys in the repo — everything comes from environment variables

**AI provider note:** this app uses Google's free Gemini API tier
(`gemini-3.5-flash-lite`, chosen for its 500 requests/day free quota vs.
20/day on the full `gemini-3.6-flash` - see TROUBLESHOOTING.md) rather than
a paid model, to avoid per-token cost. Google's free-tier terms permit
using free-tier prompts and responses to improve Google's products — and
this app sends government document photos and personal complaint text
through it. That's an acceptable tradeoff for prototyping and low-traffic
use, but reconsider it (a paid Gemini tier, or a different provider) before
handling real users' sensitive data at scale.

**Known gaps, worth knowing before real users depend on this:**
- No user login/auth - a web session is just a random id stored in the
  browser (enough for "my history", not enough to prove identity).
- No encryption-at-rest configuration or data-retention policy on Supabase -
  grievance text can contain personal details; decide on a retention
  period and access control before real users rely on this.
- No per-user language memory for the *web* app yet (WhatsApp has it via
  Supabase; the web app always shows the 4-language picker).
- `/api/ask` and `/api/document` make 2-3 sequential Gemini calls each
  (answer + hallucination shield + emotion detection) - worth benchmarking
  latency/cost before a public launch.

## Accessibility

- Every alert is mirrored visually in extra-large, high-contrast text with `aria-live="assertive"`
- **Accessibility settings panel** (persisted): high-contrast theme, three text sizes, adjustable voice speed, vibration/beep toggle
- **Multi-sensory danger alerts:** CRITICAL cues add a distinct vibration pattern and an earcon beep, plus a full-screen red flash — recognisable even in noisy streets or with low hearing
- Pause/resume capture and a Repeat button to replay the last spoken cue
- **Demo Mode:** plays a labelled scripted scene sequence (stairs, vehicle, manhole…) through the exact same voice queue, flash, and haptics — lets you demonstrate the app anywhere, no obstacles or API key required
- All interactive elements have ARIA labels and ≥48px touch targets; full keyboard navigation
- Online/offline indicator; PWA installable with offline app shell
- `prefers-reduced-motion` respected: pulse and danger flash animations disabled

## Demo Mode

If you cannot point a camera at real stairs during a presentation, open
`/navigate` and tap **Try demo mode**. It cycles six scripted scenes
(critical → warning → normal → clear) in the selected language, exercising the
same priority queue, vibration, earcon, and danger flash as live navigation.
Clearly labelled "DEMO" so it is never mistaken for live analysis.

---

## Future Roadmap (v3.5 – v4.0)

| Version | Focus Area | Planned Features |
|---|---|---|
| **v3.5** | Wearable BLE Trigger | Lightweight physical BLE ring button to trigger instant obstacle descriptions hands-free without touching the phone. |
| **v3.6** | Edge Vision Quantization | On-device quantized MobileNet / YOLO11n running in WebGPU for 100% offline obstacle segmentation. |
| **v3.8** | CPGRAMS Direct Filing | Automated citizen grievance ticket submission via direct government API integration with DigiLocker document sync. |
| **v4.0** | Haptic Vest Protocol | Open hardware protocol to send directional vibration pulses to wearable haptic sleeves and belts for DeafBlind outdoor mobility. |

---

## Troubleshooting

Every real error hit getting this running locally (Python 3.14 wheel
issues, `pyaudioop`, `.env` location, Supabase's key UI, RLS prompts, and
more) is documented with fixes in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
Check there first before re-debugging something already solved.

## Responsible AI

See [AI_DECLARATION.md](AI_DECLARATION.md) for what was built with AI assistance
and what was manually verified — including an addendum on the VoiceBridge
merge and what still needs live verification.

## Hackathon Submission & Deliverables

- **Hackathon:** Scaler × Wispr Flow Hackathon (Round 2)
- **Theme:** Accessible India & Multimodal Assistive AI
- **Executive Pitch Deck (PDF):** [PFVB_Pitch_Deck_Final.pdf](PFVB_Pitch_Deck_Final.pdf)
- **Demo Video (YouTube):** `<YOUTUBE_URL_PENDING_OWNER_UPLOAD>` (hosted externally on YouTube; video recordings are excluded from Git)
- **Zero-Hardware Testbed:** Next.js PWA running on standard budget mobile and desktop browsers
