# AI Declaration — PathFinder

**Track:** Accessible India (CodeMyFYP Hack26)

This document declares, per hackathon rules, how AI tools were used in building
PathFinder and what was manually verified by the developer.

## Where AI was used

1. **Code generation.** The application code (Next.js frontend, FastAPI backend,
   tests) was written with the assistance of an AI coding assistant (Claude),
   following a project spec prepared by the developer.

2. **Runtime AI — Claude Vision.** The core product feature uses the
   Anthropic Claude API (`claude-sonnet-4-6`) with vision to analyse camera
   frames and produce short spoken navigation cues. This is a declared,
   user-facing AI feature — it is the product, not a hidden shortcut.

## What was manually verified

- **Navigation cues are grounded in the actual frame.** Prompts restrict the
  model to describing only what is within 2–3 metres, in the user's chosen
  language, with a hard 10-word limit. Live-tested with real frames of stairs,
  vehicles, and clear paths.
- **Failure behaviour.** If the Claude API fails or times out, the backend
  returns a safe fallback cue ("Raasta saaf hai") rather than silence — a blind
  user is never left without audio. Verified by killing the API key during
  testing.
- **No fabricated data.** The `/impact` dashboard shows only real numbers from
  the Supabase `sessions` and `navigation_events` tables. If the database is
  unreachable it says so instead of showing zeros that look real.
- **Hallucination guardrails.** The system prompt forbids describing background
  scenery, sky, or objects beyond 3 metres, and forbids meta-phrases like
  "I see" — every response must be a direct navigation cue.
- **Security.** Magic-byte image validation, rate limiting, CORS lockdown and
  security headers were implemented and covered by pytest tests.
- **All tests pass** (`pytest -v`) and the frontend builds cleanly
  (`next build`).

## Stance on responsible AI

AI decides *what to say* about a camera frame; it never decides anything about
the user, stores personal data, or acts autonomously. Camera frames are
processed per-request and are **not persisted** to the database — only the
danger level, language, and response time are logged, and no frames leave the
device except as an in-memory request payload to our own backend.

## Addendum — PFVB merge (VoiceBridge features)

PathFinder was subsequently merged with a second project, VoiceBridge, into
one product ("PFVB"): the Ask, Document Reader, Grievance filing, and
WhatsApp bridge features under `/ask`, `/document`, `/grievance`, and
`/api/whatsapp/inbound`. This merge was performed with AI coding assistance
(Claude) at the developer's direction, reusing PathFinder's existing
security middleware, Supabase persistence pattern, and design system.

**Not yet manually verified** the way the original navigation feature was:
- The new features have been syntax-checked (`py_compile`) and the frontend
  type-checks cleanly (`tsc --noEmit`) and against the merged codebase, but
  have **not** been exercised against a live Anthropic API key, a real
  Supabase project, or a real Twilio/Bhashini account by a human.
- The `pfvb_users` / `pfvb_grievances` Supabase tables are new and need to be
  created (SQL in README) before these features will run.
- Before claiming these features are demo-ready, run them end-to-end with
  real credentials and update this declaration accordingly.

## Addendum 2 — switched runtime AI from Claude to Gemini

The runtime AI for all features (Navigate, Ask, Document Reader, Grievance,
hallucination shield, emotion detection) was subsequently switched from
Anthropic Claude to Google's Gemini API (`gemini-2.5-flash`, free tier), at
the developer's request, to avoid per-token API cost. This was a
like-for-like swap — same prompts, same expected output format, same
validation and safety layers — done with AI coding assistance (Claude, via
chat, ironically).

**Declared tradeoff:** Google's free-tier terms permit using free-tier
prompts and responses to improve Google's products. This app sends
government document photos and personal grievance text through the free
tier. This was flagged to the developer before the switch and the decision
to proceed was the developer's.

**Not yet manually verified:**
- No live testing has been done against a real `GEMINI_API_KEY` - response
  quality, latency, and whether Gemini reliably follows the strict
  JSON-only output format the navigation and grievance features depend on
  are all unconfirmed.
- Gemini's handling of the exact prompts written for Claude has not been
  compared side-by-side; behaviour may differ (verbosity, refusals,
  formatting drift) even though the prompts were not reworded.
