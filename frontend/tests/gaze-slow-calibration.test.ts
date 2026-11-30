import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FaceBox } from "@/lib/control/facePositioning";
import type { GuidanceEvent } from "@/lib/control/gazeVoiceGuidance";
import {
  createPeekrGazeController,
  PEEKR_CALIBRATION_TARGETS,
  PEEKR_INDEPENDENT_VALIDATION_TARGETS,
  type PeekrGazeStatus,
  type SlowCalibrationOptions,
} from "@/lib/control/peekrGazeAdapter";
import {
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { resetCameraOwnershipForTests } from "@/lib/control/cameraOwnership";
import { clearActiveTask } from "@/lib/dora/activeTask";

import { HARDWARE_17_3_ROWS } from "./fixtures/hardware-calibration-17-3";

/**
 * Phase 17.1 — slow audio-first calibration flow (T9 evidence).
 *
 * Covers the opt-in `slowCalibration` state machine in the REAL adapter
 * (fake Peekr core; only camera/model replaced): the face-positioning
 * prerequisite (T2), speech-paced white targets with reaction/min-display/
 * nudge pacing (T3), the honest provisional bootstrap cursor (T4), the
 * post-fit validation pass with real on-target verification (T5), and
 * pause/resume/recalibrate/stop session hygiene (T6).
 *
 * Speech output is MOCKED at the adapter's onGuidance seam: `onSpoken`
 * callbacks are captured and either invoked immediately (instant-TTS
 * simulation) or withheld (to exercise the speechTimeoutMs watchdog).
 * These are deterministic unit evidence — NOT audible hardware evidence
 * (see docs/GAZE_GESTURE_DEVICE_VALIDATION.md P37+ for the retest).
 */

const CLOCK = 1_000_000;
const SAMPLES_PER_TARGET = 30;
const CENTER_FACE: FaceBox = { x: 0.5, y: 0.5, width: 0.3, height: 0.35 };

const calibrationMath = {
  calculateCoefficients: (distToScreen: number) => ({
    coef_x: -270 / distToScreen,
    coef_y: 350 / distToScreen,
  }),
  moveCalibratedDot: (
    rawX: number,
    rawY: number,
    distToScreen: number,
    xIntercept: number,
    yIntercept: number
  ) => {
    const coefX = -270 / distToScreen;
    const coefY = 350 / distToScreen;
    return [
      (coefX * (rawX - 0.5) + xIntercept) * window.innerWidth,
      (coefY * rawY + yIntercept) * window.innerHeight,
    ];
  },
};

/** Raw gaze features per calibration corner (Peekr order — consistent fit). */
const CALIBRATION_RAW_POINTS: Array<[number, number]> = [
  [0.25, -0.2],
  [0, -0.2],
  [-0.25, -0.2],
  [0.25, 0],
  [0, 0],
  [-0.25, 0],
  [0.25, 0.2],
  [0, 0.2],
  [-0.25, 0.2],
];

/** SYNTHETIC (not webcam evidence) raws that the canonical synthetic
 *  mapping sends to the four INDEPENDENT held-out positions
 *  ((0.3,0.3)(0.7,0.3)(0.3,0.7)(0.7,0.7)): the 9-point grid maps
 *  x = 0.5 − 1.6·rawX, y = 0.5 + 2·rawY, so the exact inverses are
 *  rawX = (0.5 − x)/1.6 and rawY = (y − 0.5)/2. Used only to drive the
 *  production state machine deterministically. */
const INDEPENDENT_RAW_POINTS: Array<[number, number]> = [
  [0.125, -0.1], // (0.3, 0.3)
  [-0.125, -0.1], // (0.7, 0.3)
  [0.125, 0.1], // (0.3, 0.7)
  [-0.125, 0.1], // (0.7, 0.7)
];

type FakeTrack = { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null };
type FakeInitConfig = {
  onReady: () => void;
  onGaze: (gaze: any) => void;
  onFace?: (box: FaceBox | null) => void;
  onStream?: (stream: MediaStream) => void;
  video: any;
};

function makeFakePeekrCore() {
  const gazeListeners: Array<(gaze: any) => void> = [];
  const faceListeners: Array<(box: FaceBox | null) => void> = [];
  return {
    emitGaze(rawX: number, rawY: number) {
      gazeListeners.forEach((l) => l({ output: { cpuData: [rawX, rawY] } }));
    },
    emitFace(box: FaceBox | null) {
      faceListeners.forEach((l) => l(box));
    },
    initEyeTracking: vi.fn((config: FakeInitConfig) => {
      gazeListeners.length = 0;
      faceListeners.length = 0;
      gazeListeners.push(config.onGaze);
      if (config.onFace) faceListeners.push(config.onFace);
      const track: FakeTrack = { stop: vi.fn(), onended: null };
      const stream = { getTracks: () => [track] } as unknown as MediaStream;
      config.video.srcObject = stream;
      config.onStream?.(stream);
      config.onReady();
    }),
    runEyeTracking: vi.fn(),
    stopEyeTracking: vi.fn(),
    applyFilter: vi.fn((x: number, y: number) => [x, y] as [number, number]),
  };
}

function fakeVideo() {
  return { srcObject: null, play: async () => {} } as unknown as HTMLVideoElement;
}

/** Fast, honest slow-calibration config for deterministic tests. */
function fastSlow(overrides: Partial<SlowCalibrationOptions> = {}): SlowCalibrationOptions {
  return {
    faceStage: true,
    faceStableMs: 100,
    faceSignalTimeoutMs: 500,
    reactionMs: 50,
    minDisplayMs: 100,
    speechTimeoutMs: 200,
    nudgeAfterMs: 300,
    provisionalCursor: true,
    validation: {
      enabled: true,
      radiusRatio: 0.02,
      hitsRequired: 2,
      minHoldMs: 50,
      pointTimeoutMs: 400,
      maxRetriesPerPoint: 1,
    },
    ...overrides,
  };
}

function createSlowHarness(
  opts: {
    slow?: SlowCalibrationOptions | false;
    autoSpeech?: boolean; // invoke onSpoken synchronously (instant TTS)
    peekrCalibration?: typeof calibrationMath;
    /** Phase 17.2: override target resolution (records every resolved
     *  point through the real getFocusedGazeTargetId seam). */
    resolve?: (point: { x: number; y: number }) => string | null;
  } = {}
) {
  const core = makeFakePeekrCore();
  const statuses: PeekrGazeStatus[] = [];
  const guidance: Array<GuidanceEvent> = [];
  const pendingOnSpoken: Array<() => void> = [];
  const autoSpeech = opts.autoSpeech !== false;
  const runAction = vi.fn();
  setEnabledRemoteModalities(["gaze"]);
  setControlActionExecutor({ runAction });
  const controller = createPeekrGazeController({
    video: fakeVideo(),
    onStatus: (s) => statuses.push(s),
    getEnabled: () => true,
    loadFaceMeshScript: async () => {},
    peekrCore: core,
    peekrCalibration: opts.peekrCalibration ?? calibrationMath,
    calibrationSettleMs: 0,
    emitGazePoint: true,
    // Phase 17.2: the evidence bundle (incl. accepted/verified state) is
    // always collected here so tests can assert both honesty facts.
    collectCalibrationDiagnostics: true,
    // guidance recording is ALWAYS on (legacy flow included); only the
    // slowCalibration option itself is optional.
    onGuidance: (event, onSpoken) => {
      guidance.push(event);
      if (!onSpoken) return;
      if (autoSpeech) onSpoken();
      else pendingOnSpoken.push(onSpoken);
    },
    getFocusedGazeTargetId: opts.resolve ?? (() => null),
    ...(opts.slow === false ? {} : { slowCalibration: opts.slow ?? fastSlow() }),
  });
  return {
    core,
    statuses,
    guidance,
    pendingOnSpoken,
    controller,
    runAction,
    kinds: () => guidance.map((e) => e.kind),
    lastStatus: () => statuses.at(-1),
    advance: (ms: number) => vi.advanceTimersByTime(ms),
  };
}

/** Feed face observations until the faceStableMs gate fires. The evaluator
 *  needs readyStreak (3) consecutive observations before it reports
 *  "face-ready" — only then does the adapter's stability clock start. */
function passFacePositioning(h: ReturnType<typeof createSlowHarness>) {
  h.core.emitFace(CENTER_FACE); // 1: streak building (unstable)
  h.advance(20);
  h.core.emitFace(CENTER_FACE); // 2: streak building
  h.advance(20);
  h.core.emitFace(CENTER_FACE); // 3: face-ready → stability clock starts
  h.advance(120); // ≥ faceStableMs (100)
  h.core.emitFace(CENTER_FACE); // held steady → face-ready-hold → point 1
}

/** Collect one full calibration point (post-speech): 30 samples + min-display.
 *  The advance after the samples guarantees ≥1 watchdog tick (250ms) so the
 *  min-display hold always commits deterministically. */
function drivePoint(h: ReturnType<typeof createSlowHarness>, raw: [number, number]) {
  h.advance(60); // past reaction (50)
  for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(raw[0], raw[1]);
  h.advance(300); // past min-display (100) + a full watchdog period
}

function beginCollection(h: ReturnType<typeof createSlowHarness>) {
  passFacePositioning(h); // face-ready-hold → point 1 (auto-spoken)
  h.advance(60); // past point-1 reaction
}

/** Drive all 9 collection points (consistent synthetic data → good fit). */
function driveFullCollection(h: ReturnType<typeof createSlowHarness>) {
  beginCollection(h);
  for (const raw of CALIBRATION_RAW_POINTS) drivePoint(h, raw);
}

/** One on-target validation frame (raw maps to the current target). */
function validationHitFrame(h: ReturnType<typeof createSlowHarness>, step: number) {
  h.advance(60); // past reaction
  const raw = CALIBRATION_RAW_POINTS[step];
  h.core.emitGaze(raw[0], raw[1]);
}

/** Drive a full validation pass: 2 on-target hits (minHold 50ms) per point. */
function driveFullValidation(h: ReturnType<typeof createSlowHarness>) {
  for (let step = 0; step < PEEKR_CALIBRATION_TARGETS.length; step++) {
    validationHitFrame(h, step); // hit 1 → streak starts
    h.advance(60); // ≥ minHold (50)
    h.core.emitGaze(
      CALIBRATION_RAW_POINTS[step][0],
      CALIBRATION_RAW_POINTS[step][1]
    ); // hit 2 → verified (hits ≥ 2, streak ≥ 50)
  }
  // Phase 17.5: the 9-position pass chains into the independent held-out
  // pass (default-on) — drive it too so "full validation" reaches running.
  driveIndependentValidation(h);
}

/** One on-target held-out frame (synthetic raw maps to the independent target). */
function independentHitFrame(h: ReturnType<typeof createSlowHarness>, step: number) {
  h.advance(60); // past reaction
  const raw = INDEPENDENT_RAW_POINTS[step];
  h.core.emitGaze(raw[0], raw[1]);
}

/** Drive the independent four-point pass: 2 on-target hits per point. */
function driveIndependentValidation(h: ReturnType<typeof createSlowHarness>) {
  for (let step = 0; step < PEEKR_INDEPENDENT_VALIDATION_TARGETS.length; step++) {
    independentHitFrame(h, step); // hit 1 → streak starts
    h.advance(60); // ≥ minHold (50)
    h.core.emitGaze(
      INDEPENDENT_RAW_POINTS[step][0],
      INDEPENDENT_RAW_POINTS[step][1]
    ); // hit 2 → verified (hits ≥ 2, streak ≥ 50)
  }
}

describe("Phase 17.1 — slow calibration: face-positioning stage (T2)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("no target and no samples are accepted during positioning (item 1)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    expect(h.lastStatus()?.calibration?.stage).toBe("positioning");
    expect(h.kinds()).toContain("face-instructions");
    expect(h.kinds()).not.toContain("point");
    // frames arriving during positioning collect NOTHING
    for (let i = 0; i < 50; i++) h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(0);
    expect(h.lastStatus()?.calibration?.stage).toBe("positioning");
    h.controller.stop();
  });

  it("a steady centered face starts collection only after faceStableMs (item 1)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    h.core.emitFace(CENTER_FACE); // streak building
    h.advance(20);
    h.core.emitFace(CENTER_FACE);
    h.advance(20);
    h.core.emitFace(CENTER_FACE); // face-ready → stability clock starts
    h.advance(60); // < faceStableMs (100)
    h.core.emitFace(CENTER_FACE); // 60ms of stability — not yet
    expect(h.kinds()).not.toContain("face-ready-hold");
    expect(h.kinds()).not.toContain("point");
    h.advance(60); // total stability now 120 ≥ 100
    h.core.emitFace(CENTER_FACE);
    expect(h.kinds()).toContain("face-ready-hold");
    expect(h.kinds()).toContain("point");
    expect(h.lastStatus()?.calibration?.stage).toBe("collecting");
    h.controller.stop();
  });

  it("ANY non-ready condition restarts the stability clock (item 1)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    h.core.emitFace(CENTER_FACE); // streak building
    h.advance(20);
    h.core.emitFace(CENTER_FACE);
    h.advance(20);
    h.core.emitFace(CENTER_FACE); // face-ready → clock at t0
    h.advance(60);
    h.core.emitFace(null); // instability resets the streak AND the clock
    h.advance(20);
    h.core.emitFace(CENTER_FACE); // streak restarts (1/3)
    h.advance(20);
    h.core.emitFace(CENTER_FACE); // (2/3)
    h.advance(20);
    h.core.emitFace(CENTER_FACE); // ready again → NEW clock at t1
    h.advance(60); // only 60ms of NEW stability — under 100
    h.core.emitFace(CENTER_FACE);
    expect(h.kinds()).not.toContain("face-ready-hold");
    h.advance(60); // now stable
    h.core.emitFace(CENTER_FACE);
    expect(h.kinds()).toContain("face-ready-hold");
    h.controller.stop();
  });

  it("no face signal AT ALL proceeds generically after the signal timeout (item 2)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    // no emitFace ever — the timeout (500ms) must proceed truthfully with the
    // generic instruction that already played (no invented directional claim)
    expect(h.kinds()).not.toContain("face");
    h.advance(600);
    expect(h.kinds()).toContain("point");
    expect(h.lastStatus()?.calibration?.stage).toBe("collecting");
    h.controller.stop();
  });

  it("face signal present but NEVER ready keeps guiding — never auto-starts (item 3)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    for (let i = 0; i < 30; i++) {
      h.core.emitFace({ x: 0.1, y: 0.5, width: 0.3, height: 0.35 }); // face-left forever
      h.advance(50); // 1500ms ≫ the 500ms signal timeout
    }
    const faceEvents = h.guidance.filter((e) => e.kind === "face");
    expect(faceEvents.length).toBeGreaterThan(1); // kept guiding
    expect(h.kinds()).not.toContain("point"); // never started collection
    expect(h.lastStatus()?.calibration?.stage).toBe("positioning");
    h.controller.stop();
  });
});

