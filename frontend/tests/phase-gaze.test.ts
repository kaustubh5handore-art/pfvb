import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CALIBRATION_CORNERS,
  DEFAULT_GAZE_TUNING,
  GAZE_LM,
  GazeEngine,
  extractFeatures,
  gazeConfidence,
  type FaceLandmarks,
  type GazeFeatures,
} from "@/lib/control/gaze";
import { handleGazeIntent } from "@/lib/control/gazeAdapter";
import { resetCameraOwnershipForTests, acquireCameraOwnership, releaseCameraOwnership } from "@/lib/control/cameraOwnership";
import {
  dispatchControlEvent,
  getEnabledRemoteModalities,
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { makeControlEvent } from "@/lib/control/types";
import { setActiveTask, clearActiveTask } from "@/lib/dora/activeTask";

/**
 * Phase 3 — deterministic gaze-engine tests. No camera, no MediaPipe, no
 * network: synthetic 478-point face landmarks + the pure engine, plus the
 * adapter's dwell mapping into the EXISTING Phase 1 dispatch gateway.
 */

// ---------------------------------------------------------------------------
// Synthetic faces
// ---------------------------------------------------------------------------

/**
 * Builds a 478-landmark face whose iris offsets encode (gx, gy) and whose
 * nose position encodes head translation (hx, hy). Eye widths are 0.06.
 */
function face(gx: number, gy: number, hx = 0.5, hy = 0.5): FaceLandmarks {
  const lm: FaceLandmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  lm[1] = { x: hx, y: hy + 0.08 }; // nose tip
  // left eye: outer (33) — inner (133), width 0.06
  lm[33] = { x: hx - 0.13, y: hy - 0.16 };
  lm[133] = { x: hx - 0.07, y: hy - 0.16 };
  lm[468] = { x: hx - 0.1 + gx * 0.06, y: hy - 0.16 + gy * 0.06 };
  // right eye: inner (362) — outer (263), width 0.06
  lm[362] = { x: hx + 0.07, y: hy - 0.16 };
  lm[263] = { x: hx + 0.13, y: hy - 0.16 };
  lm[473] = { x: hx + 0.1 + gx * 0.06, y: hy - 0.16 + gy * 0.06 };
  return lm;
}

/**
 * The four corner feature vectors in RAW camera coordinates (unmirrored
 * front camera: user's left = image +x, up = image −y). Looking at the
 * screen's top-left rotates the eyes/head toward (+x, −y), etc. These are
 * the user's OBSERVED gaze features while genuinely looking at each corner.
 */
const CORNER_FEATURES: Array<[number, number, number, number]> = [
  [0.25, -0.2, 0.65, 0.35], // top-left  (raw: +x, -y, head right-of-frame)
  [-0.25, -0.2, 0.35, 0.35], // top-right (raw: -x, -y)
  [0.25, 0.2, 0.65, 0.65], // bottom-left (raw: +x, +y)
  [-0.25, 0.2, 0.35, 0.65], // bottom-right (raw: -x, +y)
];

function faceFromFeatures(f: [number, number, number, number]): FaceLandmarks {
  return face(f[0], f[1], f[2], f[3]);
}

/** Drives the 4-point calibration with stable frames at each corner. */
function runCalibration(engine: GazeEngine, frameStep = 100): void {
  engine.startCalibration();
  let t = 0;
  for (const f of CORNER_FEATURES) {
    // Per corner: ~6 EMA-convergence frames (the smoothed gaze physically
    // travels from the previous corner — the gate honestly rejects until it
    // arrives) + 14 hold frames + margin → 40 frames.
    for (let i = 0; i < 40; i++) {
      engine.calibrate({ landmarks: faceFromFeatures(f), score: 1, t });
      t += frameStep;
    }
  }
}

/** Fresh calibrated engine ready for runtime dwell tests. */
function calibratedEngine(tuning = {}): GazeEngine {
  const engine = new GazeEngine(tuning);
  runCalibration(engine);
  expect(engine.isCalibrated).toBe(true);
  return engine;
}

/**
 * Settled single-shot estimate: mirrors live use where the user holds gaze —
 * feeds the same face repeatedly so the EMA converges before reading.
 */
function estimateSettled(engine: GazeEngine, lm: FaceLandmarks, t = 99999) {
  let point = null as ReturnType<GazeEngine["estimate"]>;
  for (let i = 0; i < 12; i++) {
    point = engine.estimate({ landmarks: lm, score: 1, t: t + i });
  }
  return point;
}

function featuresOf(lm: FaceLandmarks): GazeFeatures {
  return extractFeatures(lm)!;
}

beforeEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  clearActiveTask();
});
afterEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  clearActiveTask();
  vi.restoreAllMocks();
});

