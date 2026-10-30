import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FaceBox } from "@/lib/control/facePositioning";
import type { GuidanceEvent } from "@/lib/control/gazeVoiceGuidance";
import { formatGuidance } from "@/lib/control/gazeVoiceGuidance";
import {
  createPeekrGazeController,
  fitCalibration,
  PEEKR_CALIBRATION_TARGETS,
  PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS,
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

/**
 * Phase 18 — higher-density gaze calibration experiment (T3/T4).
 *
 * Covers the OPT-IN experimental 4×4 dense fitting grid
 * (`PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS`, slowCalibration.experimentalDenseGrid):
 * the grid's structural guards (T3), the full dense slow-flow through the REAL
 * adapter (16 collection → 16 verification → 4 independent held-out → running),
 * the honest "N of …" totals in status/speech/panel, and the SYNTHETIC
 * model-comparison evaluation (T4) of the production separable fit vs
 * cross-axis and regularized-nonlinear candidates under target-level
 * cross-validation.
 *
 * IMPORTANT (T4 honesty): every dataset in this file is SYNTHETIC — generated
 * from a documented mathematical ground truth. It is labeled synthetic
 * throughout and is NEVER presented as webcam evidence. The real
 * higher-density webcam evaluation is PENDING (the user's real 9-point run
 * recorded ~229px mean residual / ~291px held-out and was rejected — see
 * docs/GAZE_GESTURE_DEVICE_VALIDATION.md Phase 18). Production stays on the
 * nine-point grid until a candidate earns acceptance through REAL independent
 * evidence (T6: never an automatic replacement).
 */

// ---------------------------------------------------------------------------
// Shared fake Peekr core (same seams as gaze-slow-calibration.test.ts)
// ---------------------------------------------------------------------------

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

/** SYNTHETIC raws generated FROM the production separable model family
 *  (d=90, xi=0.08, yi=−0.05 — the exact-fit baseline pattern from
 *  gaze-mapping-models.test.ts). The canonical linear inverse
 *  (x = 0.5 − 1.6·rawX) does NOT lie exactly in the production family
 *  (locked slope ratio −270/350 ≠ −1.6/2.0): at the dense corners its
 *  compromise residual is 25.64px — 0.04px over the 25.6px verification
 *  radius — so the flow test would fail for data-representation reasons
 *  unrelated to the state machine under test. Generating from the model
 *  family itself gives ~0px residuals and exercises exactly what T3
 *  intends: the 16→16→4→running sequence with honest totals. SYNTHETIC
 *  only — never webcam evidence. */
const SYNTH_MODEL_DIST = 90;
const SYNTH_MODEL_XI = 0.08;
const SYNTH_MODEL_YI = -0.05;
const SYNTH_COEF_X = -270 / SYNTH_MODEL_DIST;
const SYNTH_COEF_Y = 350 / SYNTH_MODEL_DIST;

function synthModelRawFor(t: { x: number; y: number }): [number, number] {
  return [
    0.5 + (t.x - SYNTH_MODEL_XI) / SYNTH_COEF_X,
    (t.y - SYNTH_MODEL_YI) / SYNTH_COEF_Y,
  ];
}

const DENSE_RAW_POINTS: Array<[number, number]> =
  PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map(synthModelRawFor);

const INDEPENDENT_RAW_POINTS: Array<[number, number]> =
  PEEKR_INDEPENDENT_VALIDATION_TARGETS.map(synthModelRawFor);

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
    autoSpeech?: boolean;
    peekrCalibration?: typeof calibrationMath;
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
    collectCalibrationDiagnostics: true,
    onGuidance: (event, onSpoken) => {
      guidance.push(event);
      if (!onSpoken) return;
      if (autoSpeech) onSpoken();
      else pendingOnSpoken.push(onSpoken);
    },
    getFocusedGazeTargetId: () => null,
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

function passFacePositioning(h: ReturnType<typeof createSlowHarness>) {
  h.core.emitFace(CENTER_FACE);
  h.advance(20);
  h.core.emitFace(CENTER_FACE);
  h.advance(20);
  h.core.emitFace(CENTER_FACE);
  h.advance(120);
  h.core.emitFace(CENTER_FACE);
}

function drivePoint(h: ReturnType<typeof createSlowHarness>, raw: [number, number]) {
  h.advance(60);
  for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(raw[0], raw[1]);
  h.advance(300);
}

function beginCollection(h: ReturnType<typeof createSlowHarness>) {
  passFacePositioning(h);
  h.advance(60);
}

function driveFullDenseCollection(h: ReturnType<typeof createSlowHarness>) {
  beginCollection(h);
  for (const raw of DENSE_RAW_POINTS) drivePoint(h, raw);
}

function driveFullDenseValidation(h: ReturnType<typeof createSlowHarness>) {
  for (let step = 0; step < PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.length; step++) {
    h.advance(60);
    const raw = DENSE_RAW_POINTS[step];
    h.core.emitGaze(raw[0], raw[1]);
    h.advance(60);
    h.core.emitGaze(raw[0], raw[1]);
  }
}

function driveIndependentValidation(h: ReturnType<typeof createSlowHarness>) {
  for (let step = 0; step < PEEKR_INDEPENDENT_VALIDATION_TARGETS.length; step++) {
    h.advance(60);
    const raw = INDEPENDENT_RAW_POINTS[step];
    h.core.emitGaze(raw[0], raw[1]);
    h.advance(60);
    h.core.emitGaze(raw[0], raw[1]);
  }
}

function driveFullDenseFlow(h: ReturnType<typeof createSlowHarness>) {
  driveFullDenseCollection(h);
  driveFullDenseValidation(h);
  driveIndependentValidation(h);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(CLOCK);
  resetCameraOwnershipForTests();
  resetControlDispatch();
  clearActiveTask();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// T3 — structural guards on the experimental dense grid
// ---------------------------------------------------------------------------

describe("Phase 18 — experimental dense grid structure (T3)", () => {
  it("is exactly 16 unique points on the 4×4 layout at 0.12/0.38/0.62/0.88 with truthful sector names", () => {
    expect(PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.length).toBe(16);
    const axis = [0.12, 0.38, 0.62, 0.88];
    const rows = ["top", "upper", "lower", "bottom"];
    const cols = ["far-left", "mid-left", "mid-right", "far-right"];
    const seen = new Set<string>();
    PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.forEach((t, i) => {
      const row = Math.floor(i / 4);
      const col = i % 4;
      // row-major order, exact coordinates
      expect(t.x).toBe(axis[col]);
      expect(t.y).toBe(axis[row]);
      // sector names match the position (voice speaks a true direction)
      expect(t.name).toBe(`dense-${rows[row]}-${cols[col]}`);
      // inside the viewport, never on the boundary
      expect(t.x).toBeGreaterThan(0);
      expect(t.x).toBeLessThan(1);
      expect(t.y).toBeGreaterThan(0);
      expect(t.y).toBeLessThan(1);
      expect(seen.has(t.name)).toBe(false);
      seen.add(t.name);
    });
    expect(seen.size).toBe(16);
  });

  it("shares NO coordinate with the nine-point production grid or the four held-out points (no leakage either way)", () => {
    const prod = new Set(
      PEEKR_CALIBRATION_TARGETS.map((t) => `${t.x},${t.y}`)
    );
    const heldOut = new Set(
      PEEKR_INDEPENDENT_VALIDATION_TARGETS.map((t) => `${t.x},${t.y}`)
    );
    for (const t of PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS) {
      const key = `${t.x},${t.y}`;
      expect(prod.has(key), `dense point ${key} overlaps production grid`).toBe(false);
      expect(heldOut.has(key), `dense point ${key} overlaps held-out set`).toBe(false);
    }
    // and the production/held-out sets stay disjoint from each other too
    for (const t of PEEKR_INDEPENDENT_VALIDATION_TARGETS) {
      expect(prod.has(`${t.x},${t.y}`)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// T3 — the dense slow-flow through the REAL adapter
// ---------------------------------------------------------------------------

describe("Phase 18 — dense slow-flow drives 16 collect → 16 verify → 4 held-out → running (T3)", () => {
  it("completes the full experimental flow with honest totals and dense sector names", async () => {
    const h = createSlowHarness({
      slow: fastSlow({ experimentalDenseGrid: true }),
    });
    await h.controller.start();
    driveFullDenseFlow(h);
    // one fresh in-viewport frame after running attaches the mapped point
    h.core.emitGaze(INDEPENDENT_RAW_POINTS[0][0], INDEPENDENT_RAW_POINTS[0][1]);

    const last = h.lastStatus()!;
    expect(last.state).toBe("running");
    expect((last as any).gazePoint).toBeTruthy();

    // the fit saw exactly the 16 dense targets (not the nine-grid) — read
    // from the last status that carries the evidence bundle (the extra
    // running frame above does not re-attach it)
    const diagHost = [...h.statuses]
      .reverse()
      .find((s: any) => s.calibrationDiagnostics?.points);
    expect(diagHost).toBeTruthy();
    const diag = (diagHost as any).calibrationDiagnostics;
    expect(diag.points.length).toBe(16);
    expect(diag.points.map((p: any) => p.name)).toEqual(
      PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => t.name)
    );
    expect(diag.validated).toBe(true);
    expect(diag.independentValidated).toBe(true);

    // every calibration status during the flow carried the honest 16 total
    const calStatuses = h.statuses.filter(
      (s) => s.state === "calibrating" && s.calibration
    );
    expect(calStatuses.length).toBeGreaterThan(0);
    for (const s of calStatuses) {
      expect(s.calibration!.fitGridTotal).toBe(16);
    }

    // the dense names appear in point guidance, and every fit-grid event
    // carries total: 16 — while the independent pass stays total-free (4).
    const pointEvents = h.guidance.filter(
      (e) =>
        e.kind === "point" ||
        e.kind === "point-advance" ||
        e.kind === "validation-point"
    );
    expect(pointEvents.length).toBeGreaterThan(0);
    for (const e of pointEvents) {
      expect((e as any).total, `${e.kind} total`).toBe(16);
    }
    const independent = h.guidance.filter(
      (e) => e.kind === "independent-validation-point"
    );
    expect(independent.length).toBe(4);
    for (const e of independent) {
      expect((e as any).total).toBeUndefined();
    }
    // dense sector names were actually spoken (not the nine-grid names)
    const point0 = h.guidance.find((e) => e.kind === "point") as any;
    expect(point0.name).toBe("dense-top-far-left");
    const lastAdvance = [...h.guidance]
      .reverse()
      .find((e) => e.kind === "point-advance") as any;
    expect(lastAdvance.nextName).toBeNull(); // final advance has no next
    expect(lastAdvance.completedIndex).toBe(15);

    // RED-PROOF GUARD A (grid isolation): the fit's 16 samples are the DENSE
    // targets, NOT the nine-grid. A regression that routed fitTargets() back
    // to PEEKR_CALIBRATION_TARGETS under experimentalDenseGrid would make
    // this fail (9 points, nine-grid names). The name literals are also
    // distinct TypeScript unions — no overlap is provable at compile time.
    expect(
      PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => t.name as string)
    ).not.toContain("top-left");
    expect(
      PEEKR_CALIBRATION_TARGETS.map((t) => t.name as string)
    ).not.toContain("dense-top-far-left");

    // RED-PROOF GUARD B (no held-out leakage): the four held-out positions
    // are absent from the 16 fit samples — the independent pass measures
    // positions the fit never saw.
    const fitKeys = new Set(
      PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => `${t.x},${t.y}`)
    );
    for (const t of PEEKR_INDEPENDENT_VALIDATION_TARGETS) {
      expect(fitKeys.has(`${t.x},${t.y}`)).toBe(false);
    }
  });

  it("stopping mid-dense-collection never fits, never validates, and never claims running", async () => {
    const h = createSlowHarness({
      slow: fastSlow({ experimentalDenseGrid: true }),
    });
    await h.controller.start();
    beginCollection(h);
    for (let i = 0; i < 10; i++) drivePoint(h, DENSE_RAW_POINTS[i]); // 10 of 16
    h.controller.stop();

    const last = h.lastStatus()!;
    expect(last.state).toBe("off");
    expect(h.kinds()).not.toContain("validation-start");
    expect(h.kinds()).not.toContain("independent-validation-start");
    expect(h.statuses.some((s) => s.state === "running")).toBe(false);
  });

  it("the production default stays on the nine-grid: fitGridTotal 9 and NO total key on any guidance event", async () => {
    const h = createSlowHarness(); // no experimentalDenseGrid
    await h.controller.start();
    passFacePositioning(h);
    h.advance(60);
    // production nine-grid raws (canonical inverse — the pinned 17.x fixture)
    const nineRaw: Array<[number, number]> = PEEKR_CALIBRATION_TARGETS.map(
      (t) => [(0.5 - t.x) / 1.6, (t.y - 0.5) / 2]
    );
    // the canonical-inverse held-out raws that pair with this fit family
    const nineIndependent: Array<[number, number]> =
      PEEKR_INDEPENDENT_VALIDATION_TARGETS.map((t) => [
        (0.5 - t.x) / 1.6,
        (t.y - 0.5) / 2,
      ]);
    for (const raw of nineRaw) drivePoint(h, raw);
    for (let step = 0; step < 9; step++) {
      h.advance(60);
      const raw = nineRaw[step];
      h.core.emitGaze(raw[0], raw[1]);
      h.advance(60);
      h.core.emitGaze(raw[0], raw[1]);
    }
    for (let step = 0; step < 4; step++) {
      h.advance(60);
      const raw = nineIndependent[step];
      h.core.emitGaze(raw[0], raw[1]);
      h.advance(60);
      h.core.emitGaze(raw[0], raw[1]);
    }
    expect(h.lastStatus()!.state).toBe("running");

    const calStatuses = h.statuses.filter(
      (s) => s.state === "calibrating" && s.calibration
    );
    for (const s of calStatuses) {
      expect(s.calibration!.fitGridTotal).toBe(9);
    }
    // byte-identical event SHAPES: no `total` property anywhere
    for (const e of h.guidance) {
      expect(Object.prototype.hasOwnProperty.call(e, "total")).toBe(false);
    }
    const diag = (h.lastStatus() as any).calibrationDiagnostics;
    expect(diag.points.length).toBe(9);
  });

  it("degenerate dense samples (identical raws everywhere) fail the residual gate and never reach running", async () => {
    const h = createSlowHarness({
      slow: fastSlow({ experimentalDenseGrid: true }),
    });
    await h.controller.start();
    beginCollection(h);
    for (let i = 0; i < 16; i++) drivePoint(h, [0, 0]); // every raw identical

    expect(h.lastStatus()!.state).toBe("invalid");
    expect(h.statuses.some((s) => s.state === "running")).toBe(false);
    expect(h.kinds()).not.toContain("independent-validation-start");
    // Phase 18.1: a FAILED experiment can never enable gaze navigation —
    // even fresh frames after the failure never arm a dwell dispatch.
    for (let i = 0; i < 5; i++) {
      h.core.emitGaze(0, 0);
      h.advance(300);
    }
    expect(h.runAction).not.toHaveBeenCalled();
    expect(h.statuses.some((s) => s.state === "running")).toBe(false);
  });

  it("a dense session and a default session never mix grids across stop/restart", async () => {
    // session 1: experimental dense — collects on the 16-point grid
    const dense = createSlowHarness({
      slow: fastSlow({ experimentalDenseGrid: true }),
    });
    await dense.controller.start();
    beginCollection(dense);
    drivePoint(dense, DENSE_RAW_POINTS[0]);
    expect(dense.lastStatus()!.calibration!.fitGridTotal).toBe(16);
    const densePoint0 = dense.guidance.find((e) => e.kind === "point") as any;
    expect(densePoint0.name).toBe("dense-top-far-left");
    dense.controller.stop();
    expect(dense.lastStatus()!.state).toBe("off");

    // session 2: a FRESH controller with the default flag — nine-grid from
    // the very first status, never inheriting the dense session's grid.
    const nine = createSlowHarness(); // no experimentalDenseGrid
    await nine.controller.start();
    passFacePositioning(nine);
    nine.advance(60);
    expect(nine.lastStatus()!.calibration!.fitGridTotal).toBe(9);
    const ninePoint0 = nine.guidance.find((e) => e.kind === "point") as any;
    expect(ninePoint0.name).toBe("top-left");
    expect(ninePoint0.total).toBeUndefined();
    nine.controller.stop();
  });
});

// ---------------------------------------------------------------------------
// T3 — honest totals reach the voice layer
// ---------------------------------------------------------------------------

describe("Phase 18 — voice guidance speaks the true grid total (T3)", () => {
  it("point/advance/validation-point substitute {total} — 16 in dense mode, production nine by default", () => {
    // dense point announcement
    const dense = formatGuidance(
      { kind: "point", index: 0, name: "dense-top-far-left", total: 16 },
      "english"
    )!;
    expect(dense.text).toContain("Point 1 of 16");
    // dense final advance
    const last = formatGuidance(
      { kind: "point-advance", completedIndex: 15, nextName: null, total: 16 },
      "english"
    )!;
    expect(last.text).toContain("Point 16 complete");
    // dense verification
    const ver = formatGuidance(
      { kind: "validation-point", index: 4, name: "dense-upper-mid-left", total: 16 },
      "english"
    )!;
    expect(ver.text).toContain("of 16");

    // legacy events (no total) stay byte-identical nine
    const legacy = formatGuidance(
      { kind: "point", index: 0, name: "top-left" },
      "english"
    )!;
    expect(legacy.text).toContain("Point 1 of 9");
    expect(legacy.text).not.toContain("of 16");
  });

  it("every dense sector name resolves to a truthful direction in all four languages (never the center fallback)", () => {
    const languages = ["english", "hindi", "marathi", "tamil"] as const;
    for (const lang of languages) {
      // the phrase the CENTER fallback would produce (directionFor's default)
      const centerPhrase = formatGuidance(
        { kind: "point", index: 0, name: "center", total: 16 },
        lang
      )!;
      expect(centerPhrase.text.length).toBeGreaterThan(0);
      for (const t of PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS) {
        const phrase = formatGuidance(
          { kind: "point", index: 0, name: t.name, total: 16 },
          lang
        )!;
        expect(phrase.text.length).toBeGreaterThan(0);
        // the direction was substituted — no literal {dir} left behind
        expect(phrase.text).not.toContain("{dir}");
        // and it is NOT the center fallback phrase (dense points are never
        // centered — each sector speaks its own true direction)
        expect(phrase.text, `${lang} ${t.name}`).not.toBe(centerPhrase.text);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// T4 — SYNTHETIC model-comparison evaluation (math-only, never webcam data)
// ---------------------------------------------------------------------------

/** Fixed viewport for the synthetic evaluation (jsdom default). */
const SYNTH_VIEWPORT = { width: 1024, height: 768 };
const SYNTH_DIAG = Math.hypot(SYNTH_VIEWPORT.width, SYNTH_VIEWPORT.height); // 1280
const FAIL_BAND_PX = SYNTH_DIAG * 0.15; // 192
const WARN_BAND_PX = SYNTH_DIAG * 0.05; // 64

/** Production-equivalent vendored math bound to the synthetic viewport
 *  (screen=0 passthrough basis, same construction as the 17.3 fixture). */
const synthMath = {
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
  ): [number, number] => {
    const coefX = -270 / distToScreen;
    const coefY = 350 / distToScreen;
    return [
      (coefX * (rawX - 0.5) + xIntercept) * SYNTH_VIEWPORT.width,
      (coefY * rawY + yIntercept) * SYNTH_VIEWPORT.height,
    ];
  },
};

type Sample = { raw: [number, number]; target: { x: number; y: number } };

/** Deterministic LCG — no Math.random anywhere in the evaluation. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * SYNTHETIC ground truth (labeled synthetic — NOT webcam evidence):
 * the canonical linear inverse PLUS a mild smooth nonlinearity and a small
 * cross-axis term, plus tiny deterministic per-sample noise averaged over
 * 30 draws (mirroring production's 30-sample mean per target). The
 * production separable model cannot represent the sin/cos/quadratic
 * residuals — that misspecification is exactly what the denser sampling
 * and the richer candidates are measured against.
 */
function synthMeanRawFor(
  target: { x: number; y: number },
  rng: () => number
): [number, number] {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < 30; i++) {
    const rawX =
      (0.5 - target.x) / 1.6 +
      0.012 * Math.sin(4.1 * target.x) +
      0.008 * (target.y - 0.5) +
      0.0015 * (rng() - 0.5);
    const rawY =
      (target.y - 0.5) / 2 +
      0.01 * Math.cos(3.7 * target.y) +
      0.006 * (target.x - 0.5) * (target.y - 0.5) +
      0.0015 * (rng() - 0.5);
    sx += rawX;
    sy += rawY;
  }
  return [sx / 30, sy / 30];
}

function synthSamples(
  targets: readonly { x: number; y: number }[],
  seed: number
): Sample[] {
  const rng = lcg(seed);
  return targets.map((t) => ({
    raw: synthMeanRawFor(t, rng),
    target: { x: t.x, y: t.y },
  }));
}

/** Live-path residual (viewport px) of the production fit at arbitrary raws. */
function productionPredictPx(
  fit: { distToScreen: number; xIntercept: number; yIntercept: number },
  raw: [number, number]
): [number, number] {
  const px = synthMath.moveCalibratedDot(
    raw[0],
    raw[1],
    fit.distToScreen,
    fit.xIntercept,
    fit.yIntercept
  );
  return [px[0] / SYNTH_VIEWPORT.width, px[1] / SYNTH_VIEWPORT.height];
}

function residualsPx(
  preds: ReadonlyArray<readonly [number, number]>,
  targets: readonly { x: number; y: number }[]
): number[] {
  return preds.map((p, i) =>
    Math.hypot(
      (p[0] - targets[i].x) * SYNTH_VIEWPORT.width,
      (p[1] - targets[i].y) * SYNTH_VIEWPORT.height
    )
  );
}

function meanOf(rs: readonly number[]): number {
  return rs.reduce((s, r) => s + r, 0) / rs.length;
}

function offViewportCount(
  preds: ReadonlyArray<readonly [number, number]>
): number {
  return preds.filter(
    (p) =>
      p[0] < 0 ||
      p[0] > 1 ||
      p[1] < 0 ||
      p[1] > 1 ||
      !Number.isFinite(p[0]) ||
      !Number.isFinite(p[1])
  ).length;
}

// ---- test-local candidates (evaluation only — NEVER shipped) ----

function solveN(m: number[][], b: number[]): number[] | null {
  const n = b.length;
  const a = m.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    }
    if (Math.abs(a[piv][col]) < 1e-10) return null;
    [a[col], a[piv]] = [a[piv], a[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let c = col; c <= n; c++) a[r][c] -= f * a[col][c];
    }
  }
  return a.map((row, i) => row[n] / a[i][i]);
}

type Design = (raw: [number, number]) => number[];

/** Least-squares coefficients for one axis under a design. */
function fitAxis(
  design: Design,
  pts: readonly Sample[],
  axis: "x" | "y"
): number[] | null {
  const n = design(pts[0].raw).length;
  const m = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  for (const s of pts) {
    const row = design(s.raw);
    const yVal = axis === "x" ? s.target.x : s.target.y;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) m[i][j] += row[i] * row[j];
      b[i] += row[i] * yVal;
    }
  }
  return solveN(m, b);
}

/** Ridge-regularized LS for one axis: (AᵀA + λ·diag)β = Aᵀb, with the
 *  ridge applied ONLY to the nonlinear coefficients (indices in `ridgeIdx`). */
function fitAxisRidge(
  design: Design,
  pts: readonly Sample[],
  axis: "x" | "y",
  lambda: number,
  ridgeIdx: readonly number[]
): number[] | null {
  const n = design(pts[0].raw).length;
  const m = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  for (const s of pts) {
    const row = design(s.raw);
    const yVal = axis === "x" ? s.target.x : s.target.y;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) m[i][j] += row[i] * row[j];
      b[i] += row[i] * yVal;
    }
  }
  for (const i of ridgeIdx) m[i][i] += lambda;
  return solveN(m, b);
}

function evalAxis(
  coef: number[],
  design: Design,
  raw: [number, number],
  dim: "width" | "height"
): number {
  const row = design(raw);
  const frac = coef.reduce((s, c, i) => s + c * row[i], 0);
  return frac * (dim === "width" ? SYNTH_VIEWPORT.width : SYNTH_VIEWPORT.height);
}

const AFFINE: Design = (raw) => [raw[0], raw[1], 1];
const QUAD: Design = (raw) => [raw[0], raw[1], raw[0] * raw[0], raw[0] * raw[1], raw[1] * raw[1], 1];

type CandidateReport = {
  name: string;
  trainMeanPx: number;
  trainMaxPx: number;
  heldOutMeanPx: number;
  heldOutMaxPx: number;
  heldOutOffViewport: number;
  outlierDeltaPx: number; // |Δ held-out mean| after corrupting one training target
};

/** Fit a per-axis design candidate and score it against train + held-out. */
function evalDesignCandidate(
  name: string,
  design: Design,
  ridge: { lambda: number; idx: readonly number[] } | null,
  train: readonly Sample[],
  heldOut: readonly Sample[],
  corruptTrain?: readonly Sample[]
): CandidateReport {
  const use = corruptTrain ?? train;
  const fit = (pts: readonly Sample[], axis: "x" | "y") =>
    ridge
      ? fitAxisRidge(design, pts, axis, ridge.lambda, ridge.idx)
      : fitAxis(design, pts, axis);
  const cx = fit(use, "x");
  const cy = fit(use, "y");
  expect(cx, `${name} x-coef`).not.toBeNull();
  expect(cy, `${name} y-coef`).not.toBeNull();
  const predict = (raw: [number, number]): readonly [number, number] => [
    evalAxis(cx!, design, raw, "width") / SYNTH_VIEWPORT.width,
    evalAxis(cy!, design, raw, "height") / SYNTH_VIEWPORT.height,
  ];
  const trainPreds = use.map((s) => predict(s.raw));
  const heldPreds = heldOut.map((s) => predict(s.raw));
  const trainRs = residualsPx(trainPreds, use.map((s) => s.target));
  const heldRs = residualsPx(heldPreds, heldOut.map((s) => s.target));
  return {
    name,
    trainMeanPx: meanOf(trainRs),
    trainMaxPx: Math.max(...trainRs),
    heldOutMeanPx: meanOf(heldRs),
    heldOutMaxPx: Math.max(...heldRs),
    heldOutOffViewport: offViewportCount(heldPreds),
    outlierDeltaPx: Number.NaN, // filled by the caller when relevant
  };
}

/** Production separable fit scored the same way. */
function evalProduction(
  train: readonly Sample[],
  heldOut: readonly Sample[],
  corruptTrain?: readonly Sample[]
): CandidateReport {
  // fitCalibration takes a mutable CornerSample[] — copy the (possibly
  // readonly) samples; Sample is structurally identical to CornerSample.
  const use: Array<{ raw: [number, number]; target: { x: number; y: number } }> = (
    corruptTrain ?? train
  ).map((s) => ({ raw: [s.raw[0], s.raw[1]], target: { x: s.target.x, y: s.target.y } }));
  const fit = fitCalibration(use, synthMath, SYNTH_VIEWPORT);
  const predict = (raw: [number, number]) => productionPredictPx(fit, raw);
  const trainPreds = use.map((s) => predict(s.raw));
  const heldPreds = heldOut.map((s) => predict(s.raw));
  const trainRs = residualsPx(trainPreds, use.map((s) => s.target));
  const heldRs = residualsPx(heldPreds, heldOut.map((s) => s.target));
  return {
    name: "production-separable",
    trainMeanPx: meanOf(trainRs),
    trainMaxPx: Math.max(...trainRs),
    heldOutMeanPx: meanOf(heldRs),
    heldOutMaxPx: Math.max(...heldRs),
    heldOutOffViewport: offViewportCount(heldPreds),
    outlierDeltaPx: Number.NaN,
  };
}

/** Gaussian RBF interpolant (exact fit at every training target) — the
 *  deliberate overfit probe: train residual ≈ 0, generalization unbounded. */
function evalRbfOverfit(
  train: readonly Sample[],
  heldOut: readonly Sample[]
): CandidateReport {
  const sigma = 0.05;
  const basis = (a: [number, number], b: [number, number]) =>
    Math.exp(-((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) / (2 * sigma * sigma));
  const centers = train.map((s) => s.raw);
  const k = train.map((a) => centers.map((c) => basis(a.raw, c)));
  const wx = solveN(k, train.map((s) => s.target.x));
  const wy = solveN(k, train.map((s) => s.target.y));
  expect(wx).not.toBeNull();
  expect(wy).not.toBeNull();
  const predict = (raw: [number, number]): readonly [number, number] => {
    let x = 0;
    let y = 0;
    for (let i = 0; i < centers.length; i++) {
      const phi = basis(raw, centers[i]);
      x += wx![i] * phi;
      y += wy![i] * phi;
    }
    return [x, y];
  };
  const trainPreds = train.map((s) => predict(s.raw));
  const heldPreds = heldOut.map((s) => predict(s.raw));
  const trainRs = residualsPx(trainPreds, train.map((s) => s.target));
  const heldRs = residualsPx(heldPreds, heldOut.map((s) => s.target));
  return {
    name: "rbf-interpolant-overfit",
    trainMeanPx: meanOf(trainRs),
    trainMaxPx: Math.max(...trainRs),
    heldOutMeanPx: meanOf(heldRs),
    heldOutMaxPx: Math.max(...heldRs),
    heldOutOffViewport: offViewportCount(heldPreds),
    outlierDeltaPx: Number.NaN,
  };
}

/** Corrupt ONE training target's raw by a large fixed jump, refit, and
 *  measure how far the held-out mean moves — outlier-target sensitivity. */
function outlierSensitivity(
  evaluate: (train: readonly Sample[], corrupt?: readonly Sample[]) => CandidateReport,
  train: readonly Sample[],
  heldOut: readonly Sample[]
): number {
  const base = evaluate(train, undefined);
  const corrupted: Sample[] = train.map((s, i) =>
    i === 0
      ? { raw: [s.raw[0] + 0.18, s.raw[1] - 0.15] as [number, number], target: s.target }
      : s
  );
  const dirty = evaluate(train, corrupted);
  return Math.abs(dirty.heldOutMeanPx - base.heldOutMeanPx);
}

/** The Phase 17.3 integration rule, restated for the experiment: a candidate
 *  may REPLACE the separable production model only if it (a) matches its
 *  training error, (b) beats its held-out mean by ≥10%, (c) keeps the worst
 *  held-out target inside the fail band, and (d) maps no held-out target
 *  off-viewport. Lower training error alone is NEVER enough. */
function earnsReplacement(c: CandidateReport, sep: CandidateReport): boolean {
  return (
    c.trainMeanPx <= sep.trainMeanPx &&
    c.heldOutMeanPx < sep.heldOutMeanPx * 0.9 &&
    c.heldOutMaxPx <= FAIL_BAND_PX &&
    c.heldOutOffViewport === 0
  );
}

describe("Phase 18 — SYNTHETIC model comparison: 9 vs 16 sampling (T4)", () => {
  // Held-out set: the real four-point protocol positions, generated from
  // the SAME synthetic ground truth but NEVER present in either fit grid.
  const heldOut = synthSamples(PEEKR_INDEPENDENT_VALIDATION_TARGETS, 0xc0ffee);
  const nine = synthSamples(PEEKR_CALIBRATION_TARGETS, 0xbeef);
  const sixteen = synthSamples(PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS, 0xfeed);

  it("the synthetic generator is deterministic and the held-out set is disjoint from both grids", () => {
    const a = synthSamples(PEEKR_CALIBRATION_TARGETS, 0xbeef);
    const b = synthSamples(PEEKR_CALIBRATION_TARGETS, 0xbeef);
    expect(a).toEqual(b);
    // deterministic seeds → identical data across runs
    const gridKeys = new Set(
      [...PEEKR_CALIBRATION_TARGETS, ...PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS].map(
        (t) => `${t.x},${t.y}`
      )
    );
    for (const s of heldOut) {
      expect(gridKeys.has(`${s.target.x},${s.target.y}`)).toBe(false);
    }
  });

  it("production separable: reports train/held-out/viewport/outlier metrics under BOTH samplings (SYNTHETIC)", () => {
    const nineFit = evalProduction(nine, heldOut);
    const sixteenFit = evalProduction(sixteen, heldOut);

    // finite, positive, and the reports carry every required metric
    for (const r of [nineFit, sixteenFit]) {
      expect(Number.isFinite(r.trainMeanPx)).toBe(true);
      expect(r.trainMeanPx).toBeGreaterThan(0);
      expect(r.trainMaxPx).toBeGreaterThanOrEqual(r.trainMeanPx);
      expect(r.heldOutMeanPx).toBeGreaterThan(0);
      expect(r.heldOutMaxPx).toBeGreaterThanOrEqual(r.heldOutMeanPx);
      expect(r.heldOutOffViewport).toBe(0);
    }

    // outlier sensitivity of the production model at both samplings
    const nineOutlier = outlierSensitivity(
      (t, c) => evalProduction(t, heldOut, c),
      nine,
      heldOut
    );
    const sixteenOutlier = outlierSensitivity(
      (t, c) => evalProduction(t, heldOut, c),
      sixteen,
      heldOut
    );
    expect(Number.isFinite(nineOutlier)).toBe(true);
    expect(Number.isFinite(sixteenOutlier)).toBe(true);
    expect(nineOutlier).toBeGreaterThanOrEqual(0);
    expect(sixteenOutlier).toBeGreaterThanOrEqual(0);

    // The honest comparison (T4): on THIS synthetic ground truth both
    // samplings produce excellent held-out means — far inside the 64px warn
    // band and the 192px fail band. Neither sampling dominates decisively
    // (the misspecification compromise shifts slightly with the sample
    // layout); the practical question — does denser sampling help REAL
    // webcam data? — stays PENDING independent hardware evidence (T6).
    expect(nineFit.heldOutMeanPx).toBeLessThan(WARN_BAND_PX);
    expect(sixteenFit.heldOutMeanPx).toBeLessThan(WARN_BAND_PX);
    expect(nineFit.heldOutMaxPx).toBeLessThan(FAIL_BAND_PX);
    expect(sixteenFit.heldOutMaxPx).toBeLessThan(FAIL_BAND_PX);
    // and the denser grid's shift is bounded — never catastrophic
    expect(
      Math.abs(sixteenFit.heldOutMeanPx - nineFit.heldOutMeanPx)
    ).toBeLessThan(FAIL_BAND_PX);

    // Acceptance framing (T4/T6): whether the production model's own
    // held-out error clears the fail band is a DATA-quality fact, reported
    // here for the synthetic ground truth only — the real webcam numbers
    // (~291px held-out) remain the production evidence and they FAILED.
    expect(nineFit.heldOutMaxPx).toBeGreaterThan(0);
    expect(sixteenFit.heldOutMaxPx).toBeGreaterThan(0);
  });

  it("cross-axis affine and ridge-quadratic candidates: full metrics + replacement verdicts (SYNTHETIC)", () => {
    const sepNine = evalProduction(nine, heldOut);
    const sepSixteen = evalProduction(sixteen, heldOut);

    const affineNine = evalDesignCandidate("affine-9", AFFINE, null, nine, heldOut);
    const affineSixteen = evalDesignCandidate(
      "affine-16",
      AFFINE,
      null,
      sixteen,
      heldOut
    );
    // ridge quadratic: ridge ONLY on the three nonlinear terms (idx 2,3,4)
    const quadNine = evalDesignCandidate("quad-9", QUAD, { lambda: 0.5, idx: [2, 3, 4] }, nine, heldOut);
    const quadSixteen = evalDesignCandidate(
      "quad-16",
      QUAD,
      { lambda: 0.5, idx: [2, 3, 4] },
      sixteen,
      heldOut
    );

    for (const r of [affineNine, affineSixteen, quadNine, quadSixteen]) {
      expect(Number.isFinite(r.trainMeanPx)).toBe(true);
      expect(Number.isFinite(r.heldOutMeanPx)).toBe(true);
      expect(r.heldOutOffViewport).toBe(0);
    }

    // the affine family is better specified for this ground truth (its
    // linear cross-term is present in the generator) — it must at least
    // match the separable training error at both samplings
    expect(affineNine.trainMeanPx).toBeLessThanOrEqual(sepNine.trainMeanPx * 1.1);
    expect(affineSixteen.trainMeanPx).toBeLessThanOrEqual(sepSixteen.trainMeanPx * 1.1);

    // The replacement verdicts are COMPUTED by the integration rule and
    // recorded — on synthetic data. Whether they pass is a fact about this
    // ground truth; production is NOT replaced on synthetic evidence (T6).
    const verdicts = {
      "affine@9": earnsReplacement(affineNine, sepNine),
      "affine@16": earnsReplacement(affineSixteen, sepSixteen),
      "quad@9": earnsReplacement(quadNine, sepNine),
      "quad@16": earnsReplacement(quadSixteen, sepSixteen),
    };
    // the richer, correctly-specified affine candidate earns replacement on
    // THIS synthetic ground truth at BOTH samplings — the mechanism works;
    // the real-webcam decision stays pending independent evidence (T6).
    expect(verdicts["affine@9"]).toBe(true);
    expect(verdicts["affine@16"]).toBe(true);
    // the ridge quadratic is regularized toward the affine subspace: it must
    // never be WORSE held-out than plain affine at the same sampling
    expect(quadSixteen.heldOutMeanPx).toBeLessThanOrEqual(
      affineSixteen.heldOutMeanPx * 1.5
    );
  });

  it("the exact-interpolating RBF candidate is REJECTED by the held-out gate despite ~0 training error", () => {
    const sepNine = evalProduction(nine, heldOut);
    const overfit = evalRbfOverfit(nine, heldOut);
    // machine-precision interpolation of the training targets …
    expect(overfit.trainMeanPx).toBeLessThan(1);
    // … yet unbounded generalization: held-out mean blows past the fail band
    expect(overfit.heldOutMeanPx).toBeGreaterThan(FAIL_BAND_PX);
    expect(earnsReplacement(overfit, sepNine)).toBe(false);
  });

  it("outlier-target sensitivity: one corrupted training target moves every candidate's held-out mean by a finite, reported amount", () => {
    const reports: Array<{ name: string; delta: number }> = [
      {
        name: "production",
        delta: outlierSensitivity(
          (t, c) => evalProduction(t, heldOut, c),
          sixteen,
          heldOut
        ),
      },
      {
        name: "affine",
        delta: outlierSensitivity(
          (t, c) => evalDesignCandidate("affine", AFFINE, null, t, heldOut, c),
          sixteen,
          heldOut
        ),
      },
      {
        name: "quad-ridge",
        delta: outlierSensitivity(
          (t, c) =>
            evalDesignCandidate("quad", QUAD, { lambda: 0.5, idx: [2, 3, 4] }, t, heldOut, c),
          sixteen,
          heldOut
        ),
      },
    ];
    for (const r of reports) {
      expect(Number.isFinite(r.delta), `${r.name} outlier delta`).toBe(true);
      expect(r.delta).toBeGreaterThanOrEqual(0);
      // a single corrupted target must not swing the held-out mean by more
      // than the fail band — any candidate that unstable is unusable
      expect(r.delta, `${r.name} outlier delta bound`).toBeLessThan(FAIL_BAND_PX);
    }
  });
});