describe("Phase 17.1 — slow calibration: speech-paced targets (T3)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("samples BEFORE the speech finishes are rejected as pre-acceptance drops (item 4)", async () => {
    const h = createSlowHarness({ autoSpeech: false });
    await h.controller.start();
    passFacePositioning(h);
    h.pendingOnSpoken.shift()?.(); // face-ready-hold completes → point 1 announced
    // point 1's speech is still pending: its samples must all be rejected
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(0);
    expect(h.controller.getDiagnostics().droppedSettle).toBeGreaterThanOrEqual(
      SAMPLES_PER_TARGET
    );
    h.controller.stop();
  });

  it("the speechTimeoutMs watchdog proceeds when TTS never calls back (item 5)", async () => {
    const h = createSlowHarness({ autoSpeech: false });
    await h.controller.start();
    passFacePositioning(h);
    h.pendingOnSpoken.shift()?.(); // hold completes → point 1 announced (pending)
    // point-1 speech deadline = emit + 200ms; the watchdog (250ms cadence)
    // must tick AFTER it — advance past one full watchdog period.
    h.advance(500);
    h.advance(60); // past the reaction delay armed by the deadline
    h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(1);
    h.controller.stop();
  });

  it("the reaction delay after speech gates early samples (item 6)", async () => {
    const h = createSlowHarness(); // instant speech completion
    await h.controller.start();
    passFacePositioning(h); // chained instantly → reaction (50ms) just armed
    h.core.emitGaze(0.25, -0.2); // inside the reaction window
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(0);
    h.advance(60);
    h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(1);
    h.controller.stop();
  });

  it("a completed point is HELD on screen until minDisplayMs before advancing (item 7)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h); // point 1 at t, reaction already elapsed by this helper
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0.25, -0.2);
    // 30 samples arrived ~60ms after the point appeared — under minDisplayMs
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([]);
    expect(h.lastStatus()?.calibration?.step).toBe(0);
    h.advance(300); // min-display deadline passes (≥1 watchdog tick) → commits
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([
      { kind: "point-advance", completedIndex: 0, nextName: "top-center" },
    ]);
    h.controller.stop();
  });

  it("a stuck target is nudged (point-nudge) — the flow never hangs (item 8)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    h.advance(60);
    for (let i = 0; i < 5; i++) h.core.emitGaze(0.25, -0.2); // far from 30
    expect(h.kinds()).not.toContain("point-nudge");
    h.advance(400); // > nudgeAfterMs (300) → watchdog nudge
    expect(h.kinds()).toContain("point-nudge");
    expect(h.guidance.filter((e) => e.kind === "point-nudge")[0]).toEqual({
      kind: "point-nudge",
      index: 0,
    });
    h.controller.stop();
  });

  it("each next point's speech begins only after the previous point committed (item 18)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    // mid-point-1: exactly ONE point announcement, no advances
    expect(h.guidance.filter((e) => e.kind === "point")).toEqual([
      { kind: "point", index: 0, name: "top-left" },
    ]);
    drivePoint(h, CALIBRATION_RAW_POINTS[0]);
    const advances = h.guidance.filter((e) => e.kind === "point-advance");
    expect(advances).toEqual([
      { kind: "point-advance", completedIndex: 0, nextName: "top-center" },
    ]);
    // samples for point 2 are gated until its (instant) speech completes —
    // with autoSpeech the gate is instantaneous; with manual speech they drop:
    h.controller.stop();
  });

  it("voice-off (no guidance consumer) never stalls the flow — onSpoken completes immediately (item 19)", async () => {
    const h = createSlowHarness({ slow: fastSlow({ faceStage: false }) });
    // replace the controller with one that has NO onGuidance at all
    const core = makeFakePeekrCore();
    const statuses: PeekrGazeStatus[] = [];
    const controller = createPeekrGazeController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: core,
      peekrCalibration: calibrationMath,
      calibrationSettleMs: 0,
      emitGazePoint: true,
      getFocusedGazeTargetId: () => null,
      slowCalibration: fastSlow({ faceStage: false }),
    });
    await controller.start();
    for (const raw of CALIBRATION_RAW_POINTS) {
      h.advance(60);
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) core.emitGaze(raw[0], raw[1]);
      h.advance(300);
    }
    // validation runs the same way (no consumer → immediate completion)
    for (let step = 0; step < PEEKR_CALIBRATION_TARGETS.length; step++) {
      h.advance(60);
      core.emitGaze(CALIBRATION_RAW_POINTS[step][0], CALIBRATION_RAW_POINTS[step][1]);
      h.advance(60);
      core.emitGaze(CALIBRATION_RAW_POINTS[step][0], CALIBRATION_RAW_POINTS[step][1]);
    }
    // Phase 17.5: the held-out four-point pass also completes immediately
    // without a consumer (voice-off path).
    for (let step = 0; step < PEEKR_INDEPENDENT_VALIDATION_TARGETS.length; step++) {
      h.advance(60);
      core.emitGaze(INDEPENDENT_RAW_POINTS[step][0], INDEPENDENT_RAW_POINTS[step][1]);
      h.advance(60);
      core.emitGaze(INDEPENDENT_RAW_POINTS[step][0], INDEPENDENT_RAW_POINTS[step][1]);
    }
    expect(statuses.at(-1)?.state).toBe("running");
    controller.stop();
  });
});

