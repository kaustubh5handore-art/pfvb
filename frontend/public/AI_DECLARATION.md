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