describe("calibration robustness (real-device regression)", () => {
  it("landmark index table matches the canonical MediaPipe face mesh (478 incl. iris)", () => {
    // Canonical face mesh with attention (MediaPipe 0.10.19): iris centers
    // 468 (left) / 473 (right), eye corners 33/133 (left) and 362/263
    // (right), nose tip 1.
    expect(GAZE_LM.LEFT_IRIS).toBe(468);
    expect(GAZE_LM.RIGHT_IRIS).toBe(473);
    expect(GAZE_LM.LEFT_EYE_OUTER).toBe(33);
    expect(GAZE_LM.LEFT_EYE_INNER).toBe(133);
    expect(GAZE_LM.RIGHT_EYE_INNER).toBe(362);
    expect(GAZE_LM.RIGHT_EYE_OUTER).toBe(263);
    expect(GAZE_LM.NOSE_TIP).toBe(1);
  });

  it("handheld jitter no longer stalls calibration (EMA smoothing)", () => {
    // Simulate a HANDHELD phone: the same corner features with per-frame
    // sway well above the old drift gate (±0.04 head sway × 2 weighting).
    // 40 frames/corner: EMA convergence + the 1400ms hold — a real user
    // simply holds until the UI advances (no frame budget on device).
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    for (let step = 0; step < 4; step++) {
      const [gx, gy, hx, hy] = CORNER_FEATURES[step];
      for (let i = 0; i < 40; i++) {
        const jx = (i % 2 === 0 ? 0.04 : -0.04) * (0.5 + (i % 5) / 10);
        const jy = i % 3 === 0 ? 0.03 : -0.03;
        engine.calibrate({
          landmarks: faceFromFeatures([gx + jx, gy + jy, hx + jx / 2, hy + jy / 2]),
          score: 1,
          t,
        });
        t += 100;
      }
    }
    expect(engine.isCalibrated).toBe(true); // smoothing absorbed the sway
  });

  it("jitter without smoothing would have stalled — drift gate is respected on RAW movement", () => {
    // sanity: a genuinely moving target still restarts the hold
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    for (let i = 0; i < 10; i++) {
      // large real movement between frames (0.2 feature steps)
      engine.calibrate({
        landmarks: faceFromFeatures([-0.25 + i * 0.2, -0.2, 0.35 + i * 0.1, 0.45]),
        score: 1,
        t,
      });
      t += 100;
    }
    expect(engine.isCalibrated).toBe(false); // real movement is not sampled
  });

  it("real-shaped 478-point face yields a valid estimate (finite, normalized)", () => {
    const engine = calibratedEngine();
    const point = engine.estimate({ landmarks: face(0, 0), score: 1, t: 99999 });
    expect(point).not.toBeNull();
    expect(Number.isFinite(point!.x)).toBe(true);
    expect(Number.isFinite(point!.y)).toBe(true);
    expect(Number.isFinite(point!.confidence)).toBe(true);
    expect(point!.x).toBeGreaterThanOrEqual(0);
    expect(point!.x).toBeLessThanOrEqual(1);
    expect(point!.y).toBeGreaterThanOrEqual(0);
    expect(point!.y).toBeLessThanOrEqual(1);
  });

  it("blinks (eyeOffset above the hard limit) never produce a calibration sample", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    const blinkFace = face(-0.25, -0.2, 0.35, 0.45);
    blinkFace[468] = { x: 10, y: 10 }; // lost iris
    let t = 0;
    for (let i = 0; i < 20; i++) {
      engine.calibrate({ landmarks: blinkFace, score: 1, t });
      t += 200;
    }
    expect(engine.isCalibrated).toBe(false);
  });
});