describe("Phase 17.1 — slow calibration: provisional cursor (T4)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("no provisional cursor before 4 completed points (item 9)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    drivePoint(h, CALIBRATION_RAW_POINTS[0]);
    drivePoint(h, CALIBRATION_RAW_POINTS[1]);
    drivePoint(h, CALIBRATION_RAW_POINTS[2]); // 3 points — under the threshold
    h.advance(60);
    h.core.emitGaze(0.25, -0.2);
    const withPoint = h.statuses.filter((s) => s.gazePoint != null);
    expect(withPoint.length).toBe(0);
    h.controller.stop();
  });

  it("after ≥4 points the provisional cursor appears — flagged, never labeled calibrated (item 9)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    for (let i = 0; i < 4; i++) drivePoint(h, CALIBRATION_RAW_POINTS[i]);
    h.advance(60);
    h.core.emitGaze(0.25, -0.2); // 5th point, provisional fit exists
    h.advance(120); // past the gazePoint emit throttle
    h.core.emitGaze(0.25, -0.2);
    const provisional = h.statuses.filter((s) => s.gazePoint?.provisional === true);
    expect(provisional.length).toBeGreaterThan(0);
    // honest vocabulary: the session is STILL calibrating (never "running")
    expect(provisional.at(-1)?.state).toBe("calibrating");
    expect(provisional.at(-1)?.calibration?.stage).toBe("collecting");
    h.controller.stop();
  });

  it("the provisional cursor is absent during positioning and validation uses the accepted fit (item 9)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    // positioning: frames produce no gazePoint at all
    h.core.emitGaze(0.25, -0.2);
    expect(h.statuses.every((s) => s.gazePoint == null)).toBe(true);
    driveFullCollection(h);
    // validation: a fresh mapped frame emits a NON-provisional cursor
    validationHitFrame(h, 0);
    h.advance(120);
    h.core.emitGaze(CALIBRATION_RAW_POINTS[0][0], CALIBRATION_RAW_POINTS[0][1]);
    const pts = h.statuses.filter((s) => s.gazePoint != null);
    expect(pts.length).toBeGreaterThan(0);
    expect(pts.at(-1)?.gazePoint?.provisional).toBeFalsy();
    expect(pts.at(-1)?.calibration?.stage).toBe("validating");
    h.controller.stop();
  });
});

