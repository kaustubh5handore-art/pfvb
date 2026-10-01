# PFVB V2 — Real-World Scenario Validation Matrix (V2 Phase 10)

Automated checks live in `frontend/tests/v2-scenarios.test.ts` (persona
→ engine behavior). This matrix lists what is automated, what needs a
real device, and the exact manual steps. Automation is never treated as
the final proof of keyboard/accessibility behavior.

| Scenario | Automated | Manual |
|---|---|---|
| A — blind / low-vision | voice-preferred strategy, large targets via settings | screen-reader pass on real device |
| B — deaf / hard-of-hearing | speech-output unavailable → text authoritative | visual banner visibility |
| C — non-speaking | voice unavailable → text primary | — |
| D — limited motor control | bigTargets preferred → larger controls | switch/keyboard comfort |
| E — cognitive / reading | simpleMode preferred, confirmMode | comprehension |
| F — noisy environment | voice unavailable → text fallback | — |
| G — weak / no network | online unavailable → offline intro | banner on real device |
| H — camera denied | camera unavailable → manual upload exists | real permission flow |
| I — speech output missing | same as B | — |
| J — AI timeout | covered by security/gemini-timeouts (separate) | — |
| K — returning user | onboarding flag skip | — |
| L — multilingual | 4-language catalog + Marathi matrix | real voice pronunciation |

## Judge questions

1. **"How do you know the user is blind?"** PFVB does not diagnose
   blindness. It adapts to available interaction channels and explicit
   preferences (`screenReader` is always `unknown`).
2. **"What if the user cannot touch the phone?"** Keyboard, accessible
   controls, voice where supported, and host-platform accessibility
   support. A native shell can go deeper later.
3. **"What if the user cannot hear?"** Every spoken message is also
   on-screen text; captions and sound alerts are visual/vibration.
4. **"What if the user cannot speak?"** Voice is optional — text, quick
   actions, keyboard, and accessible controls complete every task.
5. **"How do you recognize the user?"** Authentication is separate from
   interaction: anonymous session credentials today; platform
   authentication (passkeys) is the future path. No voiceprints.
6. **"What if AI fails?"** Deterministic routes and honest failure —
   navigation keeps its local motion pre-alert; Ask errors are plain
   and actionable; nothing fabricates certainty.
7. **"How does Dora avoid opening the wrong tool?"** Question-shaped
   utterances route to Ask (multilingual markers included); typed
   actions are a closed registry; keyword collisions are covered by
   tests.
8. **"Does PFVB record the user?"** No persistent audio recording, no
   voiceprint storage, no capability history. Camera/mic use is
   explicit and permission-gated.

## Manual pass before wide release (real device)

1. Tab / Shift+Tab / Enter / Space / Escape across Home, menu, Dora,
   /assist, one feature page, and the Accessibility Center.
2. Camera + microphone permission grant and deny on Navigate and Ask.
3. Grievance file → history on production.
4. One production backup run + restore drill (Phase C runbook).