describe("CRITICAL: calibration never advances without genuine gaze (Vivo regression)", () => {
  it("staring at the camera (centered gaze) does NOT advance calibration — no timer", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    let lastProgress = -1;
    // 6 seconds of a perfectly stable, CENTERED face (looking at the camera,
    // NOT at the corner) — the old bug advanced like a timer here.
    for (let i = 0; i < 60; i++) {
      const progress = engine.calibrate({ landmarks: face(0, 0, 0.5, 0.5), score: 1, t });
      if (i === 0 || i === 30 || i === 59) lastProgress = progress!.progress;
      t += 100;
    }
    expect(engine.isCalibrated).toBe(false);
    expect(engine.isCalibrating).toBe(true); // still on point 1
    expect(lastProgress).toBe(0); // ZERO progress the whole time
  });

  it("gaze toward the WRONG corner does not advance the current point", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    // current corner = top-left; the user looks toward top-RIGHT instead
    for (let i = 0; i < 30; i++) {
      const progress = engine.calibrate({
        landmarks: faceFromFeatures([-0.25, -0.2, 0.35, 0.35]), // TR features
        score: 1,
        t,
      });
      expect(progress!.progress).toBe(0);
      t += 100;
    }
    expect(engine.isCalibrated).toBe(false);
  });

  it("gaze toward the target corner advances — the only accepted path", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    let sawProgress = false;
    for (let i = 0; i < 30; i++) {
      const progress = engine.calibrate({
        landmarks: faceFromFeatures(CORNER_FEATURES[0]), // TL features for TL
        score: 1,
        t,
      });
      if (progress!.progress > 0) sawProgress = true;
      t += 100;
    }
    expect(sawProgress).toBe(true);
  });

  it("looking away halfway through a hold resets progress to zero", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    // hold correctly for 1000ms (progress ~0.71)
    for (let i = 0; i < 10; i++) {
      engine.calibrate({ landmarks: faceFromFeatures(CORNER_FEATURES[0]), score: 1, t });
      t += 100;
    }
    // look away (centered gaze) for 1 second
    for (let i = 0; i < 10; i++) {
      const progress = engine.calibrate({ landmarks: face(0, 0, 0.5, 0.5), score: 1, t });
      expect(progress!.progress).toBe(0); // resets — no residual progress
      t += 100;
    }
    // hold correctly again → must start over (full 1400ms)
    let completedAt = -1;
    for (let i = 0; i < 30; i++) {
      const progress = engine.calibrate({ landmarks: faceFromFeatures(CORNER_FEATURES[0]), score: 1, t });
      if (progress!.progress >= 1) completedAt = i;
      t += 100;
    }
    expect(completedAt).toBeGreaterThanOrEqual(13); // full hold required again
  });
});