describe("Phase 17.1 — slow calibration: post-fit validation pass (T5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("an accepted fit starts validation — state stays calibrating, no success yet (item 11)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    expect(h.kinds()).toContain("validation-start");
    expect(h.kinds()).toContain("validation-point");
    expect(h.kinds()).not.toContain("validation-success");
    expect(h.kinds()).not.toContain("calibration-success");
    expect(h.lastStatus()?.state).toBe("calibrating");
    expect(h.lastStatus()?.calibration?.stage).toBe("validating");
    // Phase 17.2: accepted-but-not-yet-verified — the fit carries NO
    // verification claim while validation is still pending (asserted on
    // the latest bundle-carrying status; plain progress emissions are
    // partial statuses without the evidence bundle)
    const pending = h.statuses.filter((s) => s.calibrationDiagnostics != null).at(-1);
    expect(pending?.calibrationDiagnostics?.rejected).toBe(false);
    expect(pending?.calibrationDiagnostics?.validated).toBeNull();
    h.controller.stop();
  });

  it("on-target hits verify every point and only then enable gaze (item 12)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveFullValidation(h);
    const oks = h.guidance.filter((e) => e.kind === "validation-point-ok");
    expect(oks.length).toBe(PEEKR_CALIBRATION_TARGETS.length);
    expect(h.kinds()).toContain("validation-success");
    expect(h.kinds()).not.toContain("calibration-success");
    expect(h.lastStatus()?.state).toBe("running");
    expect(h.lastStatus()?.message).toBe("Gaze Control is on. Calibration verified.");
    // Phase 17.2: accepted AND verified are both recorded (not inferred)
    expect(h.lastStatus()?.calibrationDiagnostics?.rejected).toBe(false);
    expect(h.lastStatus()?.calibrationDiagnostics?.validated).toBe(true);
    h.controller.stop();
  });

  it("a miss breaks the consecutive streak — verification needs a real hold (item 13)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    validationHitFrame(h, 0); // hit 1 — streak starts
    h.advance(10);
    h.core.emitGaze(CALIBRATION_RAW_POINTS[4][0], CALIBRATION_RAW_POINTS[4][1]); // miss (maps far)
    expect(h.lastStatus()?.calibration?.validationHits).toBe(0);
    expect(h.kinds()).not.toContain("validation-point-ok");
    h.controller.stop();
  });

  it("a timed-out validation attempt announces failure and RETRIES THE SAME point (item 14)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    // no on-target hits → the attempt clock (pointTimeoutMs 400) expires
    h.advance(60);
    h.core.emitGaze(CALIBRATION_RAW_POINTS[4][0], CALIBRATION_RAW_POINTS[4][1]);
    h.advance(500); // deadline + ≥1 watchdog tick → ONE retry window
    const failed = h.guidance.filter((e) => e.kind === "validation-point-failed");
    expect(failed.length).toBe(1);
    expect(failed[0]).toEqual({ kind: "validation-point-failed", index: 0 });
    // still calibrating — the SAME point is retried, never skipped
    expect(h.lastStatus()?.state).toBe("calibrating");
    expect(h.lastStatus()?.calibration?.step).toBe(0);
    h.controller.stop();
  });

  it("exhausted retries FAIL the calibration honestly — no success claim (item 14)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    for (let i = 0; i < 60; i++) {
      h.advance(50);
      h.core.emitGaze(CALIBRATION_RAW_POINTS[4][0], CALIBRATION_RAW_POINTS[4][1]);
    }
    expect(h.kinds()).toContain("calibration-failed");
    expect(h.kinds()).not.toContain("validation-success");
    expect(h.kinds()).not.toContain("calibration-success");
    expect(h.lastStatus()?.state).toBe("invalid");
    // Phase 17.2: the fit was ACCEPTED but verification FAILED — both facts
    // stay on the record (the panel renders "accepted · NOT verified")
    expect(h.lastStatus()?.calibrationDiagnostics?.rejected).toBe(false);
    expect(h.lastStatus()?.calibrationDiagnostics?.validated).toBe(false);
    // the unusable mapping is discarded: no cursor can be emitted anymore
    h.advance(120);
    h.core.emitGaze(0.25, -0.2);
    expect(h.statuses.at(-1)?.gazePoint ?? null).toBeNull();
    h.controller.stop();
  });
});

