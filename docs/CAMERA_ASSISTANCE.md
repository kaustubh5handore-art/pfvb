# PFVB Camera & Scene Assistance Framework (V2 Phase 7)

The camera-based features share one architecture. This document is the
contract; the code is the implementation.

## Flow (every camera feature)

```
Explicit user action (tap "Start" / "Take photo")
  → transient image processing (in-memory only)
  → existing safe AI capability (Gemini via the shared backend helpers)
  → concise result
  → visible response (+ optional spoken response per user settings)
```

## Rules (already enforced in code)

- **No automatic camera permission on app launch.** The camera starts only
  after an explicit user tap on the feature page.
- **No continuous capture by default.** Navigation's 2-second loop runs only
  while the user has started it and the page is visible.
- **No permanent image storage.** Frames and document photos are processed
  and discarded; there is no upload endpoint, no storage bucket, and no
  database write on any camera path (structurally tested in
  `backend/tests/test_camera_assistance.py`).
- **No face recognition for identity.** Access Mode's face check is
  convenience gating, not authentication (see `routers/verify.py` docstring).
- **No disability detection from images.** Model prompts describe scenes and
  documents only.
- **AI interpretation is labeled as such.** Navigation cues, document
  guidance, and money results come from the model; anything deterministic
  (session state, offline banner, error steps) is plain UI.
- **Retry/manual fallback.** Document and money flows accept manual photo
  upload; navigation retries per frame; unclear results refuse honestly
  (the money reader never guesses — tested).

## Honest capability boundaries (native-only extensions, not faked)

The browser/PWA cannot currently provide: background scene monitoring with
the screen locked, haptic turn-by-turn on par with dedicated devices,
offline on-device vision models, or OS-level camera access outside the
browser tab. These belong to a future native-shell phase and are
deliberately not faked in the PWA.

## Guarantees under test

`backend/tests/test_camera_assistance.py` covers: unclear-photo refusal,
transient-by-construction (no persistence/retry code paths), and response
clamping. Timeout behavior (504) is covered in
`backend/tests/test_gemini_timeout.py`.