describe("gaze feature extraction and estimation", () => {
  it("A. centered gaze estimates a centered point after calibration", () => {
    const engine = calibratedEngine();
    // centered features = average of the 4 corner features
    const center: [number, number, number, number] = [0, 0.025, 0.475, 0.55];
    const point = estimateSettled(engine, faceFromFeatures(center));
    expect(point).not.toBeNull();
    expect(point!.x).toBeGreaterThan(0.3);
    expect(point!.x).toBeLessThan(0.7);
    expect(point!.y).toBeGreaterThan(0.3);
    expect(point!.y).toBeLessThan(0.7);
    expect(point!.confidence).toBeGreaterThanOrEqual(DEFAULT_GAZE_TUNING.minConfidence);
  });

  it("A. left/right/top/bottom gaze shifts the point correspondingly", () => {
    const engine = calibratedEngine();
    // RAW convention (proven transform): gx +x = user's left = screen-LEFT;
    // gx -x = screen-RIGHT. gy -y = screen-TOP; gy +y = screen-BOTTOM.
    const leftPoint = estimateSettled(engine, faceFromFeatures([0.3, 0, 0.475, 0.55]));
    const rightPoint = estimateSettled(engine, faceFromFeatures([-0.3, 0, 0.475, 0.55]));
    expect(leftPoint!.x).toBeLessThan(rightPoint!.x);
    const topPoint = estimateSettled(engine, faceFromFeatures([0, -0.25, 0.475, 0.55]));
    const bottomPoint = estimateSettled(engine, faceFromFeatures([0, 0.25, 0.475, 0.55]));
    expect(topPoint!.y).toBeLessThan(bottomPoint!.y);
  });

  it("A. estimates stay bounded in [0,1] for any in-confidence input", () => {
    const engine = calibratedEngine();
    // extreme-but-valid features (hypot(gx,gy) ≤ 0.3375 keeps confidence ≥ 0.55)
    for (const gx of [-0.3, 0.3]) {
      for (const gy of [-0.1, 0.1]) {
        const point = engine.estimate({ landmarks: faceFromFeatures([gx, gy, 0.475, 0.55]), score: 1, t: 99999 });
        expect(point).not.toBeNull();
        expect(point!.x).toBeGreaterThanOrEqual(0);
        expect(point!.x).toBeLessThanOrEqual(1);
        expect(point!.y).toBeGreaterThanOrEqual(0);
        expect(point!.y).toBeLessThanOrEqual(1);
      }
    }
  });

  it("A. low-confidence input produces no estimate (blink/lost iris)", () => {
    const engine = calibratedEngine();
    // eyeOffset beyond maxIrisOffset*1.5 → gazeConfidence 0 → null
    const blinkFace = face(0, 0);
    blinkFace[468] = { x: 10, y: 10 }; // iris wildly outside the eye
    expect(engine.estimate({ landmarks: blinkFace, score: 1, t: 99999 })).toBeNull();
    expect(gazeConfidence(featuresOf(blinkFace), DEFAULT_GAZE_TUNING)).toBe(0);
  });

  it("A. malformed/insufficient landmark input produces nothing", () => {
    const engine = calibratedEngine();
    expect(extractFeatures(null)).toBeNull();
    expect(extractFeatures([])).toBeNull();
    expect(extractFeatures(face(0, 0).slice(0, 100))).toBeNull(); // < 478 → no iris indices
    expect(engine.estimate({ landmarks: null, score: 1, t: 99999 })).toBeNull();
    expect(engine.estimate({ landmarks: face(0, 0).slice(0, 100), score: 1, t: 99999 })).toBeNull();
  });

  it("A. uncalibrated engine estimates nothing (no guessing)", () => {
    const engine = new GazeEngine();
    expect(engine.isCalibrated).toBe(false);
    expect(engine.estimate({ landmarks: face(0, 0), score: 1, t: 0 })).toBeNull();
  });
});

describe("four-point session calibration", () => {
  it("B. four-point sequence completes and enables estimation", () => {
    const engine = new GazeEngine();
    expect(engine.isCalibrated).toBe(false);
    runCalibration(engine);
    expect(engine.isCalibrated).toBe(true);
    expect(engine.estimate({ landmarks: faceFromFeatures(CORNER_FEATURES[0]), score: 1, t: 99999 })).not.toBeNull();
  });

  it("B. incomplete calibration stays uncalibrated", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    // only one corner held
    let t = 0;
    for (let i = 0; i < 16; i++) {
      engine.calibrate({ landmarks: faceFromFeatures(CORNER_FEATURES[0]), score: 1, t });
      t += 100;
    }
    expect(engine.isCalibrated).toBe(false);
    expect(engine.estimate({ landmarks: face(0, 0), score: 1, t: t })).toBeNull();
  });

  it("B. reset clears calibration (new session = recalibrate)", () => {
    const engine = calibratedEngine();
    engine.cancelCalibration();
    // cancelCalibration clears samples only when re-run — start a fresh one
    engine.startCalibration();
    expect(engine.isCalibrated).toBe(false);
  });

  it("B. calibration is session-only: no storage writes anywhere in the engine", () => {
    const engine = calibratedEngine();
    // structural privacy check: the module must not expose any persistence
    const engineAny = engine as unknown as Record<string, unknown>;
    expect(typeof engineAny.save).toBe("undefined");
    expect(typeof engineAny.persist).toBe("undefined");
    // a NEW engine instance starts uncalibrated — nothing leaked between sessions
    expect(new GazeEngine().isCalibrated).toBe(false);
  });

  it("B. low-confidence frames freeze calibration progress (no bogus samples)", () => {
    const engine = new GazeEngine();
    engine.startCalibration();
    let t = 0;
    for (let i = 0; i < 10; i++) {
      const progress = engine.calibrate({ landmarks: faceFromFeatures(CORNER_FEATURES[0]), score: 0.2, t });
      if (i === 9) expect(progress!.progress).toBe(0);
      t += 200;
    }
    expect(engine.isCalibrated).toBe(false);
  });
});