describe("Phase 17.2 — gaze accuracy: acceptance honesty, verification state, off-viewport contract (T5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  /** Phase 17.2 fixture: y→x cross-contamination (rawY shifts the mapped
   *  x) — the residual ALONE (~108px, under the 15% fail band of the
   *  1024×768 jsdom viewport) would ADMIT this fit, yet its predictions
   *  for the top-left (−50px) and bottom-right (1074px) targets land
   *  OUTSIDE the window: the exact shape of the field evidence
   *  ("Fit: accepted" while the cursor could never reach the controls). */
  const crossTermMath = {
    calculateCoefficients: calibrationMath.calculateCoefficients,
    moveCalibratedDot: (
      rawX: number,
      rawY: number,
      distToScreen: number,
      xIntercept: number,
      yIntercept: number
    ) => {
      const px = calibrationMath.moveCalibratedDot(rawX, rawY, distToScreen, xIntercept, yIntercept);
      return [px[0] + rawY * 800, px[1]];
    },
  };

  it("the field-evidence fit is admitted by residual alone — why the in-viewport invariant exists", () => {
    // the reported session: 9 residuals, viewport ≈1530×730, 2 of the
    // mapped calibration points fell outside the window (x = −144, −110)
    const residuals = [330, 230, 182, 264, 63, 137, 520, 197, 272];
    const mean = residuals.reduce((a, b) => a + b, 0) / residuals.length;
    const diag = Math.hypot(1530, 730);
    expect(Math.round(mean * 10) / 10).toBe(243.9);
    // inside the FAILURE band → the residual gate alone says "accepted"
    expect(mean).toBeLessThan(diag * 0.15); // 243.9 < 254.3
    expect(mean).toBeGreaterThan(diag * 0.05); // already past the warn band
    const offViewport = [
      { x: -144, y: 99 },
      { x: -110, y: 264 },
      { x: 264, y: 402 }, // in-window sample
    ].filter((p) => p.x < 0 || p.x > 1530 || p.y < 0 || p.y > 730);
    expect(offViewport).toHaveLength(2); // the points that made it unusable
  });

  it("an accepted-by-residual fit mapping targets outside the window is REJECTED before validation", async () => {
    const h = createSlowHarness({ peekrCalibration: crossTermMath });
    await h.controller.start();
    driveFullCollection(h);
    const diag = h.lastStatus()?.calibrationDiagnostics;
    expect(diag?.rejected).toBe(true);
    expect(diag?.validated).toBeNull(); // never a verification claim
    // the residual band alone would have admitted it — the rejection is
    // the in-viewport invariant, not a tuned threshold
    expect(diag?.fit?.meanResidualPx ?? Number.POSITIVE_INFINITY).toBeLessThan(
      Math.hypot(window.innerWidth, window.innerHeight) * 0.15
    );
    expect(h.lastStatus()?.state).toBe("invalid");
    expect(h.lastStatus()?.message).toContain("outside this window");
    expect(h.kinds()).toContain("calibration-failed");
    expect(h.kinds()).not.toContain("validation-start");
    expect(h.kinds()).not.toContain("calibration-success");
    expect(h.controller.isRunning()).toBe(false);
    // the rejected mapping never drives a cursor either
    h.advance(120);
    h.core.emitGaze(0.25, -0.2);
    expect(h.statuses.at(-1)?.gazePoint ?? null).toBeNull();
    h.controller.stop();
  });

  it("no provisional cursor is invented from a bootstrap fit that maps off-viewport (item 9)", async () => {
    const h = createSlowHarness({ peekrCalibration: crossTermMath });
    await h.controller.start();
    beginCollection(h);
    for (let i = 0; i < 4; i++) drivePoint(h, CALIBRATION_RAW_POINTS[i]); // fit eligible
    h.advance(60);
    h.core.emitGaze(0.25, -0.2);
    h.advance(120); // past the gazePoint emit throttle
    h.core.emitGaze(0.25, -0.2);
    // a defensible bootstrap fit would render the provisional dot here
    // (canonical data does — item 9 pins that); this one is off-viewport
    // so NO cursor is invented from it
    expect(h.statuses.filter((s) => s.gazePoint != null)).toHaveLength(0);
    expect(h.lastStatus()?.state).toBe("calibrating");
    h.controller.stop();
  });

  it("target resolution never runs during collection or validation — mid-flow gaze is never actionable", async () => {
    const resolve = vi.fn(() => null);
    const h = createSlowHarness({ resolve });
    await h.controller.start();
    driveFullCollection(h);
    driveFullValidation(h);
    expect(h.lastStatus()?.state).toBe("running");
    expect(resolve).not.toHaveBeenCalled(); // fit + verification only LOOKED at points
    h.advance(60);
    h.core.emitGaze(-0.25, 0); // running → now the seam is live
    expect(resolve).toHaveBeenCalled();
    h.controller.stop();
  });

  it("during sampling the progress stays pinned; the cursor follows the actual gaze samples (items 7/9)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    for (let i = 0; i < 4; i++) drivePoint(h, CALIBRATION_RAW_POINTS[i]);
    h.advance(60);
    h.core.emitGaze(0.25, -0.2);
    h.advance(120);
    h.core.emitGaze(0.25, -0.2);
    const samples1 = h.statuses.filter((s) => s.gazePoint != null);
    expect(samples1.length).toBeGreaterThan(0);
    for (const s of samples1) {
      // the white target's progress is HELD for the whole point — never
      // flickering to another step/corner mid-sample
      expect(s.calibration?.step).toBe(4);
      expect(s.calibration?.stage).toBe("collecting");
    }
    const x1 = samples1.at(-1)!.gazePoint!.x;
    // a different raw gaze sample → the black cursor MOVES (fed by real
    // output, never parked at a fixed position)
    h.advance(120);
    h.core.emitGaze(-0.25, -0.2);
    h.advance(120);
    h.core.emitGaze(-0.25, -0.2);
    const x2 = h.statuses.filter((s) => s.gazePoint != null).at(-1)!.gazePoint!.x;
    expect(x2).not.toBe(x1);
    h.controller.stop();
  });
});

