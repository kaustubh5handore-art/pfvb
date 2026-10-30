# PFVB — Gaze & Gesture Device Validation Checklist (Phase 16)

Unit tests prove CODE PATHS under a fake camera, fake model, and fake clock.
They do **not** prove camera accuracy, lighting tolerance, or real hardware
behavior. Every scenario below is a manual run on physical hardware, recorded
device by device. **No scenario here is claimed as passed until a human
checks it on that device.** The automated column says what the test suite
already pins so a manual run can focus on what automation cannot see.

Result format per scenario: `[ ] pass  [ ] fail  device/browser: ______`
(fail → note what you observed in the notes line).

## Real-browser & webcam validation quickstart (Phase 15)

### Verified local startup (evidence: LOCAL BUILD, this phase)

`npm run build` output served by `npm run start -- -p 3010`: `GET /settings`
→ 200 with server-rendered "Accessibility Center", "Gesture control" and
"Gaze control" sections including `role="switch"` toggles; `GET /` → 200.
Live camera inference after hydration is WEBCAM evidence — NOT RUN.

1. `cd frontend`
2. Start the app — either dev: `npm run dev`, or production (recommended for
   validation): `npm run build` then `npm run start -- -p 3010`.
   - Port 3000 may be occupied by other local apps — pick a free port with
     `-- -p <port>`.
   - Camera APIs require a **secure context**: `localhost` is fine;
     validating from another device needs HTTPS (do not weaken this).
3. Open `http://localhost:3010/settings` — the Accessibility Center.
4. No backend or credentials are needed for gaze/gesture validation: the
   panels read/write localStorage settings only. (Dora chat uses
   `NEXT_PUBLIC_BACKEND_URL`; it is out of scope for camera validation.)
5. First **Start** needs internet: MediaPipe WASM + gesture model +
   FaceMesh script and `peekr.onnx` load from version-locked public CDNs
   (overridable via `NEXT_PUBLIC_MEDIAPIPE_WASM_URL`,
   `NEXT_PUBLIC_GESTURE_MODEL_URL`, `NEXT_PUBLIC_FACE_MESH_SCRIPT_URL`,
   `NEXT_PUBLIC_FACE_LANDMARKER_MODEL_URL`, `NEXT_PUBLIC_PEEKR_MODEL_URL`).
   Offline → Start fails with the panel's honest error status, never a hang.

### How the controls work (verified in source, not assumed)

- Each panel's `role="switch"` toggle ships **OFF** (`gestureControl` /
  `gazeControl` default `false`): no UI, no camera, no inference until the
  switch is turned on.
- The browser's camera-permission prompt appears **only when Start is
  pressed** — never at page load.
- Gaze Start → `STARTING…` → `CALIBRATING` with "Calibration N of 9 — look
  at the … corner (P%)" plus a large dot fixed at that corner; after nine
  targets → `ON`. Calibration lives in memory for the session only.
- Gesture vocabulary: open palm = stop · thumb up = confirm · pinch =
  select · swipe = next/previous. (Phase 16 honesty: with **no active
  task** — e.g. on /settings — open palm pauses the gesture session itself,
  thumb up is shown as ignored-with-reason, pinch activates the focused
  whitelisted control, and swipe is a shown no-op. With an active task the
  original task-command routing is unchanged.)
- Buttons: **Start / Pause / Resume / Stop**; gaze adds **Recalibrate**.
  Turning the switch off, unmounting the page, or hiding the tab also
  stop/pause cleanly (page-hidden auto-pauses).
- Failure reporting: permission denial → `ERROR` + role="alert" message
  naming the cause; track loss → `ERROR` "Camera stopped unexpectedly…";
  a persistent gesture-inference failure → one-shot `DEGRADED` alert
  (camera stays on); gesture frame stall → `DEGRADED` "Camera frames
  stopped arriving…"; gaze frame stall → dwell cancelled + stale-gaze
  watchdog message; recoverable cases return to `ON` on the **same run**.
- Keyboard fallback: Tab/Enter/Space on the visible buttons always work
  (native browser behavior), with or without a camera. The optional
  keyboard control adapter (Enter/Space on a focused `[data-pfvb-control]`
  target, Escape = cancel, ArrowRight = next for the active task) activates
  only with the lab setting `controlEnabled: true` in localStorage — it
  has no UI toggle and ships `false`.

### Phase 16 — what was actually broken on /settings, and what changed

A real user test found camera Start/permission/status all PASS but **zero
interaction**: gestures (thumbs-up, open palm) were never recognized as
actions and looking upper-left produced no reaction. Source tracing found
the root causes (all in the interaction layer AFTER recognition — the
camera/freshness/inference layers from Phases 8–15 were working):

| # | Root cause (source-verified) | Fix |
|---|---|---|
| ZD1 | Gaze hit-testing resolves `[data-pfvb-control]` under the dwell point — **`/settings` had zero such elements**, so dwell could never accumulate (`Looking at: —` forever) | The panels' own Start/Pause/Resume/Stop/Recalibrate buttons now carry `data-pfvb-control` ids |
| ZD2 | Even a completed dwell missed the closed target registry (panel buttons were not registry targets) and the gateway needs Dora mounted (deferred otherwise) | New opt-in whitelist (`lib/control/domTargets.ts`): a dwell on a whitelisted control natively `.click()`s it — the exact path a mouse click takes |
| GD2 | PINCH required a focused `[data-pfvb-control]` element — none existed on /settings | Same DOM-native fallback for pinch (focus the control with Tab first, then pinch) |
| GD3 | OPEN_PALM cancel / SWIPE next/previous are target-less task commands — with no active task the gateway returns an honest no-op | OPEN_PALM ("stop") now **pauses the gesture session** when no task is active (reversible via Resume); swipe stays an honest no-op with the reason shown |
| GD1 | THUMB_UP without a pending confirmation was dropped **silently** (no status emit at all) | Still never fires without a confirmation (by design) — but the panel now shows exactly why: "thumb up — THUMB_UP ignored — no gesture-confirmable confirmation is pending" |
| ZD3 | Each adapter REPLACED the enabled-remote-modality list on start, so running gaze+gesture silently disabled the other at the safety gate | Additive `enableRemoteModality`/`disableRemoteModality` per adapter |

New honest diagnostics (privacy-safe: text + tallies only, no landmarks,
no scores, no video): the gesture panel shows a **Last event** line and
**Recognized · Activated · Ignored** counters; the gaze panel shows a
**Last action** line next to "Looking at:". A recognized-but-dropped
gesture or a refused dwell is never silent anymore.

### Phase 16 interaction validation (P11–P15) — ALL NOT RUN

These scenarios exercise the NEW interaction loop on `/settings`. Fill
`[ ] pass  [ ] fail  device/browser: ______` + notes per scenario.

**P11 — gaze dwell activates a panel control (the "looked, no reaction" fix)**
- Prereqs: quickstart steps; Gaze switch ON; front camera idle.
- Actions: press Gaze **Start** → complete the 9-point calibration → after
  `ON`, **look at the Gesture panel's Start button** (bottom-left of the
  page when both switches are on) and hold still ~1.1s.
- Expected: while looking, `Looking at:` shows the control (not `—`); after
  the dwell, the **Last action** line reads "dwell activated native control
  (Start gesture control)", the browser camera prompt appears (gesture
  Start was clicked natively), and `Recognized/…` gesture panel status
  turns ON. Looking at the **Stop** button and holding then stops gaze's own
  session (`Last action: … (Stop gaze control)`, state OFF).
- Failure symptoms: `Looking at: —` while clearly on a button (mapping
  problem); `Last action: dwell on "…" — …` refusal reason (disabled/
  missing element); dwell completes but nothing happens (activation path).

**P12 — open palm pauses the session with no active task**
- Prereqs: Gesture switch ON and started (no Dora/journey task active —
  stay on /settings).
- Actions: show an open palm to the camera and hold ~1s.
- Expected: state → `PAUSED`, message "Open palm — no active task; gesture
  session paused. Resume to continue."; **Last event** shows "open palm —";
  counters show Recognized ≥1, Activated 0. Press **Resume** → ON again.
- Failure symptoms: nothing at all (recognition/classifier problem — check
  `Detected:` line changes to "open palm" first); state stays ON (pause
  fallback not reached — check the Last event line for the gateway reason).

**P13 — thumb up is honest about why it does nothing**
- Prereqs: gesture session running on /settings (no pending confirmation).
- Actions: show a thumbs-up and hold ~1s.
- Expected: `Detected: thumb up` AND **Last event** "thumb up — THUMB_UP
  ignored — no gesture-confirmable confirmation is pending", counters
  Recognized 1 · Activated 0 · Ignored 1. (Thumb-up ONLY confirms a
  pending gesture-confirmable flow elsewhere — never a blind action.)
- Failure symptoms: `Detected: —` while holding the pose (classifier —
  try better lighting / full hand in frame); silence with no Last event
  line update (status surfacing regression).

**P14 — pinch with keyboard focus activates the focused control**
- Prereqs: gesture session running; click (or Tab to) the Gaze panel's
  **Pause** button so it is `document.activeElement`.
- Actions: perform a pinch (thumb+index tips together) and hold ~0.5s.
- Expected: **Last event** "pinch — PINCH activated native control (Pause
  gaze control)"; gaze session pauses (its button swaps to Resume).
- Failure symptoms: "PINCH with no focused registered target" (focus was
  lost); "… not in the DOM control whitelist" (wrong element focused).

**P15 — both modalities at once stay independent**
- Prereqs: start Gaze (complete calibration), then start Gesture.
- Actions: verify gaze still updates `Looking at:` AFTER gesture started;
  then pause gesture and verify gaze dwell still activates; stop gaze and
  verify gesture keeps running.
- Expected: no modality silently dies when the other starts (the Phase 16
  ZD3 fix). Stopping one never disables the other's safety-gate entry.
- Failure symptoms: after starting the second modality, the first shows
  `Last action: … blocked: modality disabled: …` or stops reacting.

### Phase 16.1 — gaze calibration stuck at "1 of 9, 0%": root cause & fix

A follow-up user test on `/settings` (Edge/Chrome) found gaze Start and the
webcam preview working, but **calibration never advanced**: status stayed
`CALIBRATING — Calibration 1 of 9 — 0%`, `Looking at: —`, forever. Full
pipeline trace (video → presented frame → FaceMesh → crops → worker →
`onGaze` → freshness → sampling → fit → hit-test → dwell → dispatch) located
the FIRST dead boundary:

| Stage | Verdict | Evidence |
|---|---|---|
| Camera + preview (core.js gUM → srcObject) | WORKS | user saw the webcam preview; `CALIBRATING` state proves the worker's `modelLoaded` → `onReady` chain fired |
| FaceMesh script + pump (eyetracking.js) | works up to worker post | `startInference` force-sets `continueProcessing`; send-failure budget would surface as error, not a silent freeze |
| **Worker `session.run()` feeds** | **DEAD — root cause** | vendored `worker.js` fed the model's third input as **`kpsTensor`**; the pinned `peekr.onnx` declares it **`kps`** (upstream feeds `kps:`). onnxruntime-web 1.30 validates feeds and throws **`input 'kps' is missing in 'feeds'.`** on EVERY frame → worker replies `{error}` → the main thread settles the slot without delivering → `onGaze` NEVER fires |
| Adapter sampling / freshness / fit / dwell | never reached | zero `onGaze` deliveries → zero calibration samples → step stuck at 0 |

Why it survived until now: Phase 14's fake ONNX runtime accepted ANY feed
names, and its protocol test W4 even **pinned the wrong names as the expected
contract**. The real ORT validation was never exercised.

**Fix (smallest justified, all safety properties preserved):** `worker.js`
now feeds `kps: kpsTensor` — upstream parity; the main-thread payload key
(`kpsTensor`, posted by eyetracking.js) is unchanged and only REMAPPED at the
feed boundary. Freshness gating, generation fencing, request serialization,
send-failure recovery, invalid-coordinate rejection, dwell cancellation on
stale gaze, camera ownership and a11y behavior are untouched.

**Regression proof (AUTOMATED UNIT, this phase):** the fake runtime now
declares the model's real inputs (`input1, input2, kps`) and validates feed
names exactly like ORT 1.30. Re-introducing the typo (`MUTATION`, reverted,
0 residue) turns **7 of 9** protocol tests red with the exact production
error `input 'kps' is missing in 'feeds'.` — including the new **W9** test
that pins the remap. Adapter-side: new **D1–D4** tests pin the stage
diagnostics (see below).

**New honest diagnostics (privacy-safe — COUNTS only, never video,
landmarks, or coordinates):** the gaze panel now shows a
**Pipeline** line — `N gaze frames · N samples · N stale dropped · N
invalid dropped` — fed by opt-in throttled adapter emissions
(`collectDiagnostics`, ~500ms) plus `getDiagnostics()`. A stuck calibration
showing **all zeros** proves results never reached the adapter (worker/
transport); frames>0 with samples=0 points at the freshness gate or
coordinate validity instead.

### Phase 16.1 retest (P16–P20) — ALL NOT RUN

**P16 — calibration progresses and completes**
- Prereqs: quickstart steps; Gaze switch ON; front camera idle; face well lit.
- Actions: press Gaze **Start** → look at the highlighted target and hold.
- Expected: the `Calibration N of 9` line ADVANCES through all 9 targets as
  you hold on each (~30 samples each, a few seconds per point), then state
  → `ON` ("Gaze Control is on. Calibration complete." or an honest imprecise
  advisory). The **Pipeline** line shows samples climbing (never all zeros).
- Failure symptoms: still frozen at 1 of 9 with **Pipeline all zeros**
  (worker/transport still dead — check the browser console for
  `Worker error:`); samples climbing but step not advancing (sampling gate).

**P17 — dwell selects a control after calibration**
- As P11, post-fix: look at a `[data-pfvb-control]` button, hold ~1.1s.
- Expected: `Looking at:` names the control during the hold; **Last action**
  confirms the activation.

**P18 — stop/restart returns to a working calibration**
- Actions: Stop → Start again; complete calibration again.
- Expected: second run calibrates and reaches ON; Pipeline counters restart
  from zero (they reset per run/recalibration).

**P19 — recalibrate restarts counts and sampling**
- Actions: press **Recalibrate** mid-run.
- Expected: back to `Calibration 1 of 9`, Pipeline counters zeroed, samples
  climb again as you hold on the first target.

**P20 — frozen-frame honesty still holds (Phase 12 invariants intact)**
- Actions: cover the camera lens mid-run (or use the Phase 12 stall
  recipes).
- Expected: stale-dropped counter climbs, dwell cancels (no selections from
  a frozen picture), stale-gaze watchdog message appears — never a silent
  freeze, never a fake success.

### Phase 16.2 — gaze frames flow but no target is ever selected: root causes & fixes

A follow-up user test (post-16.1) on `/settings` found the pipeline ALIVE —
`ON` after calibration, `Pipeline: 326 gaze frames · 270 samples · 1 stale
dropped · 0 invalid dropped`, preview live — but **`Looking at: —`
permanently**: looking at any control produced no target, no dwell, no
action. Counter meanings (exact): **gaze frames** = worker results delivered
to the adapter (any stage); **samples** = calibration samples accepted (only
counted during calibration — 270 = 9 points × 30); the difference is
pre/post-calibration running frames. The trace found the coordinate contract
broken AFTER the fit:

| # | Root cause (source-verified) | Fix |
|---|---|---|
| D-A | **Screen-basis vs viewport-basis mismatch — the primary cause.** The vendored `moveCalibratedDot` multiplies by `screen.width/height` (whole physical screen); the adapter normalized by `window.innerWidth/innerHeight` (the window viewport). On any windowed browser (window chrome, scrollbars, zoom, DevTools — i.e. always) every mapped point is systematically stretched toward bottom-right: gaze at a control lands elsewhere, `elementFromPoint` finds no `[data-pfvb-control]`, `Looking at: —` forever while ON and counters climb. | Single conversion boundary `screenPxToViewportPx` (divides by screen size when reported; passthrough when 0, e.g. jsdom/test fakes) applied in the fit's residual AND the runtime mapping — the one place the two bases meet. Vendored calibration.js stays verbatim. |
| D-B | The grid-LS fit computed intercepts from free least-squares slopes, then reused them with grid-searched `coef(dist)` — a slope/intercept basis mismatch (upstream co-adapts all three jointly); the 10-value dist grid also quantized the slope. | Upstream-parity joint multi-start gradient descent (forward differences, mid-walk best, starts `[60,40,80,120,160,200]`, 1000 iters, lr 0.5/0.1, tol 1e-8) in normalized space, PLUS a documented exact 1-D refine (golden-section on dist with closed-form LS intercepts — PFVB has no user distance input, upstream's first start; without the refine the walk crawls ~1.5cm per 1000 iters and a consistent calibration tens of cm from every start lands tens of px off). |
| D-C | No settle window after each target advanced (upstream: 1s `calibrationDotReady`): the first frames of every new point are the user's TRANSITION (head mid-turn, Kalman slewing) and contaminated each point's 30-sample average → biased fit. | `calibrationSettleMs` (production default 1000ms) — fresh frames inside the window are dropped and counted (`droppedSettle` in the Pipeline line); window re-arms on every advance and at start/recalibrate. |
| D-D | `ON` was claimed even when the fitted mapping was demonstrably unusable (non-finite residual → "~∞px" message with state ON; very large residual → ON + advisory only). | Honest classification after the fit: residual non-finite OR > 15% of the viewport diagonal (`RESIDUAL_FAIL_RATIO`) → new state **`invalid`** ("CALIBRATION FAILED") with a recovery instruction; the mapping is discarded (never used for gaze). 5–15% stays ON with the existing imprecise advisory. `Recalibrate` is enabled from `invalid` (it IS the recovery path) and returns to `CALIBRATING`. |
| T6 | `Looking at: —` could not distinguish "no gaze output" from "gaze output but no target under it", and the mapped position was invisible — a spatial-mapping defect was undiagnosable from the UI. | Opt-in local diagnostic: the adapter emits the REAL mapped point (`gazePoint`, viewport fractions, PRE-clamp, `outOfViewport` flag; never invented/smoothed; cleared on stale/invalid frames and lifecycle transitions); the panel's "Show gaze position cursor" checkbox (default OFF) renders an aria-hidden cursor + honest text: waiting for gaze output / inside this window / outside this window. No accuracy claim anywhere. |

**Regression proof (AUTOMATED UNIT, this phase):** **K1** drives the full
calibration→fit→runtime path through the REAL vendored `calibration.js` with
a screen≠viewport override (2048×1536 vs the 1024×768 jsdom window); raw
coordinates are solved by bisection against the real mapping as an oracle
(no formula duplicated) and the resolved dwell points must land within 2%
of the viewport targets. **MUTATION** (conversion neutered to a passthrough,
reverted, 0 residue): K1 fails — and fails as `invalid`, because the
residual (honestly measured through the broken basis) now exceeds the fail
threshold: the honesty machinery catches the defect the old code hid.
**K3** pins that the joint fit recovers dist≈90 (±5) from data generated at
dist 90 — a value the old 10-value grid could never return. **K4** pins the
settle window (drops counted, re-armed per point). **K5** pins invalid →
Recalibrate → running → dwell. **K6** pins the gazePoint diagnostic
(present/cleared/out-of-viewport/absent when off). Panel tests pin
`CALIBRATION FAILED` + alert + reachable Recalibrate + cursor vocabulary.

### Phase 16.2 retest (P21–P25) — ALL NOT RUN

**P21 — dwell selects a control at EVERY viewport position (the D-A fix)**
- Prereqs: quickstart steps; window NOT full-screen (the production
  condition); Gaze switch ON; complete calibration → `ON`.
- Actions: look at controls in the four viewport quadrants + center (e.g.
  the two panels' Start/Stop buttons at top-left/bottom-left, toggle
  switches mid-page) and hold ~1.1s each.
- Expected: `Looking at:` names EACH control during the hold (not `—`);
  Last action confirms the activation. Optionally enable "Show gaze
  position cursor": the dot sits under your gaze on the control.
- Failure symptom: `Looking at: —` while clearly on a button, or the cursor
  systematically offset toward bottom-right (conversion not effective in
  that browser).

**P22 — calibration is precise enough to select (joint fit + settle)**
- Actions: during calibration, move your head between targets only AFTER
  the dot settles; complete all 9 → `ON` without an imprecise advisory
  (a mild advisory with working selections is acceptable).
- Expected: post-calibration selections land on the intended control at
  center AND corners; the Pipeline line's "settling dropped" counter may
  tick while you move between targets (transition frames rejected).

**P23 — honest calibration failure and recovery**
- Actions: start calibration in a very dark room or with the camera
  covered after the permission prompt; complete the 9 points with garbage
  (or obstructed) gaze.
- Expected: state → `CALIBRATION FAILED` (role=alert) with a "press
  Recalibrate" recovery instruction — NEVER `ON`. Recalibrate →
  `CALIBRATING` again; with good conditions, calibration then reaches `ON`
  and selections work.
- Failure symptoms: `ON` after garbage calibration (D-D regression);
  Recalibrate unreachable from the failed state.

**P24 — gaze position cursor honesty (T6)**
- Actions: enable "Show gaze position cursor" before Start; calibrate;
  look around; then cover the camera mid-run.
- Expected: cursor follows gaze (mapped position, not smoothed magic);
  "outside this window" when you look far off-axis; after covering the
  camera, "waiting for gaze output" and the cursor disappears (never
  lingers). Turning the checkbox off hides cursor+line instantly.

**P25 — Phase 16.1/12 invariants still hold post-16.2**
- Actions: repeat P18–P20 (restart, recalibrate, frozen-frame honesty).
- Expected: unchanged behavior; Pipeline line now also shows the
  "settling dropped" counter (0 while steady on a target).

### Phase 16.3 — real calibration fails at ~336px: evidence design & confirmed defects

A follow-up user test on the Phase 16.2 build found the honest failure
machinery working as designed — `CALIBRATION FAILED`, **~336px mean error**
(the fit's in-sample residual, measured through the real mapping path — for
a ~1920×1080 viewport the 15% fail line is ≈330px, so that fit genuinely
crossed the unusable threshold) — plus a screenshot showing
`Calibration point 3 of 9 … (0%)`. What the aggregate counters (326 frames /
270 samples) CANNOT establish is WHICH of the candidate causes produced the
336px: whether the model's raw outputs responded at all across the nine
targets (A), varied but fit badly (B), were transition-contaminated or
mis-associated (C), carried a coordinate inconsistency (D), a residual bug
(E), or a display bug (F). Phase 16.3 therefore added the per-target
numerical evidence needed to classify the NEXT real calibration, and fixed
the defects the audit confirmed.

| # | Finding (source-verified) | Action |
|---|---|---|
| F-1 | **CONFIRMED DISPLAY DEFECT: calibration progress was HARDCODED to 0.** Every calibration status emission (`start`, point advance, watchdog diagnostics, pause-restore) carried `progress: 0` — no code path ever showed accepted work, so the panel's "(0%)" at point 3 was literal, not a rendering quirk. | `currentCalibrationStatus()` computes real progress (accepted samples for the current point / 30) and a real `phase` (`settling` while the settle window holds frames back, `collecting` otherwise); emitted on every accepted sample so the progress line always corresponds to actual accepted calibration work. Pre-fit emission now says "Fitting calibration…" (honest stage). Panel renders "(settling — hold still)" / "(collecting N%)". |
| T3 | **NO PER-TARGET EVIDENCE EXISTED.** One mean raw pair + one global residual cannot distinguish hypotheses A–E on real hardware. | Opt-in `collectCalibrationDiagnostics` (session-local): per target — index, name, viewport-fraction target, viewport-px target, accepted samples, exact fit-input mean raw, median raw, MAD (robust spread), the REAL mapping's predicted viewport px, expected px, and per-point residual; plus fit parameters, mean residual, the rejected verdict, and calibration-phase rejection counters. Raw sample sequences are discarded at each point's completion (≤30 pairs held only while a point is open); the whole bundle clears on start/recalibrate/stop; absent values stay `null` (never zero); never labeled confidence/accuracy; never persisted or transmitted. Panel: "Show per-target calibration numbers" checkbox (default OFF). |
| T4 | **ROOT CAUSE OF THE 336px REMAINS UNDETERMINED from the historical aggregates — honestly so.** E (residual math) is excluded for the tested code path (M2 recomputes per-point residuals independently through public APIs; K1 pins the mapping path). F was partially confirmed (progress, fixed). A vs B vs C vs a model-level direction/mirror inconsistency CANNOT be separated from "270 samples + 336px" alone — sample count says nothing about whether raws VARIED across targets. | The M2/M3/M6 evidence shapes now discriminate on the next webcam retest: **A** = medians nearly identical across all 9 rows (cross-target range ≈ within-point MAD), residuals all large; **B** = medians clearly separated per target but mapped ≠ target systematically; **C** = elevated MAD / mean-vs-median divergence (M6's signature) and a high settling counter; **D (model direction)** = medians vary but in the wrong direction vs the targets. If the real retest shows A, the honest conclusion is a MODEL OBSERVATION LIMITATION — no coordinate-fit change can fix it, and none was made. |

**Regression proof (AUTOMATED UNIT, this phase):** **M1/M1b** pin real
progress + the settling/collecting phases (RED proof: hardcoding
`progress: 0` — the old contract — fails both; reverted, 0 MUTATION
residue). **M2** drives a full calibration through the REAL vendored
`calibration.js` (K1's screen≠viewport override + bisection oracle) and
recomputes every per-point residual independently via public APIs —
mean = fed raw, median = mean, MAD = 0 for constant feeds; fit accepted,
residual <20px. **M3** pins that a REJECTED fit still records every
point's predicted-vs-expected (the classification evidence) while gaze
never runs on the discarded mapping. **M4** pins session-locality (absent
before any point — never a fabricated empty bundle; cleared on
recalibrate AND stop). **M5** pins opt-out default (no status ever carries
the bundle). **M6** pins the contamination signature: one wild sample
skews the mean (the fit input) while median and MAD stay clean. Panel
tests pin the settling/collecting vocabulary, the opt-in table, absent
values rendering as "unavailable", and the REJECTED verdict line. Full
suite: 528/528.

### Phase 16.3 retest (P26–P28) — ALL NOT RUN

**P26 — per-target evidence capture (the classification run)**
- Prereqs: quickstart; window NOT full-screen; Gaze ON; check "Show
  per-target calibration numbers" BEFORE Start.
- Actions: complete a normal calibration while steady, good lighting,
  moving only after each target settles.
- Expected: during collection the progress line shows
  "(collecting N%)" rising per point and "(settling — hold still)" after
  each advance; after point 9 the table shows 9 rows (n=30 each) and a
  fit summary. RECORD THE TABLE (it is session-local and disappears on
  Stop/Recalibrate): median raw per row + the per-point residuals are the
  numbers that classify the failure — compare the 9 medians: all nearly
  identical → hypothesis A (model not responding — report back, no fit
  change can help); clearly different but wrong directions → model-level
  direction issue; separated and well-directioned yet residuals large →
  B/C territory (check the settling counter and MAD values).

**P27 — failed calibration keeps its evidence**
- Actions: repeat P23 (garbage/dark calibration) with the numbers
  checkbox on.
- Expected: `CALIBRATION FAILED` AND the table still shows all 9 rows
  with mapped-vs-target predictions (rejected verdict in the fit line) —
  that table is exactly the evidence to report. Recalibrate clears it
  (fresh session).

**P28 — Phase 16.2/16.1 invariants still hold post-16.3**
- Actions: repeat P21–P25 (selections at all positions, honest failure
  + recovery, cursor, restart/recalibrate/frozen-frame honesty).
- Expected: unchanged behavior except the calibration line now shows real
  progress/phases instead of "(0%)".

### Phase 16.4 — reconciling the per-target residuals (user table, Edge)

A complete real calibration (Edge, `/settings`) produced the 9-row
per-target table with fit **52cm / 362px / REJECTED**. Reconciliation of
the displayed numbers against the production source:

| Point | Shown residual | From its own pair hypot(mapped−target) | Verdict |
|---|---|---|---|
| 1 top-left | 244 | 243.66 | ✓ (±1 display rounding) |
| 2 top-center | 435 | 435.08 | ✓ |
| 3 top-right | 1038 | 1038.04 | ✓ |
| 4 center-left | 51 | 51.66 | ✓ (±1 — residual stored unrounded, coords displayed rounded) |
| 5 center | 110 | 110.17 | ✓ |
| 6 center-right | 376 | 375.73 | ✓ |
| 7 bottom-left | 436 | 435.95 | ✓ |
| **8 bottom-center** | **151** | **434.55** | **✗ GROSS inconsistency (284px)** |
| 9 bottom-right | 131 | 131.55 | ✓ (±1) |

**Aggregate check:** mean of the nine SHOWN residuals = **330.2** ≠ the
reported 362. Mean recomputed from the nine PAIRS = **361.8 ≈ 362** — the
reported aggregate is consistent with the coordinate pairs (bottom-center
contributing ~435), NOT with the displayed 151.

**Source verdict (T2):** the adapter sets `mappedViewportPx` and
`residualPx` **together** from the same `vx,vy` and the same
`targetViewportPx` (one record, one arithmetic), and `fitCalibration`'s
aggregate averages the same mean-raw mappings through the same fit
params — the code **structurally cannot** emit 151 beside that pair, and
the 362 aggregate corroborates that the real bottom-center residual was
~435. The screenshot's 151 is therefore a **transcription/read artifact,
not a production defect** — no math was changed. Two genuine
reconciliation improvements WERE justified and shipped:

1. **Panel now displays the mean raw (the exact fit input) alongside the
   median** — previously only the median was shown while `mapped`/`residual`
   derive from the mean; for an outlier-contaminated point (M6's signature)
   a user could not reconcile the mapped coordinates from the displayed
   numbers. **R2** pins the display.
2. **R1 regression test** (production bundle, real vendored mapping,
   screen≠viewport override): every per-point `residualPx` must equal
   `hypot` of its OWN stored pair exactly; the aggregate must equal their
   mean (±rounding); targets must be in registered order in the runtime's
   viewport basis; and consistency must HOLD when mean ≠ median (the
   residual always derives from the mean-mapped fit input). **RED proof:**
   mutating the residual to compare against the viewport center fails R1;
   reverted, 0 MUTATION residue.

**Top-right raw anomaly (T3) — documented, cause NOT established:**
top-row rawX medians were 0.539 / 0.418 / **0.554** — the third breaks the
otherwise clean left→right decrease (left col ≈0.536, center ≈0.437, right
ex-TR ≈0.408). Association is structurally locked to the displayed target
(the same `calibrationStep` drives the panel dot and the sample bucket);
delayed frames can cross a boundary only through the fixed 1s settle
window (time-based, not content-aware — a documented limitation), but a
median of 0.554 requires ≥15 of 30 samples off-pattern — not a couple of
stragglers. Possible explanations (user glanced away/moved for half the
window, pose/lighting failure at that corner, genuine model noise at that
extreme) **cannot be separated from the screenshot alone** (the spread/MAD
column was not captured). No correction was invented.

**Model-response observation (T3 context, honest):** the raw outputs ARE
spatially responsive — rawY is cleanly monotonic top→bottom
(0.055→0.123) and rawX decreases left→right excluding TR — but the
amplitude is very small (ΔrawY ≈0.068, ΔrawX ≈0.128 across the full
grid). Small amplitude ⇒ large mapping gain ⇒ per-point raw noise
amplifies to hundreds of px (TR's ~0.15 rawX error ⇒ ~1000px, matching
its 1038px residual). This is a **model-level observation limitation**
of the Peekr gaze head at this setup — no coordinate-fit change can fix
low signal amplitude, and none was made; the 362px rejection was honest.

### Phase 16.4 retest (P29) — NOT RUN

**P29 — residual self-consistency on real hardware**
- Actions: repeat P26 (per-target evidence capture) after this build;
  for any two rows, verify `residual ≈ hypot(mapped − target)` from the
  displayed integers (±2px display rounding is expected); verify the fit
  line's mean residual ≈ the mean of the nine row residuals (±2px).
- Expected: every row internally consistent (R1 now pins this in
  automation — a real mismatch would indicate a new defect to report);
  record the top-right row's **spread** column this time (it
  distinguishes a noisy-but-valid point from a sustained wrong-gaze
  window).

### Phase 17 — voice-guided face positioning & audio-first calibration

**Root cause of the pre-Phase-17 gap (from source).** Gaze setup was
visual-only: the panel showed text + a corner dot, and the app's voice
architecture (`useVoiceOutput` / `useCloudVoice` / `deliver`) was never
connected to the gaze lifecycle — a blind user had no spoken camera-ready,
face-positioning, per-point, or verdict feedback at all. Phase 17 wires
the adapter's evidence-gated `GuidanceEvent`s into a local guidance
engine speaking through the EXISTING `useVoiceOutput` pipeline (language,
rate and chosen voice honored; **no cloud/Sarvam** — spoken setup must
work with no network).

**Exact face-positioning signals used (T3).** The vendored Peekr pipeline
already runs MediaPipe FaceMesh (`selfieMode: true`, refineLandmarks,
maxNumFaces 1). A documented deviation (#7 in `eyetracking.js`; pass-through
#3 in `core.js`) extracts a **normalized selfie-mode face bounding box**
(center + size from one min/max pass over the landmarks this module already
holds) and reports it — or `null` when no face — through an optional
`onFace` callback. **No landmarks, pixels or images leave that function;
nothing is stored or transmitted.** The pure evaluator
(`facePositioning.ts`) reduces a short window of recent bbox centers to:
`no-face`, `face-left/right/top/bottom` (position vs frame center, larger
normalized deviation wins — never two contradictory directions),
`face-unstable` (centered but recent-center spread over tolerance), and
`face-ready` (centered + stable for a short streak). Directions are in the
USER'S OWN body frame: selfie-mode small x = the user's own left → the
instruction is "move your face slightly right". **Honest limits:** no
head-pose metric is invented (the model has landmarks but the pipeline has
no reliable pose head); no lighting classification is claimed — an absent
or off-center face is reported as exactly that, with generic recovery
phrases.

**Spoken guidance states and phrases (English catalog; Hindi/Marathi/
Tamil texts + roman fallbacks ship in `gazeVoiceGuidance.ts`).**
camera-started ("Camera started. Position your face in front of the
camera."), face conditions (no-face → "Move into the camera view.";
face-left → "Move your face slightly right."; face-top → "Move your face
slightly down."; unstable → "Keep your head steady."; ready → "Face
positioned. Keep your head steady."), per-point ("Point N of 9. Look
toward the {upper-left…lower-right} area of the screen and hold still."
— direction words derived from the ACTUAL `PEEKR_CALIBRATION_TARGETS`
names, same order as the visual dots), advance ("Point N complete. Now
look toward the {dir} area and hold still." / "Point 9 complete. Fitting
calibration."), verdicts ("Calibration completed successfully." /
imprecise variant that never claims clean success / "Calibration could
not be completed. Keep your face steady and try again." — spoken only
after the production residual gate decides), dwell ("Target detected.
Hold your gaze to select." — transition-only; "Selection complete." /
"Not selected." — only after the dwell completed and the pipeline
decided), lifecycle (paused / stopped / camera-lost, the last two as
interrupt phrases).

**Calibration sequence & honesty (T5/T6).** Point announcements fire at
the SAME production transitions that move the visual dot (start,
`calibrationStep` increments, recalibrate) — same target array, one
sequence for eyes and ears. A point is announced complete only after its
30 accepted samples; success is announced only after `fitCalibration`
accepts the mapping (the 15% residual gate is untouched); a rejected fit
speaks the failure phrase and the `invalid` state with Recalibrate as the
recovery path. Raw pixel numbers are never spoken (visual diagnostics
only).

**Cancellation & anti-repetition (T4).** The engine holds **no timers and
no listeners** — dedupe/cooldowns are pure timestamp arithmetic (face:
same condition repeats only after 6s, any change after a 1.5s min gap;
discrete events 1.5s; dwell-target 2s). `cancel()` (stop/pause/error/
unmount/language change) flushes queued speech and clears conversational
state; `dispose()` is terminal. The adapter gates every emission on live
session state — a dead session's callbacks speak nothing. A guidance
consumer that throws cannot break the pipeline (best-effort try/catch).
With voice ON, guidance-adjacent live regions are demoted to
`aria-live="off"` so the screen reader never double-announces what the
TTS pipeline says (voice OFF restores the original polite regions).

**Privacy & offline (T8).** All positioning/calibration guidance derives
from local FaceMesh/fit outputs; phrases are static catalog text; no face
images, landmark sequences, coordinates or calibration data are stored,
uploaded, or spoken as diagnostics; no telemetry, no server dependency;
the cloud/Sarvam voice path is deliberately NOT used for guidance.
Ordinary setup instructions speak via the browser TTS even with no
network. **Not claimed:** audibility on any specific device, or that the
platform always has a usable TTS voice (if `speechSynthesis` is absent
the panel and keyboard controls keep working — pinned by tests).

### Phase 17 retest (P30–P36) — ALL NOT RUN

**P30 — voice-guided face positioning (WEBCAM + speakers)**
- Actions: enable Gaze + Voice guidance; Start; WITHOUT looking at the
  screen, follow only the spoken instructions (move into view, left/right/
  up/down, keep steady) until "Face positioned" + point 1 is spoken.
- Expected: every instruction matches the physical correction you actually
  needed (no mirrored left/right inversions); no instruction repeats
  within seconds while you hold position; silence between transitions.
- Record: which phrases you heard, any contradictory direction, latency.

**P31 — nine-point spoken calibration (WEBCAM + speakers)**
- Actions: continue from P30 with eyes on the task (not required to see
  the dots); complete all 9 points following voice only.
- Expected: "Point N of 9…" for each point in order (upper-left → … →
  lower-right), "Point N complete. Now look toward…" advancing exactly
  with the visual dot, then either the success phrase or the honest
  failure phrase — never both, never success after a rejected fit.
- Record: full sequence heard, any skipped/duplicated announcement.

**P32 — calibration failure announcement (WEBCAM + speakers)**
- Actions: Start calibration while deliberately looking away/moving for
  most points so the fit is unusable → observe the spoken verdict; then
  press Recalibrate and follow one honest run.
- Expected: "Calibration could not be completed…" (never "successfully");
  Recalibrate speaks the restart + point 1 again.
- Record: verdict phrase, recovery success.

**P33 — spoken target-selection feedback (WEBCAM + speakers)**
- Actions: after a successful calibration, look at a panel control and
  hold; look away mid-hold; look again to completion; repeat on a second
  control.
- Expected: "Target detected. Hold your gaze to select." once per target
  entry (not repeated while gaze stays); "Selection complete." only when
  the dwell actually fires; "Not selected." (or silence + visual reason)
  when the hold breaks early; no announcement before the dwell succeeds.
- Record: transition-only behavior, verdict timing.

**P34 — speech cancellation after stop/restart (WEBCAM + speakers)**
- Actions: mid-instruction press Stop; press Start and immediately Stop;
  Pause mid-phrase then Resume; toggle Voice guidance off mid-phrase.
- Expected: queued/current guidance stops promptly; a restart never plays
  the OLD session's remaining phrases; new session starts cleanly with
  camera-started + point 1.
- Record: any stale phrase heard after the action.

**P35 — keyboard fallback + screen-reader pass (LIVE BROWSER + SR)**
- Actions: with gaze calibration FAILED (or voice ON), navigate the whole
  settings page and start/stop/ recalibrate using only keyboard; run one
  pass with a screen reader (NVDA/VoiceOver/TalkBack) while voice guidance
  is ON, then with it OFF.
- Expected: full keyboard operability unchanged; with voice ON the SR does
  NOT double-speak the calibration lines (they are aria-live="off"); with
  voice OFF the original polite live regions return.
- Record: double-speech observed? any focus stealing (Repeat is a normal
  button)?

**P36 — guidance when offline / TTS unavailable (LIVE BROWSER)**
- Actions: with the network disabled (airplane mode / devtools offline),
  run P30–P31 — guidance must still speak (browser TTS, no cloud path).
  Then, in a browser/profile with speechSynthesis disabled or absent,
  run Start → calibrate visually → Stop.
- Expected: offline speech works identically (no cloud dependency); with
  TTS absent, every visual/keyboard control still works (no crash, no
  stuck state).
- Record: offline phrase quality; TTS-absent behavior.

### Phase 17.1 — slow gaze calibration: face gate, speech-paced targets, honest validation

**What changed (verified in source + tests, not on hardware)**

- **Face-positioning stage before any target.** Calibration now starts in
  `positioning`: the white dot is hidden and the panel shows "Positioning
  face — center your face in the camera view." Point 1 begins only after
  the evaluator's `face-ready` condition held continuously for
  `faceStableMs` (1500ms production); ANY non-ready observation restarts
  the stability clock. If no face signal ever arrives,
  `faceSignalTimeoutMs` (8000ms) falls back so the flow cannot wedge —
  no readiness is ever faked.
- **Speech-paced nine points.** Each target is announced ("Point 1 of 9.
  Look at the point and hold your gaze.") and samples are DROPPED until
  the announcement finishes + a reaction delay (800/500ms) — clicking
  through a point mid-utterance is impossible. The point then holds at
  least `minDisplayMs` (3500ms), re-prompts only after `nudgeAfterMs`
  (12000ms) of silence, and a `speechTimeoutMs` (8000ms) watchdog
  advances when TTS never calls back (voice OFF / no `speechSynthesis`
  included — pacing never depends on a live TTS).
- **Honest provisional cursor.** During calibration the local diagnostic
  cursor is BLACK and flagged `provisional: true`: it maps through the
  currently accepted fit only (≥4 collected points, residual within the
  failure threshold); before any fit exists no cursor is emitted; during
  validation it maps through the committed fit WITHOUT the provisional
  flag. The panel shows it during calibration without the diagnostic
  checkbox (running still gates it behind the checkbox — unchanged).
- **Post-fit validation pass.** After the joint fit accepts, the flow
  forks into 9 validation points (same target order) mapped through the
  fit: each requires `hitsRequired` (8) consecutive hits inside
  `radiusRatio` (0.08) of the viewport diagonal, held `minHoldMs`
  (800ms); a miss breaks the streak; `pointTimeoutMs` (12000ms) per
  point with `maxRetriesPerPoint` (1) spoken retry; retries exhausted →
  state `invalid`, fit cleared, honest "Calibration could not be
  completed…" — the success phrase is emitted ONLY after all 9
  validation points pass. The residual `imprecise` advisory (honest
  partial success) is retained.
- **Panel visuals.** White target dot (#ffffff, 4px #1a1a1a outline,
  64px, dark halo — data-testid `gaze-cal-target`, hidden while
  positioning); black cursor (#000, white outline, data-provisional);
  stage-aware progress lines ("Positioning face…", "Verifying
  calibration — look at point N of 9 and hold still (hits/8 on-target)…")
  while the collecting/settling wording stays byte-identical to the
  pre-17.1 text.
- **Legacy path intact.** Without the opt-in `slowCalibration` options
  the adapter behaves byte-identically to Phase 17 (validation defaults
  to ENABLED when the options object is provided without a `validation`
  field; `validation: { enabled: false }` turns the pass off).

**Automation (all green; RED proofs performed and reverted)** — 26 tests
in `frontend/tests/gaze-slow-calibration.test.ts` (face gate/stability
restart/timeout fallback; speech pacing, reaction + min-display + nudge +
watchdog + speech-timeout; provisional cursor truthfulness; validation
hit/miss/retry/honest-failure/imprecise; pause/resume/stop/recalibrate
hygiene; legacy no-slowCalibration byte-identity; no fabricated confidence
scan) + 6 panel tests in `frontend/tests/gaze-panel.test.tsx` (wiring,
positioning hides the target, white target styling, validation text,
black provisional cursor, running-cursor gating unchanged). RED proofs:
skipping the face-stability gate FAILED 7 tests (incl. items 1);
disabling the validation radius FAILED items 13–14 — both mutations
reverted, no residue (`grep RED-PROOF` empty).

### Phase 17.1 retest (P37–P44) — ALL NOT RUN

**P37 — face gate before any target (WEBCAM + speakers)**
- Actions: enable gaze + voice guidance; Start with your face OUT of the
  frame; then come into view centered; then wobble off-center mid-way.
- Expected: no white dot at all while positioning; the spoken/screen
  instructions match the physical correction needed; dot 1 appears only
  after ~1.5s of steady centered face (or after the 8s no-face fallback,
  which must NOT claim success); leaving center restarts the wait.
- Record: time from steady face to point 1, any early dot appearance.

**P38 — speech-paced nine points (WEBCAM + speakers)**
- Actions: complete the whole 9-point run following the spoken pace.
- Expected: each point's announcement completes before sampling starts
  (no instant point-skipping), dots hold visibly (≥3.5s each), a nudge
  comes only after long silence, and the sequence matches the source
  order upper-left → lower-right.
- Record: skipped/duplicated announcements, hold durations observed.

**P39 — provisional cursor honesty (LIVE BROWSER)**
- Actions: turn the local diagnostic cursor on; watch it across a full
  calibration.
- Expected: cursor appears only once ≥4 points have a valid fit, is
  BLACK and labeled provisional during calibration, never claims
  accuracy it does not have, switches to non-provisional during
  validation, and disappears/reverts on honest failure; with the
  checkbox off, no cursor in RUNNING (unchanged).
- Record: first-appearance point number, any cursor before a fit.

**P40 — validation pass, honest success (WEBCAM + speakers)**
- Actions: perform a careful, accurate full run; follow the validation
  phase instructions.
- Expected: "Verifying calibration…" text + spoken verification start
  after collection; 9 validation points in order; success phrase ONLY
  after all 9 (never after collection alone); progress shows real
  hit counts (n/8).
- Record: full phrase sequence, hit-count behavior near the radius edge.

**P41 — validation failure honesty (WEBCAM + speakers)**
- Actions: sabotage ONLY the verification phase (look away when
  "verifying" starts).
- Expected: one spoken retry notice for the failing point, then honest
  failure ("could not be completed"), CALIBRATION FAILED (alert) with
  per-target evidence retained, Recalibrate starts a fresh face gate.
- Record: retry notice observed, verdict phrase, recovery.

**P42 — pause/resume/stop/recalibrate mid-flow (WEBCAM + speakers)**
- Actions: pause during an announcement → Resume; pause during
  validation → Resume; Stop mid-point → Start; Recalibrate after
  success.
- Expected: resume re-announces the unfinished point (never skips it),
  validation deadlines survive the pause honestly, no stale phrase from
  the previous session plays, Recalibrate re-runs the face gate fresh.
- Record: any stale/duplicated announcement.

**P43 — no-TTS slow flow (LIVE BROWSER)**
- Actions: with speechSynthesis disabled/absent (voice guidance ON),
  run the full slow calibration.
- Expected: watchdog advances each point after its speech timeout; the
  flow completes or fails honestly; every visual/keyboard control keeps
  working (no crash, no stuck state, no fabricated speech).
- Record: per-point advance timing, end verdict.

**P44 — post-17.1 invariants (WEBCAM)**
- Actions: after a successful 17.1 run, exercise dwell selection,
  pause/resume, tab-hide, stop/restart ×5, and (if available) a
  recalibrate cycle.
- Expected: settle/freshness/fencing/invalid-rejection/camera-ownership/
  worker-serialization behavior identical to Phase 16/17; no regression
  in frozen-frame or rVFC gates; guidance speaks only transition phrases.
- Record: any behavioral difference vs. pre-17.1 runs.

### Phase 17.2 — gaze accuracy: acceptance ≠ verification, in-viewport mapping contract

**Field evidence that triggered this phase** — one real session: fit
status "accepted" with mean residual **244px** on a ≈1530×730 viewport
(diagonal 1695 → fail band 254px — admitted with 10px to spare), yet
2 of the 9 mapped calibration points fell OUTSIDE the window
(x = −144, −110); the session cursor could never reach the controls
("Looking at: —" everywhere, because running clamps off-window points to
the edges where no controls live).

**Root cause (cited)** — `commitCompletedPoint`'s acceptance tested only
`fit.residualPx > diag * RESIDUAL_FAIL_RATIO`. The residual is a MEAN:
it admits a fit whose individual predictions land off-screen, and nothing
verified that an accepted mapping's predictions for its OWN calibration
targets stay inside the window the user can actually see. Secondary
honesty gaps: the panel showed "accepted" with no separate verification
state, and a wrong mapping's clamped point could still enter the dwell
path as a plausible edge hit.

**What changed (verified in source + tests, not on hardware)**

- **In-viewport acceptance invariant.** A fit is rejected (same honest
  `invalid` path, fit discarded, `calibration-failed` guidance) when ANY
  calibration target's fitted prediction lies outside `[0,vw]×[0,vh]`.
  The rejection message states the cause ("N of 9 target positions map
  outside this window (~Xpx mean error)"). The residual thresholds and
  bands themselves are UNCHANGED — this is a correctness invariant, not
  a tuned threshold.
- **Provisional bootstrap cursor obeys the same invariant** — no cursor
  is invented from a ≥4-point partial fit whose predictions leave the
  window (`provisionalFit = null`).
- **`accepted ≠ verified` is now recorded and shown.**
  `PeekrCalibrationDiagnostics.validated: boolean | null` — `null`
  (pending / legacy flow, which never verifies), `true` (all 9
  validation points verified — `finalizeValidationSuccess`), `false`
  (validation failed — exhausted retries). The evidence bundle is also
  carried on the validation-start/validation-point statuses so the panel
  keeps showing the accepted-but-unverified fit mid-flow. The fit line
  renders "accepted", "accepted · verified" or "accepted · NOT
  verified" — the exact wording the field evidence needed.
- **Off-viewport dwell guard (running).** A mapped point outside the
  window still resolves through the clamp — keeping G5's bounded-
  coordinate contract for the diagnostic recorder — but its target id is
  discarded for dwell: no dwell accumulation, no target announcement, no
  dispatch. Clamping can no longer turn a wrong mapping into a plausible
  edge hit.
- **Panel cursor honesty.** The cursor dot is hidden whenever the point
  is out-of-viewport (running with the checkbox on, and during
  calibration); during calibration an honest "Gaze position: outside this
  window" line replaces it.
- **Fixtures corrected where they were genuinely off-viewport.**
  `peekr-gaze.test.ts` scaled its mirror math by a flat 1000 (pushing
  the fitted bottom row past 768px) — now viewport-parametrized like the
  vendored original; N3b's x-only quadratic distortion overshot the
  right column past 1024px — its coefficients now keep every prediction
  in-window while staying in the warn band. The pinned meanings
  (poor-but-usable advisory, fit → running → dwell dispatch) are
  unchanged.

**Automation (all green; RED proofs performed and reverted)** — full
suite **611/611** (29 files). New: 5 tests in
`frontend/tests/gaze-slow-calibration.test.ts` (field-evidence
arithmetic, off-viewport rejected before validation, no provisional
cursor from an off-viewport fit, target resolution never runs during
collection/validation, progress pinned + cursor follows real samples) +
extended items 11/12/14 (`validated` null/true/false alongside
`rejected`); 2 in `frontend/tests/peekr-gaze-reliability.test.ts`
(N5 legacy off-viewport rejection, G6 off-viewport dwell guard with an
in-viewport dispatch contrast); 2 in `frontend/tests/gaze-panel.test.tsx`
(calibrating out-of-viewport dot hidden + honest line, fit-line
verification wording for all three states). RED proofs: disabling the
off-viewport acceptance check FAILED 2 tests (slow + legacy N5);
disabling the provisional defensibility check FAILED the provisional
test; disabling the dwell guard FAILED G6 — all three mutations
reverted, no residue (`RED-PROOF` grep empty). No browser automation
exists in this repo (a11y-check is static HTML scanning; no
playwright/puppeteer dependency) — hardware claims stay in P45–P47.

### Phase 17.2 retest (P45–P47) — ALL NOT RUN

**P45 — the field-evidence session must now REJECT (WEBCAM)**
- Actions: reproduce (or approximate) the poor-hardware session that
  previously completed with "Fit: accepted … 244px"; watch the fit line
  in the evidence panel.
- Expected: the fit is REJECTED with "…target positions map outside this
  window", CALIBRATION FAILED (alert), never `running`, no success
  claim; Recalibrate starts fresh. The residual shown must still be in
  the accepted-by-residual band (proving the invariant — not a threshold
  change — caused the rejection).
- Record: residual shown, rejection message, verdict, recovery.

**P46 — accepted ≠ verified wording through validation (WEBCAM + speakers)**
- Actions: run a full slow calibration with the evidence panel open;
  sabotage only the verification phase on a second run.
- Expected: during "Verifying calibration…" the fit line reads
  "accepted" with NO verified claim; after full success →
  "accepted · verified" with "Calibration verified."; after sabotaged
  validation → "accepted · NOT verified" with CALIBRATION FAILED and
  the fit retained as evidence.
- Record: the exact fit-line text at each stage.

**P47 — off-viewport gaze honesty in running (LIVE BROWSER)**
- Actions: with a good calibration running and the cursor checkbox on,
  look far enough that the mapped point leaves the window (or use a
  deliberate edge-lean past the calibrated area).
- Expected: the cursor dot disappears and the line reads "Gaze position:
  outside this window" — no target is announced, no dwell completes on
  an edge clamp, and returning in-window restores normal dwell selection.
- Record: whether any edge-clamp selection ever fired.

### Phase 17.3 — cross-axis model evaluation against real hardware evidence

**Field evidence that triggered this phase** — the user's next real
session (full 9-target table with raw means/medians, mapped/expected px
and residuals; preserved verbatim as
`frontend/tests/fixtures/hardware-calibration-17-3.ts`): viewport
1530×730 (diag 1695.2 → warn 84.8 / fail 254.3), fit distance 63cm, mean
residual **207px**, status **REJECTED** (1 of 9 off-viewport: TL mapped
to x = −313), 270/270 samples accepted, 4120 settling drops, 0 stale, 0
invalid. Medians ≈ means and spreads ≤0.009 everywhere — the sampling
was STABLE; the mapping was inaccurate.

**T2 — is the separable assumption (x depends only on rawX, y only on
rawY) valid for this hardware? NO — proven on the real data**

- **The production equations reproduce the hardware run exactly.**
  `fitCalibration` on the fixture's mean raws returns d ≈ 62.6cm
  (panel: 63), residual ≈ 206px (panel: 207), and maps TL to
  ≈(−315, 195) (panel: −313, 197) — the vendored slope-ratio model, the
  live-path residual (viewport basis) and the panel numbers are one
  coherent system.
- **Objective vs runtime consistency**: the fit's normalized-space
  objective (`coef·(raw−0.5)+intercept − target`) is in the same
  fraction space as the runtime mapping — `screenPxToViewportPx`
  multiplies by viewport/screen while the vendored math multiplies by
  screen, so the screen basis cancels and fitting and mapping agree
  (N4's invariant, restated at the equation level).
- **Cross-axis coupling is real and bidirectional.** Left column
  (constant target x = 153): rawX runs 0.622 → 0.508 (Δ0.114) — under
  the production slope (|coef_x| = 270/62.6 ≈ 4.31) the separable
  mapping MUST spread predictions by ≈734px; the recorded mapped x runs
  −313 → 438 (spread 751px) across targets that all sit on x = 153.
  Center row (constant target y = 366): rawY runs 0.090 → 0.123 (Δ0.033)
  → ≈134px predicted vertical spread; recorded 292 → 427. A model whose
  screenX may depend only on rawX cannot hold a column's x constant, and
  vice versa.
- **Association is reliable, the model is not.** 30 accepted samples per
  point, medians ≈ means, spreads ≤0.009: the raw→target pairing was
  correct and stable. Stable ≠ accurate — the failure is the mapping
  family, not the data pipeline.

**T3/T4 — does a 2D affine candidate generalize better? NO — rejected by
leave-one-target-out (LOTO) validation**

A 6-parameter candidate (viewport-fraction space: x = a·rx + b·ry + c,
y = d·rx + e·ry + f; normal equations, partial pivoting, singular →
refused) was fit to the same 9 points:

| Model | Params | Train mean | LOTO mean | LOTO max | LOTO off-viewport |
|---|---|---|---|---|---|
| Production separable (dist-coupled) | 3 | ≈206px | ≈268px | ≈773px (TL) | 1 |
| Free separable (best axis-independent LS) | 4 | ≈195px | ≈270px | ≈693px (TL) | 1 |
| 2D affine (cross-axis) | 6 | **≈185px** | **≈302px** | ≈699px (TL) | 2 |

The affine model reduces TRAINING error (185 < 206) but predicts every
8-point subset WORSE than the separable model does (302 > 268) — the
classic overfit signature on 9 points, with TL (a leverage corner)
catastrophic for every candidate (≈690–773px held-out) and 2 of its
held-out predictions leaving the viewport entirely. **Every candidate's
LOTO mean exceeds the hardware fail band (254.3px): under the tested
linear families the DATA ITSELF cannot support reliable navigation.**
Per the phase rule ("implement a better model only if it demonstrates
credible out-of-sample performance"), the affine candidate is **NOT
integrated** — honest calibration failure is retained, and the
production separable model stays the sole runtime mapping.

**What changed (verified in source + tests, not on hardware)**

- **`fitCalibration` now runs LOTO self-evaluation** on the separable
  model (Phase 17.3/T4): each target is predicted from a REFIT on the
  other samples through the SAME live mapping path the residual uses
  (viewport basis). The result is `FitParams.heldOut:
  { meanPx; maxPx } | null` — null when <4 samples or any fold is
  non-finite. Diagnostics ONLY: it never gates activation or acceptance
  (the fail band, the 17.2 in-viewport invariant and the slow-flow
  validation remain the sole gates — no threshold was lowered or
  added). The walk/refine core was extracted unchanged (bit-identical
  main-fit results; RED proof below).
- **Diagnostics plumbing**: `lastCalibrationFitDiagnostic` and the
  opt-in bundle's `fit` carry `heldOut` (optional on the public
  interface — legacy bundles render byte-identical). The panel fit line
  appends "· held-out mean Xpx" when present — the held-out diagnostic
  that said "no" on this hardware (Phase 17.4 clarifies the evidence
  tiers: it is a diagnostic, not independent validation) — without
  touching the existing distance/residual/REJECTED/verified wording.
- **Permanent real-evidence fixture**
  (`frontend/tests/fixtures/hardware-calibration-17-3.ts`): the full
  user-supplied table with provenance, documented as REAL hardware
  evidence (never to be described as synthetic accuracy data).
- **The affine comparison lives in the test suite**
  (`frontend/tests/gaze-mapping-models.test.ts`) — a test-local
  implementation with the documented integration rule (accept a
  cross-axis candidate ONLY if its held-out mean is strictly better
  than the separable model's AND its worst held-out target stays inside
  the fail band): asserted FALSE on the real data, with the leverage-
  point instability probe. No dead model code ships in production.

**Automation (all green; RED proof performed and reverted)** — full
suite **623/623** (30 files). New: 10 tests in
`frontend/tests/gaze-mapping-models.test.ts` (production equations
reproduce the hardware run incl. TL (−313,197) and the 482/75px row
residuals; production LOTO ≈268/773px; insufficient-samples null +
honest empty fit; canonical held-out ≈0; corrupted-observation outlier
collapse; constant-x/y coupling spreads; stable ≠ accurate; affine
train-better/held-out-worse with the integration rule FALSE; affine
leverage instability) + 1 in
`frontend/tests/gaze-slow-calibration.test.ts` (the real hardware
session driven through the REAL adapter: all 9 targets collected,
TL mapped x < 0, rejected "outside this window", held-out recorded at
the jsdom px scale ≈180) + 1 in `frontend/tests/gaze-panel.test.tsx`
(fit line shows "held-out mean 268px" when present; absent → legacy
wording). RED proof: forcing `heldOut = null` in `fitCalibration`
FAILED 5 tests (4 model-comparison + 1 slow-flow) — reverted, residue
grep empty. No browser automation exists in this repo (a11y-check is
static HTML scanning) — hardware claims stay in P48–P50.

### Phase 17.3 retest (P48–P50) — ALL NOT RUN

**P48 — rerun the failing session; held-out evidence appears (WEBCAM)**
- Actions: repeat a calibration in the conditions of the failing
  session (or the original session itself); open the evidence panel.
- Expected: rejection exactly as before ("target positions map outside
  this window" / high-mean-error), and the fit line now ends with
  "· held-out mean Xpx" whose value is of the same order as the mean
  residual (both far past the warn band when the data is this bad).
- Record: fit line text, held-out mean, verdict.

**P49 — a FUTURE cross-axis candidate must beat held-out, not training
(LIVE BROWSER)** — for whenever new hardware or a new model family is
evaluated against this architecture: the rule now encoded in
`gaze-mapping-models.test.ts` applies — lower training error alone is
NOT grounds for integration; the candidate must beat the separable
model's LOTO mean and keep its worst held-out target inside the fail
band. Record both numbers before any model swap.

**P50 — post-17.3 invariants intact (WEBCAM)**
- Actions: one good calibration → dwell selections; one recalibrate
  mid-run; one stop mid-validation.
- Expected: unchanged acceptance gates (residual band + off-viewport
  invariant + verification), no new rejection of a previously-good
  calibration (held-out is diagnostics-only), evidence bundle cleared
  on recalibrate/stop as before.
- Record: any behavioral difference vs the 17.2-era flow.

### Phase 17.4 — Peekr model suitability audit & generalizable mapping

**Goal (per phase plan):** audit the vendored Peekr model's provenance
and preprocessing parity (T2), classify the real nine-target
observations (T3), evaluate additional mapping candidates through
production code + leave-one-target-out (T4), audit whether the runtime
validation is independent of the fit (T5), fix only demonstrated
defects (T6), and pin everything with tests (T7). **No candidate was
integrated; no production mapping math was changed; no quality
threshold was touched.**

**T2 — provenance & preprocessing audit: vendored Peekr IS the pinned
upstream; no preprocessing defect established**

- **Provenance chain**: npm `peekr@1.2.1` (MIT, HugoFara/peekr),
  lockfile `resolved` pinned to git commit
  `d3ea61e4a34ce9463d83979c286ba9a8712b514a` with integrity
  `sha512-HMGfHPA5sfD6cEpPiCbk5v1Yk9DaWn7d0rUIfTnNz4L2dl/jpA20NhJnGx/+TCpXQuUsfTTNUgyMOck0ejZ6GQ==`;
  every vendored file header cites the same commit + MIT license.
- **Model artifact**: `peekr.onnx`, 579,176 bytes, SHA-256
  `9ABC6C98EE02EE518DA98777D1CD879FF9BBAF71491ED2C803A608E9740CE7FB`;
  the worker's default `MODEL_URL` is the commit-pinned jsDelivr URL
  (`cdn.jsdelivr.net/gh/HugoFara/peekr@d3ea61e…/public/peekr.onnx`)
  with `ORT_URL` pinned to `onnxruntime-web@1.30.0`; overridable only
  via documented env/self seams.
- **Preprocessing is byte-identical to upstream `src/eyetracking.js`**:
  FaceMesh legacy `@mediapipe/face_mesh@0.4.1633559619`
  (selfieMode + refineLandmarks, 1 face); eye landmark corners left
  [130,27,243,23] / right [463,257,359,253]; crop source x =
  `w − ulx − width` (un-mirrors selfie landmarks vs raw pixels, content
  NOT flipped) at 128×128; kps = face-center/box fractions computed in
  the MIRRORED (selfie) space — the training convention; RGBA /255 →
  BGR channel picks (2,1,0) → NCHW float32 [1,3,128,128]; kps [1,8].
  PFVB deviations are callback/transport hardening only (onError/
  onStream/onFace, worker rebind + readiness replay, generation fence,
  serialized newest-wins transport, CDN assets/URLs, `kpsTensor`→`kps`
  feed remap — a past regression now pinned by tests). No PFVB
  preprocessing deviation touches model math.
- **The real ONNX model was executed in Node** (onnxruntime-web +
  WASM): inputs `input1`/`input2` [1,3,128,128] + `kps` [1,8] → output
  [1,2]; zero patches → (0.554, 0.074); moving kps or changing the
  patches moves the output (gradient → (0.324, 0.084)). The I/O
  contract is live and responsive — this is a code-path probe, **NOT
  webcam accuracy evidence**.
- Upstream's own `src/index.js` holds four diagonal points
  ((0.3,0.3),(0.7,0.3),(0.3,0.7),(0.7,0.7)) OUT of the 9-point fit for
  measurement — the seed of T5's finding.

**T3 — the real observations: stable, monotonic, correctly signed,
cross-coupled (a response-surface limitation, not a pipeline bug)**

Meaningful variation (rx span 0.273, ry span 0.121); rx strictly
decreases left→right in EVERY row and ry strictly increases top→bottom
in EVERY column (9/9 points); signs are uniform with the vendored
conventions (higher rx = further left, coef_x < 0). Spreads ≤0.009 and
medians ≈ means: STABLE. Yet the separable mapping spreads 751px across
a constant-x column (vs 135px for a constant-y row — x-coupling
dominates >4×): **stable-but-biased, cross-coupled response**. The
association/conventions/variation are sound; the mapping family is the
limitation.

**T4 — every candidate fails held-out validation on the real data**

Five candidates (test-local, production residual definition, LOTO =
refit on 8, predict the 9th; integration rule from 17.3: eligible iff
train ≤ separable train AND LOTO mean < separable LOTO × 0.9 AND LOTO
max ≤ fail band AND zero held-out off-viewport):

| Model | Params | Train mean | LOTO mean | LOTO max | LOTO off | Rule |
|---|---|---:|---:|---:|---:|---|
| Production separable (dist-coupled) | 3 | 205.8px | 267.9px | 772.8px | 1 | baseline |
| Free separable (axis-independent LS) | 4 | 195.1px | 269.7px | 693.3px | 1 | **false** |
| 2D affine (cross-axis) | 6 | 184.6px | 302.0px | 699.3px | 2 | **false** |
| Reduced cross-term (x = a·rx+b·ry+c) | 5 | 186.9px | 298.4px | 668.7px | 1 | **false** |
| x-interaction (bilinear term on x) | 6 | **144.2px** | 267.5px | 512.6px | 2 | **false** |

The interaction model is the showcase: 7 params pull EVERY training
target in-viewport at ≈144px — a naive training comparison would pick
it — yet its held-out mean wins nothing (267.5 ≈ separable 267.9,
never < ×0.9), its worst fold is ≈513px (2× the fail band), and 2 of 9
held-out predictions leave the viewport. **No candidate's LOTO mean is
even inside the fail band (254.3px): the recorded nine-target DATA
cannot establish generalization for ANY tested family.** Per the phase
decision: **no mapping is integrated**; the separable model stays the
sole runtime mapping; honest calibration rejection is retained;
thresholds unchanged.

**T5 — validation-independence audit: the verification re-checks the
FIT positions (documented, labeled, recommended fix NOT implemented)**

Production inspection: both the slow-flow validation targets and the
hit-check use `PEEKR_CALIBRATION_TARGETS` — the SAME nine positions the
fit was computed from. So `validated: true` proves on-target
consistency AT THE CALIBRATION POSITIONS only; it cannot detect the
generalization failure T3/T4 exposed. This is exactly the gap upstream
Peekr's own design covers with its four held-out diagonal points.
Phase actions (no silent protocol change):

- **Documented** as a structural limitation, pinned by a slow-flow
  structural test (validation-name sequence ≡ collection-name sequence)
  and a grid-completeness guard.
- **User-facing honesty**: the verified fit line is now labeled
  "· verified (calibration positions)" — the scope of the claim is on
  the record. The success status message ("Gaze Control is on.
  Calibration verified.") is unchanged.
- **Evidence tiers distinguished everywhere** (diagnostics interface +
  panel comments): (1) training-fit quality = `fit.meanResidualPx`;
  (2) held-out (LOTO) diagnostic = `fit.heldOut` — a diagnostic, never
  labeled independent validation; (3) runtime validation on the
  calibration positions = `validated`; (4) genuinely independent
  validation on never-fitted positions = **absent**.
- **Recommendation (NOT implemented in this phase):** adopt upstream's
  four held-out validation points ((0.3,0.3),(0.7,0.3),(0.3,0.7),
  (0.7,0.7)) as a separate verification pass after the fit — a
  deliberate, user-visible protocol change for a future phase, not a
  silent behavior edit.

**What changed (tests/docs/labels only — production mapping untouched)**

- `frontend/tests/gaze-mapping-models.test.ts` — Phase 17.4 describes:
  T3 observation classification (spans, row/column monotonicity,
  convention signs, coupling-dominance ratio); T4 reduced + interaction
  candidates with full LOTO numbers and rule-false assertions; the
  "no candidate earns integration" sweep (production stays separable;
  even its own held-out mean is past the fail band). Generic least-
  squares core (test-local; production formulas are never re-implemented
  and called integration tests).
- `frontend/tests/peekr-vendored-contract.test.ts` — NEW: static
  contracts over the vendored sources (selfie/refine flags, landmark
  indices, `w − ulx − width` mirror formula ×2, kps selfie-space
  normalization, 128×128 + /255 + BGR picks + [1,3,128,128]/[1,8]
  shapes, feed names input1/input2/kps, −270/350 calibration constants,
  commit-pinned MODEL_URL, MIT + single-copy math guards).
- `frontend/tests/gaze-slow-calibration.test.ts` — T5 structural test
  (validation names ≡ collection names across a full successful
  session; grid-completeness guard).
- `frontend/tests/gaze-panel.test.tsx` — the "(calibration positions)"
  scope suffix (+ honest NOT-verified wording unchanged).
- `GazeControlPanel.tsx` / `peekrGazeAdapter.ts` — comment/scope-label
  only: verified-line suffix + evidence-tier wording on `heldOut` /
  `validated`. No fitting, threshold, fence or gate logic changed.

**Automation (all green; RED proofs performed and reverted)** — full
suite **640/640** (31 files), up from 623/623 (30). RED proofs: (1)
worker feed name `kps:`→`kpsTensor:` FAILED the vendored contract; (2)
dropping the interaction term FAILED the T4 interaction test; (3)
relaxing all three integration-rule conditions FAILED the rule sweep;
(4) renaming the validation-point emit FAILED the T5 structural test —
each reverted, residue greps empty. No browser automation exists here
(a11y-check is static HTML scanning) — hardware claims stay in
P51–P52.

### Phase 17.4 retest (P51–P52) — ALL NOT RUN

**P51 — rerun the failing session: scope-labeled verification, same
honest rejection (WEBCAM)**
- Actions: repeat a calibration in the conditions of the failing
  session; open the evidence panel.
- Expected: rejection exactly as before ("outside this window"); when a
  session does verify, the fit line reads "· verified (calibration
  positions)" followed by "· held-out mean Xpx"; no behavior change
  vs 17.3 (the suffix is a label, not a gate).
- Record: fit line text, verdict, any behavioral difference.

**P52 — post-17.4 invariants intact (WEBCAM)**
- Actions: one good calibration → dwell selections; one recalibrate
  mid-run; one stop mid-validation.
- Expected: unchanged acceptance gates and verification behavior (same
  nine positions — the independent 4-point pass is NOT yet
  implemented); MIT attribution intact in the vendored panel; no new
  rejection of a previously-good calibration.
- Record: any behavioral difference vs the 17.3-era flow.

### Phase 17.5 — independent four-point held-out validation (T1–T9)

**What shipped.** After the fit-quality gates AND the nine-position
verification pass, the slow flow now runs a genuine HELD-OUT protocol
over upstream Peekr's own `validationPoints` (verbatim from
`node_modules/peekr/src/index.js`, commit d3ea61e):
(0.3,0.3) (0.7,0.3) (0.3,0.7) (0.7,0.7). These four positions are
disjoint from the nine fitting targets (0.1/0.5/0.9 grid) and are NEVER
added to the calibration dataset — the fit is accepted/rejected from the
nine points alone, then measured at the held-out four under the SAME
accepted mapping (never refit). Gaze interaction (`state: running`,
dwell selection) now requires BOTH `validated: true` (verification at
fit positions) AND `independentValidated: true` (all four held-out
positions passed). A held-out failure discards the live fit
(`state: invalid`), keeps the honest evidence, and emits its own
failure event — it never masquerades as a calibration-failure.

**Protocol, spoken instructions, and pass/fail rules.**
- Default-on whenever slow validation is enabled; the opt-out
  `slowCalibration.independentValidation.enabled: false` restores the
  exact 17.4 verification-only behavior (pinned by test).
- Each held-out target reuses the SAME documented verification limits
  (radiusRatio 0.08, hitsRequired 8, minHoldMs 800, pointTimeoutMs
  12000, maxRetriesPerPoint 1 in production) — never lowered, never
  raised selectively.
- Speech: `independent-validation-start` ("Now checking accuracy at
  four new positions…" — catalog text, spoken once), then per point
  `independent-validation-point` ("Look at the <corner> point…"),
  `independent-validation-point-ok` on a verified hold,
  `independent-validation-point-failed` on an honest retry, and the
  terminal `independent-validation-success` / `independent-validation-
  failed`. The existing terminal messages stay byte-identical
  ("Gaze Control is on. Calibration verified.") and the new failure
  message names only the held-out check.
- Off-viewport mapped coordinates during the held-out stage are DROPPED
  (`droppedInvalidCoord`, streak reset) — a mapped position outside the
  window can never count as alignment evidence (RED-proven).
- Stale/no-movement attempts time out through the same armed-deadline
  watchdog as verification; pause/stop/recalibrate invalidate stale
  paced callbacks through the generation fence.
- Panel: the white target moves to the exact 30%/70% fractions during
  the held-out stage; the progress line and hint text name the stage
  and its gate ("Gaze stays off until all four pass"); the fit line
  gains " · independent validation passed"/" · independent validation
  failed" (substring-safe); the opt-in diagnostics panel lists each
  held-out point with honest target/measured/residual/passed values
  (nulls stay "measured (no fresh in-viewport data)" / "residual
  unavailable" — never fabricated).

**What this evidence is, and is not.** The automated tests drive the
REAL adapter state machine with SYNTHETIC raw gaze mapped through the
REAL production math — they prove the protocol, ordering, gating,
failure honesty and generation fencing. They are NOT webcam accuracy
evidence. Real-camera generalization claims stay in P53–P55 below.

**T5/T6 tests (12 new; suite 652/652, 31 files, up from 640/640).**
- `frontend/tests/gaze-slow-calibration.test.ts` — Phase 17.5 describe
  (9 tests): exact four upstream coordinates + disjointness from the
  fitting grid; held-out start strictly after the 9-point pass (and
  only under an accepted fit); rejected-fit → zero held-out events;
  SYNTHETIC full-pass success (running + `independentValidated: true`
  + exact viewport coordinates + in-radius residuals + fitting bundle
  still exactly nine points with no held-out names + event ordering);
  misaligned held-out observations → invalid, never running, honest
  message, failed point keeps its measured summary; off-viewport drop
  + streak reset; no-movement timeout failure; stop-fence (stale
  callbacks can never resurrect the flow); `enabled: false` restores
  the 17.4 behavior. Harness extended: `INDEPENDENT_RAW_POINTS`
  (exact inverses of the canonical synthetic mapping),
  `independentHitFrame`, `driveIndependentValidation`;
  `driveFullValidation` now includes the held-out pass (the 17.4-era
  structural comments updated to describe the new reality; their
  assertions are unchanged).
- `frontend/tests/gaze-panel.test.tsx` — Phase 17.5 describe (3 tests):
  white-dot 30%/70% positioning + honest progress/hint text; fit-line
  suffix only when the outcome is known (absent/pass/fail); per-point
  rows with honest target/measured/residual/passed facts including
  null-safe wording.

**RED proofs (performed and reverted; residue greps empty).**
(1) disabling the off-viewport guard FAILED the drop/streak test
("expected 0 to be greater than 0"); (2) mutating the held-out targets
onto the calibration grid FAILED the exact-set test ("to deeply
equal"); (3) bypassing the held-out stage in `finalizeValidationSuccess`
FAILED the protocol test ("to include 'independent-validation-start').

### Phase 17.5 retest (P53–P55) — ALL NOT RUN

**P53 — held-out pass on a real camera (WEBCAM)**
- Actions: one good calibration in normal lighting; watch the flow
  after the ninth verification point.
- Expected: four white targets at the 30%/70% diagonal positions, one
  at a time; spoken "held-out" instructions; gaze stays off ("Gaze
  stays off until all four pass") until the fourth point verifies; the
  fit line then reads "· verified (calibration positions) · independent
  validation passed".
- Record: whether all four held-out points verified, any retry, and
  the final fit-line text. THIS IS THE REAL GENERALIZATION SIGNAL.

**P54 — held-out failure honesty (WEBCAM)**
- Actions: deliberately break alignment during the held-out stage (turn
  your head away / cover one eye once the held-out stage starts).
- Expected: honest retries on the SAME held-out point; after retries,
  an invalid state with the held-out-specific message (never "camera
  problem"), fit discarded, gaze stays off, evidence rows keep their
  honest measured values.
- Record: the failure message, retry count, and whether any success
  claim appeared before the failure (it must not).

**P55 — post-17.5 invariants intact (WEBCAM)**
- Actions: one good full calibration → dwell selections; one
  recalibrate mid-held-out-stage; one pause+resume during a held-out
  point; one stop during the held-out stage; one session with the
  opt-out flag (build-time) if available.
- Expected: dwell works only after the full protocol; pause/stop/
  recalibrate never resurrect a stale held-out callback into running;
  the opt-out (when exercised) behaves exactly like 17.4; MIT
  attribution intact in the vendored panel.
- Record: any behavioral difference vs the 17.4-era flow.

### Phase 18 — higher-density calibration experiment + model suitability decision (T1–T9)

**Experiment design (T2/T3).** An EXPERIMENTAL 4×4 fitting grid — 16
points at X, Y ∈ {0.12, 0.38, 0.62, 0.88} (`PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS`,
row-major, sector names `dense-{top,upper,lower,bottom}-{far,mid}-{left,right}`)
— is reachable ONLY via the opt-in `slowCalibration.experimentalDenseGrid`
flag (default false). The production nine-point grid
(`PEEKR_CALIBRATION_TARGETS`, 0.1/0.5/0.9) remains the default and is
byte-identical when the flag is off: guidance events carry NO `total`
property, `fitGridTotal` reports 9, and every slow-flow site resolves
through the `fitTargets()` accessor. The dense coordinates share NO
position with the nine-grid or the four independent held-out points
(0.3/0.7 upstream `validationPoints`) — the held-out set stays outside
EVERY fitting grid, in both directions (no leakage). The independent
pass NEVER reads `fitTargets()`.

**Honest totals (T3).** `CalibrationStatus.fitGridTotal` (optional; 9 or
16) feeds the panel's "Calibration N of M" and "point N of M" lines; the
voice events `point`/`point-advance`/`validation-point` carry an optional
`total` that substitutes `{total}` in all four language catalogs (dense
sector names added to every DIRECTIONS map — never the center fallback).
Legacy events omit the property entirely (pinned deep-equality tests
stay byte-identical); the spoken fallback is `total ?? 9`. The
independent pass stays on its own "of 4" vocabulary with no `total`.

**Cursor honesty (T5).** While calibrating with NO mapped point (before
the provisional fit exists, or after the pipeline cleared a stale point)
the panel states "Gaze position: no mapped point yet" (role="status")
and renders no cursor — never a fake cursor, never an edge-park. The
existing off-viewport "outside this window" vocabulary is unchanged.

**T4 evaluation — SYNTHETIC, math-only (never webcam evidence).** A
deterministic ground truth (canonical linear inverse + mild smooth
nonlinearity + cross-axis term + LCG noise averaged over 30 samples,
labeled synthetic) sampled at the 9-grid, the 16-grid, and the four
held-out positions. Candidates: the REAL production `fitCalibration`
(separable, locked −270/350 slope ratio), a test-local cross-axis
affine (2D LSQ per axis), a ridge-regularized quadratic (ridge on the
three nonlinear terms only), and a Gaussian RBF interpolant as the
deliberate overfit probe. Metrics per candidate × sampling: train
mean/max, held-out mean/max, viewport violations, outlier-target
sensitivity (one corrupted training target → Δheld-out), and the
Phase 17.3 integration-rule verdict. Results on this ground truth:
both production samplings produce excellent held-out means (<64px warn
band); the affine candidate earns the replacement rule at BOTH
samplings (correctly specified for the generator's linear cross-term);
the ridge quadratic stays within 1.5× affine held-out; the RBF
interpolant fits training to <1px yet blows past the 192px fail band on
held-out and is REJECTED — lower training error is never enough.
Outlier deltas for all candidates stay finite and below the fail band.
**These are facts about a synthetic truth only.** The denser sampling's
practical value on REAL webcam data is PENDING independent hardware
evidence.

**Real webcam evidence (user-reported, preserved verbatim).** The user's
real 9-point session: 9 targets × 30 accepted samples (270 total), mean
residual ≈229px, 2 of 9 predictions outside the viewport, independent
held-out diagnostic mean ≈291px, calibration REJECTED, mapping never
used. The white target progressed but no usable gaze navigation
resulted. This hardware failure — not the synthetic numbers — is the
production evidence.

**T6 decision.** NO candidate replaces the nine-point production
mapping. Synthetic evaluation cannot substitute for independent real
evidence; the denser grid remains opt-in experimental behind
`experimentalDenseGrid`; the default flow, thresholds
(RESIDUAL_WARN_RATIO 0.05 / RESIDUAL_FAIL_RATIO 0.15), validation
radius/hits/hold/timeout/retries, and the independent four-point
protocol are all unchanged. If a future denser-grid webcam run still
fails, the honest outcome is the same rejection plus an evidence-based
model recommendation (better-suited gaze model) — never an equation
tuned to overfit nine observations.

**T5/T6 tests (15 new; suite 667/667, 32 files, up from 652/652).**
- `frontend/tests/gaze-dense-grid-experiment.test.ts` (NEW, 13 tests):
  grid structure guards (16 unique points, exact 4×4 coordinates, sector
  names, disjoint from the nine-grid and the held-out set); the full
  dense slow-flow through the REAL adapter (16 collection → 16
  verification → 4 independent → running, honest `fitGridTotal: 16`,
  dense names in guidance, `total: 16` on every fit-grid event, no
  `total` on independent events, fit diagnostics carry 16 dense
  points); stop mid-dense-collection never fits/validates/claims
  running; production default stays nine-grid with NO `total` key on
  any event; degenerate identical raws fail the residual gate and never
  reach running; voice `{total}` substitution (16 dense / byte-identical
  nine fallback); dense sector names resolve truthfully in all four
  languages (never the center fallback); the SYNTHETIC model-comparison
  evaluation (deterministic generator, production/affine/ridge/RBF
  candidates, train/held-out/viewport/outlier metrics, integration-rule
  verdicts, overfit rejection, 9-vs-16 comparison honestly reported).
- `frontend/tests/gaze-panel.test.tsx` — Phase 18 describe (2 tests):
  collecting/verifying lines speak the ACTIVE grid total (16 dense, nine
  by default) with dense sector names dashed-to-spaced; calibrating with
  no mapped point states "no mapped point yet" (role="status", no
  cursor) and a mapped in-viewport point replaces it with the cursor.
- RED proofs (each temporary, reverted, residue grep clean):
  (A) `false &&` in `fitTargets()` → full-flow test fails (fit reverts
  to nine-grid); (B) `{total}` substitution removed → voice test fails;
  (C) one dense point moved onto a held-out coordinate (0.3/0.3) →
  four structural/flow tests fail.

### Phase 18 retest (P56–P58) — ALL NOT RUN

**P56 — dense-grid experimental flow on a real camera (WEBCAM)**
- Actions: enable the panel checkbox "Experimental 16-point calibration
  (testing only)" while Gaze Control is off; press Start; one good
  calibration in normal lighting.
- Expected: 16 white targets in row-major order at the 4×4 positions;
  spoken "Point N of 16"; verification "point N of 16"; then the
  unchanged four-point held-out pass; running only after all 16+16+4.
- Record: whether all 16 points collected/verified, any retry, the
  final fit-line text, and the 16 per-point residuals.

**P57 — dense-grid honesty + production parity (WEBCAM + SPEAKERS)**
- Actions: one dense flow (P56) AND one production-default flow on the
  same session setup; listen through both.
- Expected: dense speech says "of 16" everywhere the fit grid is
  counted; production speech/panel is byte-identical to the 17.5-era
  "of 9"; calibrating before the provisional fit says "no mapped point
  yet" with no cursor; the off-viewport vocabulary is unchanged.
- Record: any spoken or rendered count mismatch.

**P58 — post-18 invariants intact (WEBCAM)**
- Actions: production-default calibration → dwell selections; one
  recalibrate mid-dense-collection (if the flag is on); one
  pause/resume during a dense point; one stop mid-dense-collection.
- Expected: production flow behaves exactly as 17.5; dense
  pause/stop/recalibrate fences hold (no skipped points, no stale
  callbacks into running); MIT attribution intact.
- Record: any behavioral difference vs the 17.5-era flow.

### Phase 18.1 — experimental 16-point calibration UI control (opt-in, testing only)

**What it is.** A single checkbox in the gaze panel — labelled
"Experimental 16-point calibration (testing only)" — that opts the NEXT
Start into the Phase 18 dense 4×4 fitting grid. Default OFF: the
nine-point production flow is byte-identical when it is off. The
checkbox is session-state only (never persisted, never a setting), is
disabled while a session is calibrating/running/paused (no mid-session
grid change), and the controller is rebuilt on the next Start when the
flag changed — a nine-point session can never continue as sixteen or
vice versa. The four independent held-out validation points (0.3/0.7
corners) stay separate from every fitting point in both modes; all
camera/freshness/worker/calibration safeguards and the residual gates
are unchanged; a failed dense experiment still cannot enable gaze
navigation. The sixteen dense targets render at their real viewport
positions (12/38/62/88%), and voice prompts plus rendered counts both
derive from the selected grid via `fitGridTotal`/`fitTotalProp`
(`total ?? 9` fallback byte-identical for nine-point).

**Tests (4 panel + 1 adapter; suite 672/672, 32 files, up from
667/667).** Panel: control exists with the exact experimental/testing/
next-Start labelling and defaults OFF (`experimentalDenseGrid: false`
reaches the controller; "Calibration 1 of 9" renders); disabled for
the whole calibrating/running/paused session and re-enabled on off;
opting in + Stop + Start builds a NEW controller with
`experimentalDenseGrid: true` (sessions never mix grids); the 16 dense
targets render at 12/38/62/88% positions. Adapter: a dense session
(fitGridTotal 16, dense sector name) then a stop then a fresh default
controller (fitGridTotal 9, top-left, no `total`) — no grid inheritance;
a degenerate dense failure (identical raws) leaves the session invalid
and `runAction` never fires even with post-failure frames.

**RED proof (temporary, reverted, residue grep clean).** Hardcoding
`experimentalDenseGrid: true` inside the panel's controller build →
the default-OFF regression test fails (`expected true to be false`);
reverted, production wiring restored.

### Evidence classes — never mix these claims

| Class | What it proves | Status |
|---|---|---|
| **AUTOMATED UNIT** | Code paths under fake camera/clock/model (vitest, 672/672) | VERIFIED — code-path evidence only |
| **LOCAL BUILD** | Production build + server renders the control center (this phase's server smoke) | VERIFIED |
| **LIVE BROWSER** | Hydrated UI, real permission prompt, real calibration flow in a named browser | **NOT RUN** |
| **WEBCAM** | Real frames, real inference, real stalls/loss on a physical camera | **NOT RUN** |

### Prioritized manual matrix (P1–P10) — ALL NOT RUN

Fill one line per scenario: `[ ] pass  [ ] fail  device/browser: ______`
plus a notes line (what you saw, timestamps, console errors if any).

**P1 — Normal camera startup and shutdown**
- Prereqs: app running (quickstart), front camera idle (no other app using it).
- Actions: enable the Gesture switch → press **Start** → allow the permission
  prompt → observe ~10s → press **Stop** → repeat for Gaze (Start → complete
  calibration → Stop).
- Expected status: `STARTING…` → `ON` (gesture); `STARTING…` → `CALIBRATING`
  → `ON` (gaze); after Stop → `OFF`. OS camera indicator on while running,
  off after Stop.
- Expected behavior: video preview appears while active; no inference before
  Start; no error messages.
- Failure symptoms: stuck `STARTING…`, immediate `ERROR`, leaked OS indicator.
- Recovery: Stop → Start once; if still failing note the exact message.
- Record: pass/fail + device/browser + whether the OS indicator matched.

**P2 — Successful gaze calibration and dwell interaction**
- Prereqs: P1 passed for gaze.
- Actions: Start → follow the 9 calibration dots (look + hold each) → after
  `ON`, look at a page control and hold still ~1s.
- Expected status: "Calibration N of 9 …" advances 1→9; then `ON`;
  "Looking at: …" line updates with gaze.
- Expected behavior: the dwell completes and activates the target once
  (cooldown prevents repeats).
- Failure symptoms: calibration stuck on one step, dot in the wrong corner,
  dwell never completes, multiple activations from one hold.
- Recovery: **Recalibrate** (or Stop → Start); improve lighting/face distance.
- Record: steps completed, dwell success/failure, time per target.

**P3 — Successful gesture recognition**
- Prereqs: P1 passed for gesture; good lighting; one hand visible.
- Actions: Start → show each gesture (open palm, thumb up, pinch, swipe)
  with a full hold for stop/confirm.
- Expected status: `ON` throughout; actions fire per the panel's vocabulary
  description.
- Expected behavior: each gesture triggers its action once (cooldown/re-arm).
- Failure symptoms: no recognition, wrong action mapping, double fires,
  `DEGRADED` within the first minute.
- Recovery: Stop → Start; check lighting/background; note the DEGRADED
  message verbatim if shown.
- Record: which gestures worked, latency impression, any DEGRADED episode.

**P4 — Pause and resume during an interaction**
- Prereqs: P2 or P3 running.
- Actions: mid-interaction press **Pause** → wait 5s → interact attempt
  (should do nothing) → press **Resume** → complete a fresh hold/gesture.
- Expected status: `PAUSED` → back to `ON`/`CALIBRATING`; preview stays.
- Expected behavior: no actions while paused; after Resume a PARTIAL pre-pause
  hold never completes — a fresh full hold is required.
- Failure symptoms: actions firing while paused, instant completion right
  after Resume, status stuck.
- Recovery: Stop → Start; note the exact sequence observed.
- Record: pause cleanliness + whether pre-pause dwell was discarded.

**P5 — Stop and restart the same modality repeatedly**
- Prereqs: P1 passed.
- Actions: 5× alternating Start → 3s → Stop on one modality; then 5× with
  <1s between Stop and Start; finally enable the OTHER modality while the
  first is running (ownership handoff).
- Expected status: clean `OFF` ↔ `ON` cycles; the second modality's Start
  takes the camera and the first reports its loss honestly (never two `ON`s).
- Expected behavior: exactly one OS camera indicator; no growing CPU/fan
  noise; permission prompt does NOT reappear (permission was granted).
- Failure symptoms: stuck `STARTING…` after a fast cycle, both modalities
  claiming `ON`, repeated permission prompts, browser tab becoming sluggish.
- Recovery: reload the page (all state is session-local), Start once.
- Record: cycle count survived, any anomaly per cycle.

**P6 — Camera permission denial and recovery**
- Prereqs: ability to block the camera for this site (browser site settings).
- Actions: block camera for the site → enable a switch → Start → read the
  error → re-allow the camera in site settings → Stop → Start again.
- Expected status: immediate `ERROR` with a "Camera permission denied…"
  style message (role="alert") — no 30s wait, no hang.
- Expected behavior: after re-allowing, a fresh Start acquires the camera.
- Failure symptoms: silent failure, generic message, hang in `STARTING…`,
  recovery impossible without a reload.
- Recovery: Stop → Start; reload only if the browser itself wedged.
- Record: message text, prompt→error latency, recovery path that worked.

**P7 — Actual camera-track loss (where reproducible)**
- Prereqs: a SAFE, reversible way to end the track (USB camera unplug is
  the only generally safe method; do not kill system camera drivers).
- Actions: Start a modality → unplug the camera → observe → replug →
  Stop → Start.
- Expected status: `ERROR` "Camera stopped unexpectedly…" within ~2s;
  modality off, ownership released.
- Expected behavior: no stale actions after loss; replug + Start recovers.
- Failure symptoms: frozen preview presented as healthy, no error, OS
  indicator stuck, next Start wedged.
- Recovery: Stop → Start after replug; reload if needed.
- Record: detection latency, message text, recovery steps.

**P8 — Tab switching and returning**
- Prereqs: P2 or P3 running.
- Actions: switch to another tab 30s → return → observe status → interact.
- Expected status: while hidden → auto-`PAUSED` (message notes it was
  automatic); on return the modality resumes or needs Resume per the
  current design — either way no `ERROR`, no camera re-prompt.
- Expected behavior: no DEGRADED/error chatter caused merely by hiding;
  interaction works after return.
- Failure symptoms: error on return, camera released while hidden with no
  explanation, inference acting on stale state.
- Recovery: Stop → Start; note exact on-return status.
- Record: status on hide, status on return, time to usable again.

**P9 — Recovery after a real video-frame stall (if safely reproducible)**
- Prereqs: a safe way to freeze the PICTURE without ending the track
  (a virtual-camera tool pausing its output is the only trustworthy
  method; results are browser-dependent). **Covering the lens is NOT a
  frame-stall simulation** — it dims a live picture and may simply change
  detection results; it does not prove the media pipeline froze.
- Actions: with a modality running, pause the virtual-camera output >2s
  (gesture) / >dwell length (gaze) → observe → unpause.
- Expected status: gesture → one-shot `DEGRADED` "Camera frames stopped
  arriving…"; gaze → dwell cancelled, no calibration advance, stale-gaze
  message; on unpause → recovery to the healthy state on the SAME run
  (no restart, no re-prompt).
- Expected behavior: no action ever dispatched from the frozen picture.
- Failure symptoms: healthy `ON` during the freeze, action fired from the
  frozen frame, permanent DEGRADED after unpause.
- Recovery: Stop → Start; record browser + virtual-camera tool used.
- Record: stall method, detection latency, recovery without restart.

**P10 — Keyboard access remains available after camera failure**
- Prereqs: P6-style denial or P7-style loss just performed.
- Actions: without fixing the camera, press Tab to reach the panel buttons
  and Activate (Enter/Space) — e.g. Stop, then re-enable a switch; Tab to a
  home-page quick-action card and press Enter.
- Expected status: focus is visible; buttons activate; navigation works.
- Expected behavior: camera failure never disables keyboard/pointer access;
  no modal traps focus.
- Failure symptoms: focus lost, buttons inert, page stuck in an error state.
- Recovery: reload; note anything that blocked keyboard use.
- Record: which controls remained reachable.

### Manual result table (update as you run; everything starts NOT RUN)

| # | Scenario | Evidence class | Result |
|---|---|---|---|
| P1 | Normal startup & shutdown | WEBCAM | NOT RUN |
| P2 | Gaze calibration + dwell | WEBCAM | NOT RUN |
| P3 | Gesture recognition | WEBCAM | NOT RUN |
| P4 | Pause / resume mid-interaction | WEBCAM | NOT RUN |
| P5 | Stop/restart ×5 + ownership handoff | WEBCAM | NOT RUN |
| P6 | Permission denial + recovery | WEBCAM | NOT RUN |
| P7 | Real track loss (USB unplug) | WEBCAM | NOT RUN |
| P8 | Tab hide / return | LIVE BROWSER | NOT RUN |
| P9 | Real frame stall (virtual camera) | WEBCAM | NOT RUN |
| P10 | Keyboard after camera failure | LIVE BROWSER | NOT RUN |
| P16 | Calibration progresses & completes (Phase 16.1 fix) | WEBCAM | NOT RUN |
| P17 | Dwell selects a control post-calibration | WEBCAM | NOT RUN |
| P18 | Stop/restart → working calibration again | WEBCAM | NOT RUN |
| P19 | Recalibrate restarts counts and sampling | LIVE BROWSER | NOT RUN |
| P20 | Frozen-frame honesty intact post-fix | WEBCAM | NOT RUN |
| P21 | Dwell selects controls at every viewport position (screen→viewport fix) | WEBCAM | NOT RUN |
| P22 | Calibration precise enough to select (joint fit + settle) | WEBCAM | NOT RUN |
| P23 | Honest calibration failure + Recalibrate recovery | WEBCAM | NOT RUN |
| P24 | Gaze position cursor honesty (local diagnostic) | LIVE BROWSER | NOT RUN |
| P25 | 16.1/12 invariants intact post-16.2 | WEBCAM | NOT RUN |
| P26 | Per-target calibration evidence capture (classification run) | WEBCAM | NOT RUN |
| P27 | Failed calibration keeps its per-target evidence | WEBCAM | NOT RUN |
| P28 | 16.2/16.1 invariants intact post-16.3 | WEBCAM | NOT RUN |
| P29 | Residual self-consistency on real hardware (R1 invariant) | WEBCAM | NOT RUN |
| P30 | Voice-guided face positioning (spoken, no screen needed) | WEBCAM + SPEAKERS | NOT RUN |
| P31 | Nine-point spoken calibration in real target order | WEBCAM + SPEAKERS | NOT RUN |
| P32 | Honest spoken calibration failure + Recalibrate restart | WEBCAM + SPEAKERS | NOT RUN |
| P33 | Spoken target-selection feedback (transition-only, post-dwell) | WEBCAM + SPEAKERS | NOT RUN |
| P34 | Speech cancellation after stop/restart/pause/toggle | WEBCAM + SPEAKERS | NOT RUN |
| P35 | Keyboard fallback + screen-reader double-speech pass | LIVE BROWSER + SR | NOT RUN |
| P36 | Guidance offline (browser TTS) + TTS-absent resilience | LIVE BROWSER | NOT RUN |
| P37 | Face gate before any target (17.1 slow flow) | WEBCAM + SPEAKERS | NOT RUN |
| P38 | Speech-paced nine points with holds + nudges | WEBCAM + SPEAKERS | NOT RUN |
| P39 | Provisional black cursor honesty during calibration | LIVE BROWSER | NOT RUN |
| P40 | Post-fit validation pass → honest success | WEBCAM + SPEAKERS | NOT RUN |
| P41 | Validation failure → retry notice + honest verdict | WEBCAM + SPEAKERS | NOT RUN |
| P42 | Pause/resume/stop/recalibrate mid slow flow | WEBCAM + SPEAKERS | NOT RUN |
| P43 | No-TTS slow flow via speech-timeout watchdog | LIVE BROWSER | NOT RUN |
| P44 | Post-17.1 invariants intact (dwell/fences/ownership) | WEBCAM | NOT RUN |
| P45 | Field-evidence session rejected (off-viewport mapping) | WEBCAM | NOT RUN |
| P46 | accepted ≠ verified wording through validation | WEBCAM + SPEAKERS | NOT RUN |
| P47 | Off-viewport gaze honesty in running (dot hidden, no edge selection) | LIVE BROWSER | NOT RUN |
| P48 | Rerun failing session → held-out evidence on the fit line | WEBCAM | NOT RUN |
| P49 | Future cross-axis candidate must beat held-out, not training | LIVE BROWSER | NOT RUN |
| P50 | Post-17.3 invariants intact (diagnostics-only held-out) | WEBCAM | NOT RUN |
| P51 | Rerun failing session → scope-labeled verification, same honest rejection | WEBCAM | NOT RUN |
| P52 | Post-17.4 invariants intact (verification behavior unchanged) | WEBCAM | NOT RUN |
| P53 | Held-out pass on a real camera (four 30%/70% targets, gaze gated until all pass) | WEBCAM | NOT RUN |
| P54 | Held-out failure honesty (deliberate misalignment: honest retries, held-out message, no early success) | WEBCAM | NOT RUN |
| P55 | Post-17.5 invariants intact (dwell only after full protocol; pause/stop/recalibrate fences; opt-out parity) | WEBCAM | NOT RUN |
| P56 | Dense-grid experimental flow on a real camera (16 targets, "of 16" totals, unchanged held-out pass) | WEBCAM | NOT RUN |
| P57 | Dense-grid honesty + production parity (spoken/rendered counts; "no mapped point yet" pre-fit; production byte-identical) | WEBCAM + SPEAKERS | NOT RUN |
| P58 | Post-18 invariants intact (production default unchanged; dense pause/stop/recalibrate fences) | WEBCAM | NOT RUN |
| P59 | Phase 18.1 UI control: checkbox defaults OFF; nine-point flow untouched; opt-in + Start shows 16 targets/"of 16"; checkbox disabled mid-session; Stop + toggle + Start never mixes grids | WEBCAM + SPEAKERS | NOT RUN |

**Frame-delivery stalls and camera-track loss are different failures** with
different messages and recovery paths (table below in "Track loss vs frame
stall"). Covering the lens is NOT proof that video-frame delivery has
stalled and must not be recorded as a P9 pass.

## What automation already pins

| Property | Test suite |
|---|---|
| Watchdog vs dwell, pause/recalibrate hygiene, permission/timeout honesty, out-of-viewport clamping, start/stop races (P1–P4), camera-disconnection → honest error + full release (P5–P8, P13), orphan-stream release + live-stream restore (P9–P10), prompt camera-failure surfacing without the 30s timeout (P11–P12), pre-ended track caught at watch attach (P14), invalid-frame dwell cancellation (N1–N2), calibration residual advisory (N3), residual = live selection-path/window-basis error (N4), **frozen camera frames can never complete a dwell or feed calibration samples (Z1–Z2)**, **rVFC presented-frame gate: an advancing clock without presented frames never completes a dwell or feeds calibration (Z3–Z4)**, **stop mid-init clears the 30s timer and resolves promptly; a stream arriving after its run was abandoned is stopped on arrival (J1–J2)**, **gaze samples completing after pause() cannot feed the paused run — the discarded hold stays discarded (Z5)**, **worker feeds use the model's declared input names (`kps`, not the payload key `kpsTensor`) — the kpsTensor typo that froze calibration at 1/9 is caught by ORT-1.30-style feed validation (W9 + strict fake)**, **stage diagnostics count honestly: a stuck pipeline shows all-zero counters; samples/stale/invalid/settle drops each increment exactly once; recalibration resets; opt-out statuses carry no diagnostics field (D1–D4)**, **known raw coordinates land on their registered viewport targets through the REAL vendored mapping + screen→viewport conversion — a bisection-oracle integration test; neutering the conversion RED-fails it (and as `invalid`, via the honest residual) (K1)**, **the joint fit recovers a distance the old 10-value grid could never return (K3)**, **the settle window drops and counts transition frames and re-arms per target (K4)**, **unmappable calibration data → honest `invalid` (never ON) with Recalibrate recovering to a working dwell (K5)**, **the opt-in gazePoint diagnostic reports the real mapped point, clears on staleness, flags out-of-viewport, and never appears when off (K6)**, **calibration progress reflects accepted samples with real settling/collecting phases — hardcoding progress to 0 RED-fails it (M1/M1b)**, **per-target evidence through the REAL vendored mapping: 9 rows with exact fit-input means, median/MAD, real-path predicted-vs-expected residuals recomputed via public APIs (M2)**, **a rejected fit still records per-point predictions while gaze never runs on the discarded mapping (M3)**, **evidence is session-local: absent before any point, cleared on recalibrate and stop, opt-out default carries nothing (M4/M5)**, **one wild sample is exposed by mean-vs-median divergence with tiny MAD (M6)**, **every per-point residual equals hypot of its OWN stored mapped/target pair and the aggregate is their mean — through the production bundle with the real vendored mapping; a wrong-target residual mutation RED-fails it (R1)**, **calibration rows display the mean raw (the exact fit input) alongside the median so mapped/residual are reconcilable from displayed values (R2)** | `frontend/tests/peekr-gaze-reliability.test.ts`, `frontend/tests/peekr-worker-protocol.test.ts` |
| Pause/resume loop survival, no gesture across pause, single-pipeline start/stop races, permission denial, inference-failure honesty (F1–F3), camera-disconnection detection with zero frames (GL1–GL6), stale-frame fencing across restarts (GL5), loss during startup (GL7), already-ended track at attach (GL8), no dispatch during a failure streak + clear-on-null (F4), distinct DEGRADED state with one-shot announcement, recovery/pause/stop semantics of the degraded state (D1–D6), **frame-freeze watchdog: honest "frames stopped" degraded state, no dispatch from a stale picture, recovery, pause/hidden/stop fencing, restart isolation, one emit per episode (FZ-A–FZ-J)**, **Phase 12 freshness/lifecycle: rVFC canceled on stop (G), rAF fallback stays healthy on an advancing clock (H), clock-advancing-without-frames still stalls (J), exactly one watchdog interval per run, none past stop (K), 700ms low-frequency frames never false-stall (L); FZ-C now runs in true rAF-fallback mode**, **Phase 13: an rVFC callback dequeued from a dead run can neither stamp freshness nor tick a newer run (G2)** | `frontend/tests/gesture-reliability.test.ts` |
| Vendored eyetracking pump: worker rebind + replayed readiness across restarts (E1–E2), single-pump generation guard across stop→start during an awaited send (E3), play-listener replaced not stacked (E4), **worker bridge serializes inference requests (newest queued payload wins) and delivers a response only while its submission generation is current — out-of-order inversion is structural and a response in flight across stop/pause/restart can never feed the next run (E5)**, **three consecutive re-inits share one worker with readiness replayed and listeners never stacking (E6)**, **a rejected faceMesh.send is caught: bounded retries then an honest pump stop — no unhandled rejection, no hot loop, no log spam (E8)**, **the failure budget resets after genuine recovery; a same-init stop→start continues the episode; a new init renews it (E9)** | `frontend/tests/peekr-eyetracking.test.ts` |
| REAL worker.js message protocol under a fake ONNX runtime (the worker's own `self.ORT_URL` seam — no CDN, no model download): one-shot modelLoaded readiness and single session per worker life (W1, W8), pre-ready requests fail truthfully as "Model not initialized" and the same handler serves after readiness (W2), truthful modelLoadFailed on load error (W3), raw passthrough response format with exact feed names/dims (W4), unordered-capable completion documented — ordering is the main thread's serialization job (W5), inference failure returns {error} without corrupting the session (W6), malformed payloads fail safely (W7) | `frontend/tests/peekr-worker-protocol.test.ts` |
| Panel DEGRADED rendering + one-shot role="alert" (test 6), camera never restarted on failure, **frame-freeze watchdog cleared on unmount (test 7)**, **pending rVFC frame callback canceled on unmount (test 8)** | `frontend/tests/gesture-panel.test.tsx` |
| Calibration fit, dwell dispatch, ownership refusal, panel lifecycle | `peekr-gaze.test.ts`, `phase-gaze.test.ts`, `gaze-panel.test.tsx` |
| **Phase 17 voice guidance: face-positioning evaluator (no-face / all four directions / selfie-mirror convention / stability streak / reset / invalid-box honesty), guidance engine (transition dedupe + cooldowns, zero timers/listeners, cancel/repeat/dispose, 4-language catalogs, honest verdict phrases), REAL adapter integration (camera-started + point 1, nine points in actual source order, completion only after 30 accepted samples, success ONLY after the production fit accepts / failure phrase on a rejected fit, recalibrate restart, stop/pause/camera-lost lifecycle events, transition-only dwell-target + post-dwell selection verdicts, throwing guidance consumer never breaks the pipeline, invalid coords still dropped), panel wiring (voice default ON, aria-live demotion when speaking, repeat control, settings persistence, TTS-absent resilience, onGuidance seam), privacy static scan (no fetch/XHR/beacon/storage in guidance modules)** | `frontend/tests/gaze-voice-guidance.test.ts`, `frontend/tests/gaze-panel.test.tsx` (Phase 17 describe) |
| **Phase 17.1 slow calibration: face gate (steady-ready hold, stability-clock restart on any non-ready condition, no-face timeout fallback), speech pacing (post-speech reaction gate, min-display hold, nudge cadence, speech-timeout watchdog with no-TTS fallback, generation-fenced onSpoken chaining), honest provisional cursor (≥4-point accepted fit only, provisional flag dropped during validation, no pre-fit cursor), post-fit validation (consecutive in-radius hits, streak-break on miss, per-point timeout + bounded spoken retry, honest invalid + cleared fit on exhausted retries, success only after all 9 points, imprecise advisory retained), session hygiene (pause/resume re-announcement, stop/recalibrate resets, legacy no-slowCalibration byte-identity, no fabricated confidence), panel visuals (white target + positioning-hide, black data-provisional cursor during calibration, running cursor still checkbox-gated, stage-aware progress text), RED-proven (face-gate skip → 7 failures; radius disabled → 2 failures)** | `frontend/tests/gaze-slow-calibration.test.ts`, `frontend/tests/gaze-panel.test.tsx` (Phase 17.1 describe) |
| **Phase 17.2 gaze accuracy: the field-evidence fit (244px mean, 2 points off-window) is rejected by the in-viewport acceptance invariant — residual band alone documented as admitting it; provisional cursor never invented from an off-viewport fit; `validated: null/true/false` recorded and rendered as "accepted / accepted · verified / accepted · NOT verified" (pending/verified/failed alongside `rejected`); target resolution never runs during collection/validation; off-viewport mapped gaze still resolves the bounded point (G5) but can never accumulate dwell or dispatch (G6) with an in-viewport dispatch contrast; legacy flow rejects the same off-viewport fit (N5); panel hides the dot for out-of-viewport points and says "outside this window" while calibrating; progress stays pinned during sampling while the cursor follows real samples; RED-proven (acceptance check off → 2 failures, provisional check off → 1, dwell guard off → 1)** | `frontend/tests/gaze-slow-calibration.test.ts` (Phase 17.2 describe), `frontend/tests/peekr-gaze-reliability.test.ts` (N5, G6), `frontend/tests/gaze-panel.test.tsx` (Phase 17.2 tests) |
| **Phase 17.3 cross-axis model evaluation against REAL hardware evidence (permanent fixture): production equations reproduce the failing session exactly (d≈62.6cm, residual≈206px, TL (−315,195) vs panel (−313,197), 482/75px row residuals); bidirectional cross-coupling proven on the real raws (constant-x column Δrx 0.114 → 751px mapped spread; constant-y row Δry 0.033 → 135px); stable-but-inaccurate sampling documented (spreads ≤0.009, medians≈means, yet 482px residuals); 2D affine candidate reduces training error (≈185px < ≈206px) but FAILS leave-one-target-out (LOTO mean ≈302px > separable ≈268px, worst fold ≈699px, 2 held-out off-viewport) → NOT integrated per the phase rule; `fitCalibration` records the separable model's own LOTO held-out summary (`heldOut: {meanPx,maxPx}\|null`, null when <4 samples/non-finite, diagnostics-only — never gates acceptance); fit line renders "· held-out mean Xpx" when present, byte-identical legacy line when absent; real session driven through the REAL adapter → all 9 targets, TL x<0, honest "outside this window" rejection, held-out ≈180px at jsdom scale; RED-proven (heldOut forced null → 5 failures)** | `frontend/tests/gaze-mapping-models.test.ts`, `frontend/tests/fixtures/hardware-calibration-17-3.ts`, `frontend/tests/gaze-slow-calibration.test.ts` (Phase 17.3 describe), `frontend/tests/gaze-panel.test.tsx` (Phase 17.3 test) |
| **Phase 17.4 Peekr model audit + generalizable-mapping evaluation: vendored preprocessing pinned as verbatim upstream (d3ea61e, MIT; selfie/refine flags, landmark indices, `w−ulx−width` mirror ×2, kps selfie-space, /255+BGR+NCHW, [1,3,128,128]/[1,8], feed names input1/input2/kps, −270/350 constants, commit-pinned MODEL_URL, single-copy math guards); real ONNX executed in Node (I/O contract live — NOT webcam accuracy); T3 classification (stable, monotonic, correctly signed, cross-coupled: x-coupling >4× y-coupling); T4 five-candidate LOTO table on the real fixture (free-sep 195/270/693/1, affine 185/302/699/2, reduced 187/298/669/1, interaction 144/268/513/2 — interaction fits all 9 training points in-viewport yet still fails held-out) → ALL rule-false, NO mapping integrated, thresholds unchanged; T5 validation-independence finding (runtime verification re-checks the same nine fit positions — `validated: true` ≠ independent evidence) pinned by slow-flow structural test (validation names ≡ collection names) + grid guard; verified fit line scope-labeled "· verified (calibration positions)"; evidence tiers distinguished (`fit.meanResidualPx` training / `fit.heldOut` held-out diagnostic / `validated` runtime-at-positions / independent validation ABSENT, upstream-4-point pass recommended NOT implemented); full suite 640/640 (31 files); RED-proven (kps feed rename, interaction-term drop, rule relaxation ×3, validation-name rename — each reverted, residue clean)** | `frontend/tests/peekr-vendored-contract.test.ts`, `frontend/tests/gaze-mapping-models.test.ts` (Phase 17.4 describes), `frontend/tests/gaze-slow-calibration.test.ts` (Phase 17.4 describe), `frontend/tests/gaze-panel.test.tsx` (Phase 17.4 test) |
| **Phase 17.5 independent four-point held-out validation: upstream `validationPoints` (0.3/0.7 diagonals, d3ea61e) pinned as the held-out set, disjoint from the nine fitting targets and never added to the calibration dataset; held-out pass runs after the 9-position verification under the SAME accepted fit (never refit) and the SAME documented verification limits; `state: running` requires BOTH `validated` and `independentValidated`; held-out failure → honest invalid + own failure event (never calibration-failed), fit discarded, measured summaries kept; off-viewport held-out mappings dropped + streak reset; stale/no-movement attempts time out through the armed-deadline watchdog; pause/stop/recalibrate generation fence; `independentValidation.enabled:false` restores 17.4 behavior; panel: 30%/70% white targets, stage-aware honest progress/hint text, fit-line "· independent validation passed/failed" suffix, per-point honest target/measured/residual/passed rows (nulls never fabricated); SYNTHETIC-harness success keeps the pinned message "Gaze Control is on. Calibration verified."; full suite 652/652 (31 files); RED-proven (off-viewport guard off → drop-count failure, held-out targets merged onto the calibration grid → exact-set failure, held-out stage bypassed → protocol failure — each reverted, residue clean)** | `frontend/tests/gaze-slow-calibration.test.ts` (Phase 17.5 describe), `frontend/tests/gaze-panel.test.tsx` (Phase 17.5 describe) |
| **Phase 18 higher-density calibration experiment: experimental 4×4 dense grid (0.12/0.38/0.62/0.88, 16 sector-named points) opt-in ONLY via `slowCalibration.experimentalDenseGrid` (default false); production nine-grid byte-identical when off (no `total` key on any event, `fitGridTotal` 9, `fitTargets()` falls back); grid shares NO position with the nine-grid or the four held-out points (no leakage either direction); independent pass never reads `fitTargets()`; honest totals reach status (`fitGridTotal` 16), speech (`total` on point/point-advance/validation-point → `{total}` substitution in 4 languages, dense sector DIRECTIONS never the center fallback, legacy fallback `total ?? 9` byte-identical), and panel ("N of 16" collecting/verifying; dense names dashed-to-spaced); T5 pre-fit honesty: calibrating with no mapped point states "no mapped point yet" (role="status") and renders no cursor; SYNTHETIC model evaluation (deterministic ground truth, REAL `fitCalibration` + affine + ridge-quadratic + RBF-overfit candidates, train/held-out/viewport/outlier metrics, integration-rule verdicts; RBF train <1px yet held-out >fail band → rejected; affine earns the rule ON SYNTHETIC only) — NO candidate replaces production (T6: synthetic ≠ independent real evidence; user's real session ≈229px mean / ≈291px held-out REJECTED preserved verbatim); thresholds/radius/hits/hold/timeout/retries/protocol all unchanged; full suite 667/667 (32 files); RED-proven (fitTargets dense branch disabled → full-flow failure, {total} substitution removed → voice failure, dense point moved onto held-out coordinate → 4 structural/flow failures — each reverted, residue clean)** | `frontend/tests/gaze-dense-grid-experiment.test.ts` (NEW, 13 tests), `frontend/tests/gaze-panel.test.tsx` (Phase 18 describe) |
| **Phase 18.1 experimental 16-point calibration UI control: single panel checkbox "Experimental 16-point calibration (testing only)" — local component state, NEVER persisted, default OFF (nine-point production flow byte-identical when off); label states experimental + testing-only + next-Start semantics; checkbox disabled for the whole calibrating/running/paused session (no mid-session grid change) and re-enabled when the session is off; the cached controller is REBUILT on the next Start when the flag changed (controllerGridRef guard) so a nine-point session can never continue as sixteen or vice versa; flag read ONCE at controller build time (`experimentalDenseGrid` in slowCalibration opts); the 16 dense targets render at their real viewport positions (12/38/62/88% via cornerDots dense-* keys); four held-out validation points stay disjoint from every fitting point in both modes; failed dense experiment can never enable gaze navigation (`runAction` never fires post-failure); voice/visible counts consistent via existing `fitGridTotal`/`fitTotalProp`/`total ?? 9`; all camera/freshness/worker/residual-gate safeguards unchanged; full suite 672/672 (32 files); RED-proven (hardcoded `experimentalDenseGrid: true` in panel build → default-OFF test fails — reverted, residue clean)** | `frontend/components/GazeControlPanel.tsx`, `frontend/tests/gaze-panel.test.tsx` (Phase 18.1 describe, 4 tests), `frontend/tests/gaze-dense-grid-experiment.test.ts` (Phase 18.1 tests, 14 total) |
| Engine math, cooldown/re-arm, confirmation gating, panel lifecycle | `phase-gesture.test.ts`, `gesture-panel.test.tsx` |
| Camera ownership acquire/release/handoff | camera-ownership tests in the suites above |

## Frame freshness — signal, paths and browser differences (Phase 12)

**What counts as a fresh frame.**

- **Primary: `requestVideoFrameCallback` (rVFC).** The callback fires only
  when the browser PRESENTS a decoded frame for that element — the strongest
  in-page evidence that a new picture exists. The adapter stamps
  `Date.now()` inside the callback; the watchdog measures against that stamp
  and never samples `currentTime` itself, so a media clock that keeps
  advancing while no new frame is presented (browser-dependent behavior on
  stalled live streams) cannot mask a frozen camera.
- **Fallback (no rVFC): `requestAnimationFrame` + advancing `currentTime`.**
  The animation loop may tick over the same picture forever, so in this mode
  freshness requires `video.currentTime` to have changed since the last tick;
  past 250ms without clock movement the tick stops inferring, and the 1s
  watchdog declares the stall from the same evidence. **Documented
  limitation:** on an element without rVFC, a browser that advances the live
  clock without presenting frames is indistinguishable from a healthy camera
  (browser-dependent; not observable on the test fakes). Elements with no
  frame scheduler at all leave the loop idle (test environments only).
- **Gaze uses the same primary evidence:** Peekr's worker output is gated on
  rVFC stamps (`lastFramePresentedAt`) when the element supports it — worker
  messages re-send the SAME decoded picture when the pump keeps running over
  a frozen frame, and repetition is not evidence of looking. The
  `currentTime` fallback applies only to elements without rVFC; test fakes
  with no clock keep the gate inert rather than dropping frames.

**Supported paths.** (1) rVFC → presented-frame evidence (gesture ticks,
gesture watchdog, gaze dwell/calibration gate). (2) no rVFC → rAF +
`currentTime` (gesture only; gaze gate inert without a clock). (3) neither →
idle loop (never happens in a real browser).

**Browser differences.** rVFC is available in Chromium, Firefox and modern
Safari; older/WebKit variants may lack it, which is why the fallback exists.
The risky direction — clock advancing with no presented frames — is handled
by never trusting `currentTime` on rVFC-capable elements; on fallback-only
elements it is a documented blind spot (automation J pins the rVFC direction,
H pins that the fallback never false-stalls when frames genuinely arrive).

**Track loss vs frame stall (two different failures, two honest messages).**

| Condition | What ends | Gesture status | Gaze status | Recovery |
|---|---|---|---|---|
| Track terminates (unplug, permission revoke, driver kill) | the track (`ended`) | ERROR "Camera stopped unexpectedly…" within ~2s; modality disabled, ownership released | same ERROR path | Stop → fresh Start re-acquires the camera |
| Picture freezes, track stays live (driver pause, virtual-camera stall) | nothing — track open | DEGRADED "Camera frames stopped arriving…" after ~1s; inference stops on the stale picture; one emit per episode | dwell cancelled, no calibration samples, stale-gaze watchdog reports honestly | frames resume → SAME run recovers (no restart, no re-acquisition) |

**Manual frame-stall simulation — recipes (NOT RUN; no physical-device
verification claimed).**

- Simulate by pausing the SOURCE, not the lens: pause a virtual camera's
  output (OBS "Virtual Camera" stopped at the source, ManyCam/YouCam pause),
  a driver-level frame freeze, or a VM/remote-desktop camera passthrough
  freeze — the track must stay `live` while frames stop being presented.
- **Covering the lens is NOT a stall** — a covered lens keeps producing
  frames (dark pictures): that is the obstruction path (GE-6 inference
  failure), not the frame-stall path.
- A hardware shutter that ENDS the track is the disconnect path (C-5/C-6),
  not the stall path.

**Frame-stall scenarios (manual, each NOT RUN):**

| # | Scenario | Expected |
|---|---|---|
| FS-1 | Gesture running + partial hold; freeze the source >1s; restore | DEGRADED "Camera frames stopped arriving…" within ~1s (never a healthy ON, never the network apology); no action from the frozen picture; recovery to ON on the same run; fresh full hold fires once |
| FS-2 | Gaze dwelling + calibration mid-run; freeze the source longer than the dwell; restore | dwell cancels at the freeze (no phantom selection ever), calibration stops advancing at the freeze; after resume a fresh full hold / fresh samples required |
| FS-3 | Freeze the source, tab away and back mid-stall (C-10 combined with Phase 12 signal) | while hidden: auto-pause, no failure chatter; on return: honest DEGRADED (rVFC stamp went stale regardless of clock), recovery when frames resume |
| FS-4 | Stop mid-stall and mid-startup, restart immediately; repeat with the camera grant arriving late | "OFF" with no late DEGRADED or error (30s init timer cleared at stop, aborted start resolves promptly); the newer run's camera is never killed by the obsolete run's late stream; exactly one preview/one status stream; OS indicator matches (no leaked track) |
| FS-5 | 20× rapid start/stop with stalls interleaved | never more than one watchdog interval alive, one degraded emit per real episode, zero timers/callbacks (rVFC handles included) after the final stop |

Result lines for manual runs: `[ ] pass  [ ] fail  device/browser: ______`

## 1. CAMERA

**C-1 First-time permission grant (gesture).**
Preconditions: camera free, never denied for this origin.
Steps: Settings → enable Gesture Control → start it.
Expected: permission prompt appears; after grant, preview shows, status
reports starting → on; OS camera indicator on.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-2 Permission denial (gesture).**
Steps: deny the prompt (or revoke in browser site settings), start again.
Expected: honest "Camera permission denied" error, no model download
attempted, camera ownership released, Start available again.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-3 Ownership handoff PathFinder → Gesture.**
Steps: start PathFinder navigation (rear camera) → without stopping it,
start Gesture Control.
Expected: refused with "Camera is in use by …" message; PathFinder keeps
the camera; after PathFinder stops, Gesture starts normally.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-4 Mutual exclusion gaze ↔ gesture.**
Steps: start Gaze Control → start Gesture Control (and the reverse order).
Expected: the second feature is refused with an honest owner message; only
one ever holds the camera; the first one keeps working.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-5 Camera unplugged mid-run (gesture).**
Preconditions: gesture running, a hand visible. Steps: begin a palm/pinch
HOLD, then unplug/disable the camera (or close the laptop lid's camera
shutter) mid-hold; after replugging, press Start again.
Expected: within ~2 seconds the status becomes an error — "Camera stopped
unexpectedly…", the modality is disabled, the camera is released, the OS
indicator goes off (not a silent "on", not just an inference warning — that
warning path still applies when the camera stays alive but produces no usable
frames, e.g. obstruction); the interrupted hold NEVER completes — no action
fires across the camera loss or after replugging; after Start, gesture works
again (automation GL1–GL2, F4).
Result: [ ] pass  [ ] fail  device/browser: ______

**C-6 Camera lost mid-run during a gaze selection (gaze).**
Steps: start a dwell on a control, and while the dwell is in progress unplug
/ disable the camera.
Expected: within ~2 seconds the status becomes the same honest "Camera
stopped unexpectedly" error; the IN-PROGRESS dwell never completes (no
phantom selection at the moment of loss or after reconnect), the modality is
disabled, camera ownership released, preview cleared; Stop lands on "off", a
fresh Start re-acquires the camera and calibrates normally.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-7 Stop really releases the camera.**
Steps: run each feature, press Stop, watch the OS camera indicator/LED.
Expected: indicator goes off immediately on Stop for every feature; no
stray indicator after rapid start/stop cycles.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-8 Rapid start/stop/restart soak.**
Steps: 20× back-to-back start → stop → start on both features (including
interrupting startup while "Loading…"/"Starting camera…" shows).
Expected: exactly one pipeline ever (one preview, one status stream), no
late "error" overwriting "off", no camera leak, no console errors.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-9 Permission revoked while running.**
Preconditions: a feature running with a granted camera. Steps: revoke the
camera permission for this origin from browser site settings while it runs
(the track ends), then press Start again.
Expected: the same honest "Camera stopped unexpectedly" error within ~2s,
modality disabled, ownership released; pressing Start re-prompts for
permission (or reports the denial honestly) — nothing pretends to still see
the camera.
Result: [ ] pass  [ ] fail  device/browser: ______

**C-10 Background-tab suspend/restore during a frame stall (Phase 11).**
Preconditions: gesture or gaze running. Steps: freeze the camera picture
(driver-level pause, hardware shutter that keeps the track alive, or a VM
freeze) so frames stop arriving while the track stays live; mid-stall switch
tabs and return; then restore the picture.
Expected: while hidden no false failure appears (auto-pause, "PAUSED" line,
no action from stale state); on return the stall is reported honestly —
the gesture status shows the DEGRADED "Camera frames stopped arriving"
message (never a healthy ON, never the network apology), gaze keeps no
partial dwell; once frames resume both modalities recover on the same
run (status back to normal, no restart, no camera re-acquisition), and no
action fires from the frozen picture at any point (automation FZ-A–FZ-F,
Z1–Z2).
Result: [ ] pass  [ ] fail  device/browser: ______

## 2. GAZE

**G-1 Full 9-point calibration (desktop webcam).**
Steps: start Gaze Control; look at each highlighted corner until it
advances; finish the grid.
Expected: each corner advances only while actually looking at it; status →
"Calibration complete"; dwell then selects a focused target once per
dwell+cooldown window.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-2 Calibration honesty when looking away.**
Steps: during calibration, keep the head still but look elsewhere.
Expected: the corner does NOT advance (stability alone never completes a
corner); returning the gaze resumes the hold.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-3 Dwell select and re-arm.**
Steps: dwell on a registered control until it fires; keep staring; move off
the target and back.
Expected: exactly one action per hold; a repeat requires leaving the target
(off-target frame re-arms) plus the cooldown; no double-fire while staring.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-4 Poor lighting / no face.**
Steps: cover the camera or drop lighting during a dwell.
Expected: dwell cancels honestly (no selection completes on lost signal);
restoring the signal requires a fresh full hold.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-5 Pause/resume during calibration.**
Steps: pause mid-calibration, wait, resume.
Expected: calibration resumes at the same corner/progress (not jumped to
"running"); no pre-pause partial dwell fires on the first frame back.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-6 Permission denial (gaze).**
Steps: deny camera permission, start Gaze Control.
Expected: an honest "Camera permission denied" error appears promptly (the
core now reports the real gUM rejection — no 30-second timeout wait); no
modality enabled, ownership released, Start available again.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-7 Page backgrounded while running.**
Steps: switch tabs mid-run, return.
Expected: auto-pause while hidden (no inference), honest paused status,
resume on return without recalibration; no dwell fires across the gap.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-8 Recalibrate discards partial dwell.**
Steps: start a dwell, hit Recalibrate before it completes, finish
recalibration, look at the same target.
Expected: no fire from the pre-recalibration hold; a fresh full hold fires
once.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-9 Camera loss while paused, then resume (gaze).**
Steps: pause Gaze Control, unplug/disable the camera, then press Resume;
finally Start again with the camera restored.
Expected: the loss still surfaces as the honest "Camera stopped
unexpectedly" error (not a stale "paused"); Resume is a no-op — it never
claims running without a camera and never re-enables the modality; a fresh
Start re-acquires and calibrates normally.
Result: [ ] pass  [ ] fail  device/browser: ______

**G-10 Imprecise calibration surfaces an advisory (Phase 9).**
Steps: start Gaze Control and deliberately calibrate badly (glance toward
each corner instead of looking at it, or shift the head between corners);
finish the grid and read the status; then Recalibrate honestly and finish.
Expected: with a poor fit the status says the calibration was imprecise
(≈N px off) and suggests Recalibrate — gaze control still works, but the
status never falsely claims a clean calibration; after an honest
recalibration the status returns to "Calibration complete". (Automation
N3b pins that an imprecise fit still dispatches gaze — only the message
changes.)
Result: [ ] pass  [ ] fail  device/browser: ______

**G-11 Invalid gaze frames can never complete a dwell (Phase 9).**
Steps: start a dwell on a target, then repeatedly occlude one eye / lean
extreme off-axis / cover the camera so the model keeps emitting frames the
adapter cannot map (unusable outputs), for longer than the dwell duration;
restore the signal.
Expected: the dwell cancels during the unusable stretch — no selection
fires while the gaze signal is unusable; after the signal returns, a fresh
full hold is required (automation N1 pins exactly this: a frozen dwell can
never complete across invalid frames).
Result: [ ] pass  [ ] fail  device/browser: ______

**G-12 Frozen picture mid-dwell (camera alive, frames not advancing — Phase 11).**
Preconditions: gaze calibrated, dwelling on a control. Steps: freeze the
camera picture while the track stays live (driver pause / shutter / VM
freeze) in the middle of a dwell; keep the frozen picture longer than the
dwell duration; restore the picture.
Expected: the frozen frames are not treated as evidence of looking — the
dwell cancels during the freeze and NO selection fires no matter how long
the picture stays frozen (the stale-gaze watchdog stays silent only while
genuinely fresh frames flow); once real frames resume, a fresh full hold
is required to select (automation Z1 pins exactly this; Z2 pins that
calibration samples are never collected from a frozen picture).
Result: [ ] pass  [ ] fail  device/browser: ______

## 3. GESTURE

**GE-1 Open-palm cancel during a journey.**
Preconditions: an active guided journey. Steps: show a steady open palm
until it fires; keep holding it afterward.
Expected: exactly one cancel (journey stops); continued staring does not
repeat it until palm leaves view + cooldown passes.
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-2 Pinch select with a focused control.**
Steps: focus a registered control (tab/click), pinch.
Expected: the control's action runs exactly once per pinch engagement;
pinch with nothing focused → honest "no target" status, no action.
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-3 Thumb-up outside confirmation.**
Steps: show thumb-up with NO pending confirmation.
Expected: nothing happens (silent by design); with a pending
gesture-confirmable confirmation, it confirms through the existing flow
once.
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-4 Pause/resume mid-hold.**
Steps: build part of a palm hold → pause → wait 10s → resume.
Expected: the first frame back does not complete the pre-pause hold; a
fresh full hold fires once; resume reports running and frames are processed
again.
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-5 Page hidden mid-run.**
Steps: switch tabs while a hold is building; return.
Expected: auto-pause status, no frame processed while hidden, hold
discarded, resume works on return.
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-6 Model/camera failure streak (and degraded-state reporting, Phase 10).**
Steps: obstruct or disconnect the camera so inference fails continuously
for >2s while the camera stays alive (obstruction); while still obstructed,
pause and resume; then unplug the camera outright.
Expected: obstruction → the status line switches to "DEGRADED" (never a
healthy ON just because the camera is open) with ONE honest "keeps failing"
alert per failure streak (not a status every frame); while paused the line
shows "PAUSED", resume re-attaches "DEGRADED"; recovery (hand restored) →
line back to "ON" with the warning gone; stop → "OFF", warning cleared.
Unplugging → the dedicated "Camera stopped unexpectedly" error within ~2s
(code path automated by GL1–GL8; re-check on device).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-7 Permission denial.**
Same as C-2 (covered by automation R11 — re-check on the device).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-8 Restart during startup.**
Steps: interrupt "Starting camera…" with Stop, immediately Start again,
repeat while interruptions land during camera acquisition and model load.
Expected: single pipeline, one preview, ownership consistent, final Stop
turns everything off (automation R7–R9 — re-check on the device).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-9 Camera loss while paused, then resume (gesture).**
Steps: pause Gesture Control, unplug/disable the camera, then press Resume;
finally Start again with the camera restored.
Expected: the loss still surfaces as the honest "Camera stopped
unexpectedly" error (not a stale "paused"); Resume is a no-op — status
stays "error", no modality re-enabled; a fresh Start re-acquires, reports
running, and processes frames again (automation GL6 — re-check on device).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-10 Transient inference blip mid-hold (Phase 9).**
Steps: start Gesture Control; begin a pinch hold on a focused control;
briefly occlude the hand / cover the camera for well under the 50-frame
failure streak (a fraction of a second), then restore.
Expected: no false inference-failure warning for the brief blip (the
in-flight hold is cancelled and requires a fresh full hold — a hold that
was interrupted by failures can NEVER complete after the signal returns);
no action dispatches on recovery (automation F4 pins the no-dispatch /
fresh-hold semantics; F2 pins that the warning stays quiet for a blip).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-11 Persistent failure then recovery (Phase 9/10).**
Steps: keep the hand hidden / camera covered until the status line reads
"DEGRADED" with the inference-failure alert (GE-6); then restore the hand
and perform a pinch.
Expected: the DEGRADED line and its alert stay while the failure persists
(announced once, not per frame); after recovery the line returns to "ON"
and the alert clears on the next healthy inference, and a fresh full pinch
fires exactly once — no leftover state from the failure period causes an
extra or missed dispatch (automation F1/F3/D3–D5 pin the streak →
recovery → single-fire path).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-12 Frozen picture mid-hold (frames stop, track stays live — Phase 11).**
Preconditions: gesture running, a pinch/palm hold partially built. Steps:
freeze the camera picture while the track stays live (driver pause, shutter,
VM freeze); wait well over a second; restore the picture and perform a
fresh hold.
Expected: past ~1s without new frames the status switches to the honest
DEGRADED line "Camera frames stopped arriving…" (never a healthy ON just
because the track is open, never the network apology); the frozen picture
can NEVER build or complete a gesture — the partial hold is discarded and
no action fires during the stall (inference stops on the stale picture
entirely); once frames resume the SAME run recovers to ON (no restart, no
camera re-acquisition, camera indicator stays on) and a fresh full hold
fires exactly once (automation FZ-A–FZ-D, FZ-J).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-13 Stop during a pending stall watchdog, then restart (Phase 11).**
Steps: freeze the picture so a stall is imminent but not yet reported (or
just reported), press Stop, immediately Start again with the picture
restored; also stop mid-stall and wait past the stall threshold before
restarting.
Expected: Stop lands on "OFF" with no late "DEGRADED" appearing afterwards
(old watchdog callbacks are cleared/fenced); the new run starts clean — no
false stall message carried over, exactly one preview/one status stream,
frames processed again; rapid stall → stop → start → stall cycles never
produce more than one degraded announcement per real stall episode
(automation FZ-G–FZ-J).
Result: [ ] pass  [ ] fail  device/browser: ______

**GE-14 Keyboard fallback after a camera failure (Phase 11).**
Preconditions: gesture running, camera fails or the picture freezes (GE-6 /
GE-12 conditions). Steps: while the status shows the error/DEGRADED state,
operate the app with the keyboard (Tab/arrows/Enter) and touch only.
Expected: keyboard and touch paths work exactly as before the failure —
gaze/gesture are opt-in additions, never the only path; no console errors,
no focus traps, no stuck pending gesture state that hijacks the next key
press (message text itself points at the keyboard fallback).
Result: [ ] pass  [ ] fail  device/browser: ______

## 4. ACCESSIBILITY

**A-1 Status is announced.**
Steps: with a screen reader/NVDA/TalkBack running, start, pause, resume,
and fail each feature.
Expected: status lines (both panels use `role="status"` +
`aria-live="polite"`) are announced; the failure warning is announced; no
per-frame chatter.
Result: [ ] pass  [ ] fail  device/browser: ______

**A-2 Full operation without a camera.**
Steps: disable every camera-based modality; complete navigation, Ask,
grievance, and SOS flows via touch/keyboard only.
Expected: everything remains usable — gaze/gesture are opt-in additions,
never the only path; no errors from disabled modalities.
Result: [ ] pass  [ ] fail  device/browser: ______

**A-3 Large-target settings with dwell.**
Steps: enable bigTargets + gaze; dwell on controls.
Expected: dwell targets hit the enlarged hit areas; no mis-selection of
small adjacent controls.
Result: [ ] pass  [ ] fail  device/browser: ______

**A-4 Focus visibility for pinch.**
Steps: navigate by keyboard only, then pinch.
Expected: the pinch acts on the visible focused control (the registry's
focused-target resolution), never a guessed one; focus ring always visible.
Result: [ ] pass  [ ] fail  device/browser: ______

**A-5 Reduced motion / low vision.**
Steps: enable reduce-motion (and OS reduce motion) while calibrating.
Expected: the calibration target remains perceivable and the flow completes
without relying on fast animation alone.
Result: [ ] pass  [ ] fail  device/browser: ______

## Known limitations (honest list — Phase 8)

- **L1 — Gaze permission denial surfaces late — FIXED in Phase 8.** Peekr's
  core now reports the real gUM rejection through an optional `onError`
  callback the adapter passes in; NotAllowedError/NotFoundError appear
  immediately with permission/missing-camera specific messages (automation
  P11–P12, G3). Nothing was ever left running, and the generic-error branch
  is unchanged. Manual G-6 re-checks it on hardware.
- **L2 — Peekr exposes no gaze-confidence signal — investigated in Phase 9,
  honest placeholder documented.** The vendored core posts only the raw
  ONNX tensor (`{output: {cpuData: [x, y]}}`) — grep of
  `lib/control/peekr/` finds no confidence/quality value anywhere, and
  FaceMesh options are thresholds only. The `0.9` passed to `updateDwell`
  is a documented gate-passing placeholder, NOT a measured score; real
  gates are numeric validity, the calibration fit, and [0,1] clamping.
  What Phase 9 DID surface honestly: the calibration residual (mean
  per-corner fit error in px) now drives a post-calibration advisory
  message when it exceeds ~5% of the screen diagonal (automation N3);
  this is fit quality, never per-frame confidence, and it never gates
  activation. The smallest honest interface change to get real per-frame
  confidence: the Peekr worker must post `{output, confidence}` from a
  model with a confidence head — a model + worker change, explicitly NOT
  simulated in the adapter (automation N1–N3).
- **L3 — Camera disconnect produces no new frames — FIXED in Phase 8.** Both
  adapters now watch their streams' tracks for `ended` even with zero
  frames: unexpected termination sets an honest "Camera stopped
  unexpectedly" error, tears down inference/gaze (no stale actions), disables
  the modality, and releases camera ownership; an intentional stop never
  reports a false failure, and a stale run's `ended` can never touch a newer
  run (automation GL1–GL8, P5–P8, P13–P14). The separate inference-streak
  warning (L5) still covers the camera-alive-but-blocked case (GE-6).
  Manual C-5/C-6/G-9/GE-9 re-check the timing on hardware.
- **L4 — Overlapping Peekr restarts may transiently leak one video track —
  FIXED in Phase 8.** A superseded run that attaches its stream late now
  stops its own orphan track and restores the newer run's live stream on the
  element (automation P9–P10); a stop during init releases the stream that
  arrives afterwards (P2). Camera ownership was already consistent (P4).
  Full in-flight gUM cancellation inside Peekr core is still not possible —
  the adapter instead fences every attach point with the run token.
- **L5 — Gesture inference-failure state stays "running" — FIXED in Phase 10.**
  A failure streak crossing the 50-frame threshold now emits a distinct
  **"degraded"** status (emitted-status only: the internal state machine,
  camera, frame loop, pause/resume and stop semantics are unchanged); the
  panel renders an explicit DEGRADED line (never a healthy ON) with a
  one-shot `role="alert"` message, recovery returns to "running", and
  pause/resume/visibility re-attach the degraded warning while still broken
  (automation F1–F4, D1–D6, panel test 6; manual GE-6/GE-11 re-check it).
- **L6 — Legacy adapter is test-only.** `createGazeController`
  (`lib/control/gazeAdapter.ts`) is referenced only by tests; the live path
  is the Peekr adapter plus the shared `handleGazeIntent`. Re-verified by
  grep in Phase 9 — no code was deleted or modified.
- **L7 — Frozen camera picture went unreported (and could dispatch) — FIXED
  in Phase 11.** A track can stay live while the media clock stops
  delivering new pictures (hardware/driver stall): the gesture loop then
  reread the same frame forever — inference-failure counters never moved
  and no status ever told the user. Both adapters now key on frame
  freshness instead of track liveness. Gesture: past ~250ms the tick stops
  inferring (null-hand frame — a stale picture can never build/complete a
  gesture) and a 1s watchdog emits ONE honest DEGRADED "Camera frames
  stopped arriving" status per stall episode, recovering on the same run
  when frames resume; pause/hidden/stop/restart all fence the watchdog
  (automation FZ-A–FZ-J). Gaze: Peekr's rAF pump re-emits the SAME decoded
  frame when the picture freezes, which used to refresh `lastGazeAt`,
  blind the stale-gaze watchdog, and let a dwell COMPLETE on a frozen
  picture — frames from a frozen clock now refresh nothing, cancel the
  dwell, and never feed calibration samples (automation Z1–Z2). Manual
  C-10/G-12/GE-12–GE-13 re-check the timing on hardware.
- **L8 — Freshness evidence is browser-dependent — rVFC primary with a
  documented fallback (Phase 12).** The Phase 11 guards keyed on
  `currentTime`, which some browsers advance while no frame is presented —
  the watchdog could in theory stay blind to a live-stream stall, and the
  gaze gate could accept a lying clock. Both adapters now treat
  `requestVideoFrameCallback` (fires only on a presented frame) as the
  primary signal and never sample `currentTime` on rVFC-capable elements;
  the rAF+`currentTime` path remains only for elements without rVFC, where a
  clock advancing with no frames is undetectable (documented blind spot,
  browser-dependent). rVFC handles are now canceled on stop/unmount instead
  of being left to the run fence (automation J for the clock direction, H/L
  for never false-stalling the fallback, G + panel test 8 for handle
  cancellation, Z3–Z4 for the gaze gate; manual FS-1–FS-3 NOT RUN).
- **L9 — Gaze restart dead-hung on the 30s init timeout, and stop-mid-init
  left live timers — FIXED in Phase 12.** Three vendored-core lifecycle
  defects, each with a regression test: (1) `createWorker` returned the
  cached worker WITHOUT rebinding callbacks — the worker posts `modelLoaded`
  only once, so a second init's `onReady` never fired and EVERY gaze restart
  timed out after 30s (now rebinds and replays readiness, automation E1–E2);
  (2) `startInference` could double the rAF pump when a stop landed during
  an awaited `faceMesh.send()` (now generation-guarded, E3) and the video
  `play` listener was stacked per restart (now replaced, E4); (3) the
  adapter's 30s init timeout survived `stop()` and the abandoned start
  promise never settled (now cleared + aborted at stop: no hung caller, no
  late reject, automation J1). Stream attribution (`onStream` from core.js)
  also stops a superseded run's camera on arrival instead of guessing from
  whatever sits on the element (J2, P9) — manual C-8/GE-8/FS-4 re-check on
  hardware.
- **L10 — Gaze result ordering is structural, not model-attributed (Phase 13).**
  Neither MediaPipe FaceMesh, the ONNX worker, nor the ORT result object
  carries any frame identity, so a worker response cannot be proven to belong
  to a specific video frame. The strongest architecture-supported guard is
  implemented instead: the eyetracking bridge SUBMITS at most one inference
  request at a time (the newest queued payload wins), which makes
  out-of-order completion structurally impossible, and tags each submission
  with the pump's monotonic generation so a response in flight across
  stop/pause/restart is dropped instead of feeding the next run's
  calibration or dwell (automation E5, Z5). The gesture path needs no such
  fence: `recognizeForVideo` is synchronous (verified in the installed
  `@mediapipe/tasks-vision` typings), so inference and dispatch are
  frame-atomic with the presented-frame callback that armed them (automation
  G2 for the cross-run callback fence). A rejected `faceMesh.send` is now
  caught with a bounded-retry stop (5 consecutive failures) so the pump can
  neither die silently as an unhandled rejection nor hot-loop (automation
   E8); the stale-gaze watchdog reports the honest degraded state either way.
   Since Phase 14 the REAL `worker.js` is also executed in CI under a fake
   ONNX runtime swapped in through the worker's own documented
   `self.ORT_URL`/`self.PEEKR_MODEL_URL` override seam (no CDN, no model
   download, no new dependency): the message protocol itself — one-shot
   readiness, truthful load failures, pre-ready "Model not initialized",
   raw passthrough responses with exact feed names/dims, {error}
   containment for run failures and malformed payloads, and
   single-session/single-handler hygiene — is pinned by automation W1–W8,
   which also documents that the WORKER is unordered-capable (a later run
   may complete first): production ordering is therefore load-bearing on
   the main-thread serialization above (E5). There is no in-protocol
   termination; the production worker is cached for the page lifetime, and
   the failure budget of `faceMesh.send` renews only on genuine recovery or
   a new init (E9). The real ORT/WASM runtime and the real model file
   remain browser-only: live inference is NOT RUN on hardware. Manual
   FS-2/GE-12 re-check the pause/inference timing on hardware — NOT RUN.

## Device matrix

Record one row per real device actually tested:

| Device | OS | Browser | Date | Scenarios run | Result |
|---|---|---|---|---|---|
| (none yet) | | | | | |