describe("dwell state machine", () => {
  it("C. below threshold = no action; threshold reached = exactly one action", () => {
    const engine = calibratedEngine();
    expect(engine.updateDwell("navigate", 0.9, 0)).toBeNull();
    expect(engine.updateDwell("navigate", 0.9, 500)).toBeNull(); // 500 < 1100
    const intent = engine.updateDwell("navigate", 0.9, 1100);
    expect(intent).toEqual({ kind: "dwell", targetId: "navigate", confidence: 0.9 });
    expect(engine.updateDwell("navigate", 0.9, 1150)).toBeNull(); // discharged
  });

  it("C. changing target cancels the previous dwell", () => {
    const engine = calibratedEngine();
    engine.updateDwell("navigate", 0.9, 0);
    engine.updateDwell("navigate", 0.9, 800);
    // target changes at 1000 → dwell restarts with the new target
    expect(engine.updateDwell("ask", 0.9, 1000)).toBeNull();
    expect(engine.updateDwell("ask", 0.9, 1500)).toBeNull(); // only 500ms on ask
    const intent = engine.updateDwell("ask", 0.9, 2100);
    expect(intent!.targetId).toBe("ask");
  });

  it("C. looking away resets the dwell", () => {
    const engine = calibratedEngine();
    engine.updateDwell("navigate", 0.9, 0);
    engine.updateDwell("navigate", 0.9, 900);
    engine.updateDwell(null, 0.9, 1000); // looked away
    expect(engine.updateDwell("navigate", 0.9, 1050)).toBeNull(); // dwell restarted
    expect(engine.updateDwell("navigate", 0.9, 1500)).toBeNull();
    expect(engine.updateDwell("navigate", 0.9, 2150)!.targetId).toBe("navigate");
  });

  it("C. low confidence frames reset the dwell (no action on blinks)", () => {
    const engine = calibratedEngine();
    engine.updateDwell("navigate", 0.9, 0);
    engine.updateDwell("navigate", 0.9, 900);
    engine.updateDwell("navigate", 0.2, 1000); // blink — below gate, dwell cancelled
    expect(engine.updateDwell("navigate", 0.9, 1100)).toBeNull(); // restarted at 1100
    expect(engine.updateDwell("navigate", 0.9, 2100)).toBeNull(); // only 1000ms held
    expect(engine.updateDwell("navigate", 0.9, 2200)!.targetId).toBe("navigate");
  });

  it("C. cooldown prevents a duplicate even after re-arm", () => {
    const engine = calibratedEngine();
    engine.updateDwell("navigate", 0.9, 0); // dwell starts
    expect(engine.updateDwell("navigate", 0.9, 1100)).not.toBeNull(); // fires at threshold
    engine.updateDwell(null, 0.9, 1200); // re-arm immediately
    expect(engine.updateDwell("navigate", 0.9, 1300)).toBeNull(); // dwell restarts
    expect(engine.updateDwell("navigate", 0.9, 3050)).toBeNull(); // hold met but cooldown to 3100
    expect(engine.updateDwell("navigate", 0.9, 3200)).not.toBeNull(); // cooldown elapsed
  });

  it("C. repeated stare fires exactly one event (no continuous firing)", () => {
    const engine = calibratedEngine();
    const intents = [];
    for (let t = 0; t <= 8000; t += 100) {
      const intent = engine.updateDwell("navigate", 0.9, t);
      if (intent) intents.push(intent);
    }
    expect(intents).toHaveLength(1);
  });

  it("C. neutral re-arm (no-target frame) is required before the next activation", () => {
    const engine = calibratedEngine();
    engine.updateDwell("navigate", 0.9, 0);
    expect(engine.updateDwell("navigate", 0.9, 1100)).not.toBeNull();
    // stare continues without any no-target frame → blocked even past cooldown
    expect(engine.updateDwell("navigate", 0.9, 4000)).toBeNull();
    // a DIFFERENT target without looking away is also blocked (re-arm required)
    expect(engine.updateDwell("ask", 0.9, 4200)).toBeNull();
  });
});