describe("Phase 17.1 — slow calibration: session hygiene (T6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("pause mid-point preserves it; resume NEVER skips it (item 15)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    h.advance(60);
    for (let i = 0; i < 10; i++) h.core.emitGaze(0.25, -0.2); // 10/30 collected
    h.controller.pause();
    expect(h.lastStatus()?.state).toBe("paused");
    // paused pipeline collects nothing
    for (let i = 0; i < 10; i++) h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(10);
    h.controller.resume();
    expect(h.lastStatus()?.state).toBe("calibrating");
    expect(h.lastStatus()?.calibration?.step).toBe(0); // point 1 still active
    // the remaining 20 samples finish THE SAME point
    h.advance(60);
    for (let i = 0; i < 20; i++) h.core.emitGaze(0.25, -0.2);
    h.advance(300); // min-display + watchdog tick
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([
      { kind: "point-advance", completedIndex: 0, nextName: "top-center" },
    ]);
    h.controller.stop();
  });

  it("pause mid-announcement + resume re-announces the unfinished point (item 15)", async () => {
    const h = createSlowHarness({ autoSpeech: false });
    await h.controller.start();
    passFacePositioning(h);
    h.pendingOnSpoken.shift()?.(); // hold completes → point 1 announced (pending)
    h.controller.pause();
    h.controller.resume();
    const points = h.guidance.filter((e) => e.kind === "point");
    expect(points.length).toBe(2); // re-announced, never skipped
    h.controller.stop();
  });

  it("recalibrate behaves like a FRESH session — face stage again, no stale state (item 16)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    drivePoint(h, CALIBRATION_RAW_POINTS[0]);
    drivePoint(h, CALIBRATION_RAW_POINTS[1]);
    drivePoint(h, CALIBRATION_RAW_POINTS[2]);
    drivePoint(h, CALIBRATION_RAW_POINTS[3]); // provisional fit exists now
    h.controller.recalibrate();
    expect(h.guidance.at(-2)).toEqual({ kind: "calibration-restarted" });
    expect(h.guidance.at(-1)).toEqual({ kind: "face-instructions" });
    expect(h.lastStatus()?.calibration?.stage).toBe("positioning");
    expect(h.lastStatus()?.calibration?.step).toBe(0);
    // the old provisional mapping is gone: frames during positioning produce
    // nothing, and collection restarts from point 1
    h.core.emitGaze(0.25, -0.2);
    expect(h.statuses.at(-1)?.gazePoint ?? null).toBeNull();
    passFacePositioning(h);
    expect(h.kinds().filter((k) => k === "point").length).toBe(2); // fresh point 1
    h.controller.stop();
  });

  it("stop() discards pacing; late speech callbacks can never advance a dead session (item 17)", async () => {
    const h = createSlowHarness({ autoSpeech: false });
    await h.controller.start();
    passFacePositioning(h); // pending onSpoken captured
    const late = h.pendingOnSpoken[0];
    const atStop0 = h.guidance.length;
    h.controller.stop();
    expect(h.guidance.at(-1)).toEqual({ kind: "stopped" });
    const atStop = h.guidance.length;
    late?.(); // a late TTS onend from the dead session
    h.advance(1000); // watchdog pacing must not resurrect anything
    expect(h.guidance.length).toBe(atStop);
    expect(h.guidance.length).toBeGreaterThan(atStop0 - 1);
    h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(0);
    h.controller.stop();
  });
});

describe("Phase 17.1 — legacy flow is untouched when slowCalibration is absent (item 21)", () => {
  beforeEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("no stage field, no speech pacing, no validation — byte-identical legacy flow", async () => {
    const h = createSlowHarness({ slow: false });
    await h.controller.start();
    // point 1 immediately — no positioning stage, no stage field anywhere
    expect(h.kinds()).toContain("point");
    expect(h.kinds()).not.toContain("face-instructions");
    for (const raw of CALIBRATION_RAW_POINTS) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(raw[0], raw[1]);
    }
    expect(h.statuses.some((s) => s.calibration?.stage !== undefined)).toBe(false);
    expect(h.kinds()).not.toContain("validation-start");
    expect(h.kinds()).not.toContain("validation-success");
    // legacy success phrase (not the validation variant)
    expect(h.guidance.filter((e) => e.kind === "calibration-success")).toEqual([
      { kind: "calibration-success", imprecise: false },
    ]);
    expect(h.lastStatus()?.state).toBe("running");
    h.controller.stop();
  });
});

describe("Phase 17.1 honesty static scan (item 22)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("the slow flow never fabricates accuracy/confidence claims in status messages", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveFullValidation(h);
    for (const s of h.statuses) {
      expect(s.message ?? "").not.toMatch(/accurate|accuracy|confidence|guarantee/i);
    }
    // provisional vocabulary is structural (flag), never a prose claim
    const provisional = h.statuses.filter((s) => s.gazePoint?.provisional);
    for (const s of provisional) {
      expect(s.state).toBe("calibrating");
    }
    h.controller.stop();
  });
});

describe("Phase 17.3 — REAL hardware evidence drives honest rejection through production code (T6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("the user's failing hardware session is rejected with off-viewport evidence and a held-out summary", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    beginCollection(h);
    for (const row of HARDWARE_17_3_ROWS) drivePoint(h, row.meanRaw);

    const status = h.lastStatus()!;
    expect(status.state).toBe("invalid");
    expect(status.message).toMatch(/outside this window/);
    const diag = status.calibrationDiagnostics!;
    // all nine real targets were collected and recorded (30 samples each)
    expect(diag.points.length).toBe(9);
    for (const p of diag.points) expect(p.acceptedSamples).toBe(SAMPLES_PER_TARGET);
    expect(diag.rejected).toBe(true);
    expect(diag.fit).not.toBeNull();
    // TL's real raws map outside the live viewport — the 17.2 invariant fires
    const tl = diag.points[0];
    expect(tl.mappedViewportPx).not.toBeNull();
    expect(tl.mappedViewportPx!.x).toBeLessThan(0);
    // the held-out summary (in the jsdom viewport's px scale, ≈268 ×
    // 1024/1530 ≈ 180) is recorded as independent-validation evidence —
    // far past the warn band (64px): the data itself cannot support
    // reliable navigation, whatever the training residual says.
    expect(diag.fit!.heldOut).not.toBeNull();
    expect(diag.fit!.heldOut!.meanPx).toBeGreaterThan(120);
    expect(diag.fit!.heldOut!.meanPx).toBeLessThan(250);
    expect(diag.fit!.heldOut!.maxPx).toBeGreaterThan(diag.fit!.heldOut!.meanPx);
    // the mapping was never applied — the session is dead, not running
    expect(h.controller.isRunning()).toBe(false);
    h.controller.stop();
  });
});

describe("Phase 17.4 — validation design audit: verification re-checks the fit positions (T5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  it("the verification pass re-announces the SAME nine calibration positions (held-out points are separate — Phase 17.5)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveFullValidation(h);

    // collection walked the nine canonical targets (point 1 announced as
    // "point"; the remaining eight as "point-advance" with nextName; the
    // 9th advance carries nextName: null — no next collection point)
    const pointNames = h.guidance
      .filter((e): e is Extract<GuidanceEvent, { kind: "point" }> => e.kind === "point")
      .map((e) => e.name)
      .concat(
        h.guidance
          .filter(
            (e): e is Extract<GuidanceEvent, { kind: "point-advance" }> =>
              e.kind === "point-advance" && e.nextName !== null
          )
          .map((e) => e.nextName!)
      );
    expect(pointNames).toEqual(PEEKR_CALIBRATION_TARGETS.map((t) => t.name));

    // …and the verification pass re-checks exactly those same nine names in
    // the same order. The verification pass itself still walks the fit
    // positions; the Phase 17.5 independent held-out pass runs AFTER it as
    // a SEPARATE event kind (independent-validation-point) with the four
    // upstream Peekr validationPoints — (0.3,0.3) (0.7,0.3) (0.3,0.7)
    // (0.7,0.7) — so validation-point names remain ≡ calibration names.
    const validationNames = h.guidance
      .filter(
        (e): e is Extract<GuidanceEvent, { kind: "validation-point" }> =>
          e.kind === "validation-point"
      )
      .map((e) => e.name);
    expect(validationNames.length).toBe(9);
    expect(validationNames).toEqual(pointNames);

    // the session still records the honest outcome: verified at those
    // positions (validated: true) — the scope limitation is structural,
    // not a correctness bug in the verification itself.
    expect(h.lastStatus()?.state).toBe("running");
    expect(h.lastStatus()?.message).toBe("Gaze Control is on. Calibration verified.");
    expect(h.lastStatus()?.calibrationDiagnostics?.validated).toBe(true);
    h.controller.stop();
  });

  it("the canonical target grid is the only nine-position set the flow knows (the held-out set is separate, exported, and never fitted)", () => {
    // a structural guard: the FIT positions come from the single exported
    // PEEKR_CALIBRATION_TARGETS constant (0.1/0.5/0.9 × 0.1/0.5/0.9); the
    // Phase 17.5 held-out positions are a separate exported constant
    // (PEEKR_INDEPENDENT_VALIDATION_TARGETS) used only for measurement —
    // if a future change merges the two grids, this test forces the T7
    // wording to be revisited deliberately.
    expect(PEEKR_CALIBRATION_TARGETS).toEqual([
      { name: "top-left", x: 0.1, y: 0.1 },
      { name: "top-center", x: 0.5, y: 0.1 },
      { name: "top-right", x: 0.9, y: 0.1 },
      { name: "center-left", x: 0.1, y: 0.5 },
      { name: "center", x: 0.5, y: 0.5 },
      { name: "center-right", x: 0.9, y: 0.5 },
      { name: "bottom-left", x: 0.1, y: 0.9 },
      { name: "bottom-center", x: 0.5, y: 0.9 },
      { name: "bottom-right", x: 0.9, y: 0.9 },
    ]);
  });
});