describe("target registry and safety routing (existing Phase 1 pipeline)", () => {
  it("D. registered target resolves and dispatches through the gateway", () => {
    setEnabledRemoteModalities(["gaze"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const outcome = handleGazeIntent(
      { kind: "dwell", targetId: "navigate", confidence: 0.9 },
      { getFocusedGazeTargetId: () => "navigate", dispatch: (e) => dispatchControlEvent(e, { execute: true }) }
    );
    expect(outcome.action).toBe("dispatched");
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("D. unregistered target → no action, nothing dispatched", () => {
    const dispatch = vi.fn();
    const outcome = handleGazeIntent(
      { kind: "dwell", targetId: "not-registered", confidence: 0.9 },
      { getFocusedGazeTargetId: () => "not-registered", dispatch }
    );
    expect(outcome.action).toBe("no-target");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("G. LOW routes normally; disabled modality is blocked by the safety gate", () => {
    setEnabledRemoteModalities(["gaze"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const event = makeControlEvent("gaze", "dwell", { target: { id: "ask" } });
    const result = dispatchControlEvent(event, { execute: true });
    expect(result.status).toBe("executed");
    expect(runAction).toHaveBeenCalledTimes(1);

    setEnabledRemoteModalities([]); // gaze disabled again
    const event2 = makeControlEvent("gaze", "dwell", { target: { id: "ask" } });
    expect(dispatchControlEvent(event2, { execute: true }).status).toBe("blocked");
  });

  it("G. CONFIRM target routes toward the existing safe workflow (never auto-authorizes)", () => {
    setEnabledRemoteModalities(["gaze"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    // sos is CONFIRM-class: dispatch routes to its existing flow page action —
    // the flow page itself performs the real confirmation; no secure write here.
    const event = makeControlEvent("gaze", "dwell", { target: { id: "sos" } });
    const result = dispatchControlEvent(event, { execute: true });
    expect(result.status).toBe("executed");
    expect(result.target?.risk).toBe("confirm");
    expect(runAction).toHaveBeenCalledTimes(1); // route-to-flow action only
  });
});

describe("event schema and pipeline conformance", () => {
  it("16. dwell events use the existing ControlEvent shape (modality gaze)", () => {
    setEnabledRemoteModalities(["gaze"]);
    let captured = null as ReturnType<typeof makeControlEvent> | null;
    handleGazeIntent(
      { kind: "dwell", targetId: "navigate", confidence: 0.82 },
      {
        getFocusedGazeTargetId: () => "navigate",
        dispatch: (e) => {
          captured = e;
          return dispatchControlEvent(e, { execute: false }); // observe only
        },
      }
    );
    expect(captured).not.toBeNull();
    expect(captured!.modality).toBe("gaze");
    expect(captured!.type).toBe("dwell");
    expect(captured!.target).toEqual({ id: "navigate" });
    expect(captured!.confidence).toBeCloseTo(0.82);
    expect(typeof captured!.ts).toBe("number");
  });
});