describe("Phase 17.5 — independent four-point held-out validation (T5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
  });
  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
    clearActiveTask();
    vi.useRealTimers();
  });

  /** jsdom viewport used throughout these tests. */
  const W = 1024;
  const H = 768;
  const RADIUS_PX = 0.02 * Math.hypot(W, H);

  /** Phase 17.2 fixture shape (local copy): residual-admitted fit whose
   *  predictions land outside the window — rejected before validation. */
  const crossTermMath = {
    calculateCoefficients: calibrationMath.calculateCoefficients,
    moveCalibratedDot: (
      rawX: number,
      rawY: number,
      distToScreen: number,
      xIntercept: number,
      yIntercept: number
    ) => {
      const px = calibrationMath.moveCalibratedDot(rawX, rawY, distToScreen, xIntercept, yIntercept);
      return [px[0] + rawY * 800, px[1]];
    },
  };

  /** Verification pass only (9 points) — stops when the independent
   *  held-out pass begins (the chain starts automatically). */
  function driveVerificationOnly(h: ReturnType<typeof createSlowHarness>) {
    for (let step = 0; step < PEEKR_CALIBRATION_TARGETS.length; step++) {
      validationHitFrame(h, step);
      h.advance(60);
      h.core.emitGaze(
        CALIBRATION_RAW_POINTS[step][0],
        CALIBRATION_RAW_POINTS[step][1]
      );
    }
  }

  it("the held-out set is exactly the four upstream validationPoints, disjoint from the fitting grid", () => {
    expect(PEEKR_INDEPENDENT_VALIDATION_TARGETS).toEqual([
      { name: "independent-top-left", x: 0.3, y: 0.3 },
      { name: "independent-top-right", x: 0.7, y: 0.3 },
      { name: "independent-bottom-left", x: 0.3, y: 0.7 },
      { name: "independent-bottom-right", x: 0.7, y: 0.7 },
    ]);
    const fitSet = new Set(
      PEEKR_CALIBRATION_TARGETS.map((t) => `${t.x},${t.y}`)
    );
    for (const t of PEEKR_INDEPENDENT_VALIDATION_TARGETS) {
      expect(fitSet.has(`${t.x},${t.y}`)).toBe(false);
    }
  });

  it("the independent pass begins only after the 9-position verification completes", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    expect(h.kinds()).not.toContain("independent-validation-start");
    // drive the first 8 of 9 verification points — still nothing held-out
    for (let step = 0; step < 8; step++) {
      validationHitFrame(h, step);
      h.advance(60);
      h.core.emitGaze(
        CALIBRATION_RAW_POINTS[step][0],
        CALIBRATION_RAW_POINTS[step][1]
      );
    }
    expect(h.kinds()).not.toContain("independent-validation-start");
    // the 9th verification point finishes the pass → held-out starts
    validationHitFrame(h, 8);
    h.advance(60);
    h.core.emitGaze(CALIBRATION_RAW_POINTS[8][0], CALIBRATION_RAW_POINTS[8][1]);
    expect(h.kinds()).toContain("independent-validation-start");
    // the held-out event stream sits strictly AFTER the verification stream
    const startAt = h.kinds().indexOf("independent-validation-start");
    const lastValidationOk = h.kinds().lastIndexOf("validation-point-ok");
    expect(startAt).toBeGreaterThan(lastValidationOk);
    h.controller.stop();
  });

  it("a rejected fit never starts the independent pass — no held-out events at all", async () => {
    const h = createSlowHarness({ peekrCalibration: crossTermMath });
    await h.controller.start();
    driveFullCollection(h);
    expect(h.lastStatus()?.calibrationDiagnostics?.rejected).toBe(true);
    // drive validation-style hits: they land nowhere (no calStage armed)
    driveVerificationOnly(h);
    driveIndependentValidation(h);
    expect(
      h.kinds().filter((k) => k.startsWith("independent-validation"))
    ).toEqual([]);
    expect(h.lastStatus()?.state).not.toBe("running");
    h.controller.stop();
  });

  it("SYNTHETIC mapping: four held-out passes reach running with independentValidated true (not webcam evidence)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveFullValidation(h);
    const s = h.lastStatus();
    expect(s?.state).toBe("running");
    // pinned success message unchanged by the new protocol
    expect(s?.message).toBe("Gaze Control is on. Calibration verified.");
    expect(s?.calibrationDiagnostics?.validated).toBe(true);
    expect(s?.calibrationDiagnostics?.independentValidated).toBe(true);

    const pts = s?.calibrationDiagnostics?.independentValidation?.points;
    expect(pts?.length).toBe(4);
    // exact held-out viewport coordinates in order (jsdom 1024×768)
    expect(
      pts?.map((p) => [p.targetViewportPx.x, p.targetViewportPx.y])
    ).toEqual([
      [0.3 * W, 0.3 * H],
      [0.7 * W, 0.3 * H],
      [0.3 * W, 0.7 * H],
      [0.7 * W, 0.7 * H],
    ]);
    // every held-out point: fresh measurement, in-radius residual, passed
    for (const p of pts ?? []) {
      expect(p.measuredViewportPx).not.toBeNull();
      expect(p.residualPx).not.toBeNull();
      expect(p.residualPx!).toBeLessThanOrEqual(RADIUS_PX);
      expect(p.passed).toBe(true);
    }
    // the FITTING diagnostic still holds exactly the nine collection points
    // and none of the held-out names
    expect(s?.calibrationDiagnostics?.points.length).toBe(9);
    const fitNames = new Set(
      s?.calibrationDiagnostics?.points.map((p) => p.name)
    );
    for (const t of PEEKR_INDEPENDENT_VALIDATION_TARGETS) {
      expect(fitNames.has(t.name)).toBe(false);
    }
    // held-out speech stream: 4 points, ok each, success before validation-success
    const kinds = h.kinds();
    expect(
      kinds.filter((k) => k === "independent-validation-point")
    ).toHaveLength(4);
    expect(kinds).toContain("independent-validation-success");
    expect(kinds.indexOf("independent-validation-success")).toBeLessThan(
      kinds.indexOf("validation-success")
    );
    h.controller.stop();
  });

  it("misaligned held-out observations fail the pass: invalid, never running, honest failure", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveVerificationOnly(h);
    // raws that map in-viewport but FAR from the held-out target
    // (x≈0.9, y≈0.9 vs target 0.3,0.3 → residual ≫ radius)
    h.advance(60);
    h.core.emitGaze(-0.25, 0.2);
    h.advance(60);
    h.core.emitGaze(-0.25, 0.2);
    // attempt clock expires (pointTimeoutMs 400) → ONE honest retry on the
    // same target (maxRetriesPerPoint 1)…
    h.advance(500);
    h.advance(60); // past the retry's reaction gate
    h.core.emitGaze(-0.25, 0.2); // still misaligned — measured, far off
    // …then the second expiry → terminal failure
    h.advance(800);
    const s = h.lastStatus();
    expect(s?.state).toBe("invalid");
    // the live mapping is discarded (state invalid = gaze can never run)
    // while the fit EVIDENCE is retained honestly for the diagnostic
    expect(s?.calibrationDiagnostics?.independentValidated).toBe(false);
    expect(h.kinds()).toContain("independent-validation-failed");
    expect(h.kinds()).not.toContain("validation-success");
    // the session never reached the running state at any point
    expect(h.statuses.some((st) => st.state === "running")).toBe(false);
    // honest message — no accuracy/confidence/guarantee claims
    expect(s?.message ?? "").not.toMatch(
      /accurate|accuracy|confidence|guarantee/i
    );
    // the failed held-out point keeps its honest measured summary
    const p0 = s?.calibrationDiagnostics?.independentValidation?.points?.[0];
    expect(p0?.passed).toBe(false);
    expect(p0?.measuredViewportPx).not.toBeNull();
    expect(p0?.residualPx ?? 0).toBeGreaterThan(RADIUS_PX);
    h.controller.stop();
  });

  it("off-viewport held-out mappings are dropped, reset the streak, and cannot pass a point", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveVerificationOnly(h);
    // one legitimate on-target hit (streak 1, hits 1)
    independentHitFrame(h, 0);
    expect(h.lastStatus()?.calibration?.validationHits).toBe(1);
    const droppedBefore =
      h.lastStatus()?.calibrationDiagnostics?.rejectedDuringCalibration
        ?.invalidCoord ?? 0;
    // mapped x = 0.5 − 1.6·0.6 = −0.46 → off-viewport → dropped + streak reset
    h.advance(60);
    h.core.emitGaze(0.6, INDEPENDENT_RAW_POINTS[0][1]);
    // streak was reset: a single fresh hit must NOT verify the point
    h.advance(60);
    h.core.emitGaze(INDEPENDENT_RAW_POINTS[0][0], INDEPENDENT_RAW_POINTS[0][1]);
    expect(h.lastStatus()?.calibration?.validationHits).toBe(1);
    expect(
      h.kinds().filter((k) => k === "independent-validation-point-ok")
    ).toHaveLength(0);
    // the full hold is required again from a clean streak
    h.advance(60);
    h.core.emitGaze(INDEPENDENT_RAW_POINTS[0][0], INDEPENDENT_RAW_POINTS[0][1]);
    expect(
      h.kinds().filter((k) => k === "independent-validation-point-ok")
    ).toHaveLength(1);
    // the drop is visible in the next diagnostic-bearing status (point 1's
    // start re-emits the bundle): off-viewport frames never counted as hits
    expect(
      h.lastStatus()?.calibrationDiagnostics?.rejectedDuringCalibration
        ?.invalidCoord
    ).toBeGreaterThan(droppedBefore);
    h.controller.stop();
  });

  it("no-movement held-out attempts time out and fail — stale data alone never passes", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveVerificationOnly(h);
    // in the independent stage: advance past pointTimeoutMs with no fresh
    // gaze → the attempt clock fires → retries exhausted → invalid
    h.advance(1000);
    const s = h.lastStatus();
    expect(s?.state).toBe("invalid");
    expect(h.kinds()).toContain("independent-validation-failed");
    expect(h.statuses.some((st) => st.state === "running")).toBe(false);
    h.controller.stop();
  });

  it("stop during the held-out stage invalidates stale paced callbacks (generation fence)", async () => {
    const h = createSlowHarness();
    await h.controller.start();
    driveFullCollection(h);
    driveVerificationOnly(h);
    // the held-out pass is now pending/active — stop tears the session down
    h.controller.stop();
    const kindsAfterStop = h.kinds().length;
    // advance past every speech/reaction/point deadline: stale callbacks
    // (generation-fenced) must not resurrect the flow or reach running
    h.advance(5000);
    expect(h.kinds().length).toBe(kindsAfterStop);
    expect(h.lastStatus()?.state).not.toBe("running");
    expect(h.statuses.some((st) => st.state === "running")).toBe(false);
    expect(h.controller.isRunning()).toBe(false);
  });

  it("independentValidation.enabled:false restores the 17.4 verification-only behavior", async () => {
    const h = createSlowHarness({
      slow: fastSlow({ independentValidation: { enabled: false } }),
    });
    await h.controller.start();
    driveFullCollection(h);
    // verification pass only — NO independent drive
    for (let step = 0; step < PEEKR_CALIBRATION_TARGETS.length; step++) {
      validationHitFrame(h, step);
      h.advance(60);
      h.core.emitGaze(
        CALIBRATION_RAW_POINTS[step][0],
        CALIBRATION_RAW_POINTS[step][1]
      );
    }
    const s = h.lastStatus();
    expect(s?.state).toBe("running");
    expect(s?.message).toBe("Gaze Control is on. Calibration verified.");
    expect(s?.calibrationDiagnostics?.independentValidated).toBeFalsy();
    expect(s?.calibrationDiagnostics?.independentValidation).toBeFalsy();
    expect(
      h.kinds().filter((k) => k.startsWith("independent-validation"))
    ).toEqual([]);
    h.controller.stop();
  });
});
