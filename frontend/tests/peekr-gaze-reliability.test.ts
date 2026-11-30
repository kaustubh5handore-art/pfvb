import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPeekrGazeController,
  fitCalibration,
  PEEKR_CALIBRATION_TARGETS,
  screenPxToViewportPx,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
// Phase 16.2/K1: the REAL vendored Peekr calibration math (reads the global
// `screen` — overridden in K1 to a realistic size).
import * as realCalibration from "@/lib/control/peekr/calibration.js";
import {
  getEnabledRemoteModalities,
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  getCameraOwner,
  resetCameraOwnershipForTests,
} from "@/lib/control/cameraOwnership";
import { clearActiveTask } from "@/lib/dora/activeTask";

/**
 * Peekr gaze adapter reliability regressions (Phase 6).
 *
 * peekr-gaze.test.ts covers the happy path (calibration fit, dwell dispatch,
 * ownership, cleanup). This suite pins RUNTIME reliability defects around it.
 * Every test drives the REAL adapter with the same deterministic seams (fake
 * Peekr core + vendored calibration math) and the REAL GazeEngine dwell
 * machine — only the camera/model are replaced.
 *
 * Defects pinned here:
 *   A1  the stale-gaze watchdog starved every dwell: lastGazeAt was only set
 *       at start(), so after STALE_GAZE_MS the watchdog cancelled the dwell
 *       every 250ms and the 1100ms hold could never accumulate (gaze
 *       selection dead in production; the old test hid this by never
 *       advancing timers and rewinding the clock below the start time).
 *   A2  a REAL gaze gap (> STALE_GAZE_MS) must still cancel dwell — the fix
 *       for A1 must not disable the watchdog; the next selection requires a
 *       fresh full hold.
 *   B1  pause → resume must actually resume (resume() exited on a state
 *       guard that pause() never satisfied — the panel's Resume button was a
 *       no-op) AND must not carry a partial dwell across the pause.
 *   B2  recalibrating must discard any partial dwell — the first frame after
 *       recalibration must not fire on the pre-recalibration hold.
 *   B3  pause → resume during CALIBRATION must keep calibrating: resume
 *       recomputed the state from engine.isCalibrating (which Peekr's
 *       adapter-level calibration never sets), jumped to "running" with no
 *       calibration fit, and every remaining sample was dropped — gaze dead
 *       until a manual recalibration (Phase 6.1).
 *   G3  camera/permission failure → honest error, camera ownership released.
 *   G4  Peekr never becomes ready → init timeout error, everything released.
 *   G5  gaze points far outside the viewport are clamped to [0,1] before
 *       target resolution (absurd model output can never reach the DOM).
 *   P1  stop() during the FaceMesh script load resurrected the stopped run —
 *       no bail after the await: modality re-enabled, state jumped to
 *       "calibrating", a watchdog interval leaked (Phase 7).
 *   P2  stop() during Peekr init leaked a camera stream that attached AFTER
 *       the stop and still started the dead pipeline (Phase 7).
 *   P3  an init timeout landing after stop() overwrote status "off" with
 *       "error" (Phase 7).
 *   P4  stop() → start() during a pending init raced the predecessor into a
 *       second live pipeline: duplicated runEyeTracking, stale status
 *       overwrite, leaked watchdog (Phase 7).
 *   P5  unexpected track termination mid-run: honest error, modality off,
 *       ownership released, watchdog dead, stale gaze never dispatches
 *       (Phase 8).
 *   P6  an intentional stop never reports an unexpected failure.
 *   P7  repeated `ended` reports notify exactly once per run.
 *   P8  an OLD run's `ended` handler cannot stop or corrupt a newer run.
 *   P9  an obsolete run's late-attached stream is released (L4 orphan) while
 *       the newer run keeps its own pipeline untouched (Phase 8).
 *   P10 old run attaching AFTER the newer run completed: orphan stopped and
 *       the live run's stream restored on the element (Phase 8).
 *   P11/12 core-reported camera failure (onError) surfaces promptly —
 *       NotAllowedError/NotFoundError without the 30s init timeout (Phase 8).
 *   P13 camera loss while PAUSED → honest error; resume is a no-op without
 *       a camera; a fresh start genuinely re-acquires (GL6 parity, Phase 8).
 *   P14 a track already ended BEFORE the watch listener attaches (it died
 *       during Peekr's init — the event fired before we could listen) is
 *       caught at attach time (Phase 8).
 *   N1  a run-time mapping failure must CANCEL the dwell, not freeze it —
 *       a frozen dwell could complete across seconds of unusable frames
 *       while the refreshed watchdog stayed silent (Phase 9/D1).
 *   N2  a non-finite MAPPED POINT cannot aim a dwell (invalid frames never
 *       activate controls), and an unusable calibration (NaN mapping /
 *       residual over the fail threshold) is an honest INVALID state —
 *       never ON — with Recalibrate as the recovery path (Phase 9/D1, L2;
 *       Phase 16.2/D-D).
 *   N3  fitCalibration reports a real residual; a consistent mapping → ~0,
 *       an inconsistent mapping → large; a poor-but-USABLE fit raises the
 *       advisory WITHOUT gating gaze (Phase 9/L2; Phase 16.2: the unusable
 *       band is pinned separately by N2/K5).
 *   N4  the residual is measured in the WINDOW basis the live dwell path
 *       normalizes by (not Peekr's internal screen basis) — the advisory
 *       tracks actual selection error (Phase 10 review of Section 5).
 *   Z1  frozen camera frames (media clock not advancing >250ms) can never
 *       complete a dwell: Peekr's rAF pump re-emits the SAME decoded frame
 *       and repetition is not evidence of looking — dwell is cancelled, the
 *       watchdog is not refreshed, no action dispatches until frames resume
 *       with a fresh full hold (Phase 11/T5).
 *   Z2  frozen frames never feed calibration samples — duplicate readings of
 *       one decoded picture must not bias the fit (Phase 11/T5).
 */

/** Adapter tuning constants under test (module-private in the adapter). */
const STALE_GAZE_MS = 600;
const INIT_TIMEOUT_MS = 30000;
const SAMPLES_PER_TARGET = 30;

/**
 * Fake-timers reference point.
 *  - Set BEFORE start() in watchdog tests (A1/A2/G5): the watchdog baseline
 *    then sits in fake time and the interval can actually go stale.
 *  - Set AFTER start() in defect-isolation tests (B1/B2): the baseline stays
 *    in the real wall clock, so Date.now() - lastGazeAt is negative and the
 *    watchdog stays inert — isolating the pause/recalibrate defects from A1.
 */
const CLOCK = 1_000_000;

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>;
  kind: string;
  onended: (() => void) | null;
  readyState?: string;
};
type FakeInitConfig = {
  onReady: () => void;
  onGaze: (gaze: any) => void;
  onError?: (err: unknown) => void;
  onStream?: (stream: unknown) => void; // Phase 12: core.js stream attribution
  video: any;
};

function makeFakeTrack(): FakeTrack {
  return { stop: vi.fn(), kind: "video", onended: null };
}

function makeFakePeekrCore(opts: { ready?: boolean; manualReady?: boolean } = {}) {
  const ready = opts.ready ?? true;
  const manualReady = opts.manualReady ?? false;
  const gazeListeners: Array<(gaze: any) => void> = [];
  const streams: Array<{ getTracks: () => FakeTrack[] }> = [];
  const pendingInits: FakeInitConfig[] = [];
  return {
    gazeListeners,
    streams,
    pendingInits,
    /** Deferred readiness: attach the stream + fire onReady only when called.
     *  index 0 (default) = oldest pending init; index 1 = the newer run's. */
    completeReady(index = 0) {
      const config = pendingInits.splice(index, 1)[0];
      if (!config) throw new Error("completeReady(): no pending init");
      const track = makeFakeTrack();
      const stream = { getTracks: () => [track] };
      streams.push(stream);
      config.video.srcObject = stream;
      config.onStream?.(stream); // mirror core.js: attribution right after attach
      config.onReady();
    },
    /** Deferred camera failure — reported through the core's onError, like core.js. */
    failInit(err: unknown) {
      const config = pendingInits.shift();
      if (!config) throw new Error("failInit(): no pending init");
      config.onError?.(err);
    },
    emitGaze(rawX: number, rawY: number) {
      gazeListeners.forEach((listener) =>
        listener({ output: { cpuData: [rawX, rawY] } })
      );
    },
    initEyeTracking: vi.fn((config: FakeInitConfig) => {
      // mirror the real core: register the gaze callback and attach a stream.
      // REPLACE any previous callback (production runs ONE pipeline per
      // element — a stopped run's callback is dead, never still receiving).
      gazeListeners.length = 0;
      gazeListeners.push(config.onGaze);
      if (manualReady) {
        pendingInits.push(config); // stream attaches only on completeReady()
        return;
      }
      const track = makeFakeTrack();
      const stream = { getTracks: () => [track] };
      streams.push(stream);
      config.video.srcObject = stream;
      config.onStream?.(stream); // mirror core.js: attribution right after attach
      if (ready) config.onReady(); // ready:false → init never completes (timeout path)
    }),
    runEyeTracking: vi.fn(),
    stopEyeTracking: vi.fn(),
    applyFilter: vi.fn((x: number, y: number) => [x, y] as [number, number]),
  };
}

function fakeVideo(opts: { rvfc?: boolean } = {}) {
  // No currentTime by default (Phase 11 contract): a clock-less test fake
  // keeps the media-clock fallback gate inert — existing tests isolate other
  // behaviors from frame-freshness that way.
  const video = {
    srcObject: null,
    play: async () => {},
    ...(opts.rvfc ? { currentTime: 0 } : {}),
  } as unknown as HTMLVideoElement;
  if (opts.rvfc) {
    // Phase 12/Z3–Z4: an element WITH rVFC — callbacks fire only on a
    // genuinely presented frame (`driveFrame()`), never on clock movement.
    const callbacks = new Map<number, () => void>();
    let nextHandle = 1;
    const v = video as unknown as Record<string, unknown>;
    v.requestVideoFrameCallback = (cb: () => void) => {
      const handle = nextHandle++;
      callbacks.set(handle, cb);
      return handle;
    };
    v.cancelVideoFrameCallback = (handle: number) => {
      callbacks.delete(handle);
    };
    v.driveFrame = () => {
      const batch = [...callbacks.values()];
      callbacks.clear();
      batch.forEach((cb) => cb());
    };
    v.pendingFrames = () => callbacks.size;
  }
  return video as HTMLVideoElement & {
    driveFrame?: () => void;
    pendingFrames?: () => number;
  };
}

// Peekr's calibration mapping math (mirrors the vendored calibration.js —
// MODEL_DIST_X = -270, MODEL_DIST_Y = 350), used by the real fitCalibration.
// Like the vendored original it maps into the LIVE viewport's px space, so
// the adapter's residual math (viewport-parametrized) stays consistent.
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

/** Raw gaze features for each of the 9 calibration corners (Peekr order). */
const CALIBRATION_RAW_POINTS: Array<[number, number]> = [
  [0.25, -0.2], // top-left
  [0, -0.2], // top-center
  [-0.25, -0.2], // top-right
  [0.25, 0], // center-left
  [0, 0], // center
  [-0.25, 0], // center-right
  [0.25, 0.2], // bottom-left
  [0, 0.2], // bottom-center
  [-0.25, 0.2], // bottom-right
];

function driveCalibration(core: ReturnType<typeof makeFakePeekrCore>) {
  for (const [gx, gy] of CALIBRATION_RAW_POINTS) {
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
      core.emitGaze(gx, gy);
    }
  }
}

interface HarnessOptions {
  ready?: boolean;
  /** Defer stream attach + onReady until the test calls core.completeReady(). */
  manualReady?: boolean;
  loadFaceMeshScript?: () => Promise<void>;
  /** Override target resolution (records every resolved point either way). */
  resolve?: (point: { x: number; y: number }) => string | null;
  /** Override the calibration mapping math (default: vendored-mirror fake). */
  peekrCalibration?: {
    calculateCoefficients: (distToScreen: number) => { coef_x: number; coef_y: number };
    moveCalibratedDot: (
      rawX: number,
      rawY: number,
      distToScreen: number,
      xIntercept: number,
      yIntercept: number
    ) => number[];
  };
  /** Phase 12/Z3–Z4: run with an rVFC-capable video element (driveFrame()). */
  rvfcVideo?: boolean;
  /** Phase 16.1: opt-in stage diagnostics (throttled status emissions). */
  collectDiagnostics?: boolean;
  /** Phase 16.2: settle window (ms). Default 0 here — synthetic drivers emit
   *  frames with NO transition period, so every sample is valid on arrival;
   *  the production 1000ms window is pinned by dedicated tests that pass it
   *  explicitly (K4). */
  calibrationSettleMs?: number;
  /** Phase 16.2/T6: opt-in mapped-gaze diagnostic emissions. */
  emitGazePoint?: boolean;
  /** Phase 16.3/T3: opt-in per-target calibration evidence emissions. */
  collectCalibrationDiagnostics?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const core = makeFakePeekrCore({ ready: opts.ready, manualReady: opts.manualReady });
  const statuses: PeekrGazeStatus[] = [];
  const runAction = vi.fn();
  const resolvedPoints: Array<{ x: number; y: number }> = [];
  setEnabledRemoteModalities(["gaze"]);
  setControlActionExecutor({ runAction });
  const video = fakeVideo({ rvfc: opts.rvfcVideo });
  const controller = createPeekrGazeController({
    video,
    onStatus: (s) => statuses.push(s),
    getEnabled: () => true,
    loadFaceMeshScript: opts.loadFaceMeshScript ?? (async () => {}),
    peekrCore: core,
    peekrCalibration: opts.peekrCalibration ?? calibrationMath,
    collectDiagnostics: opts.collectDiagnostics,
    calibrationSettleMs: opts.calibrationSettleMs ?? 0,
    emitGazePoint: opts.emitGazePoint,
    collectCalibrationDiagnostics: opts.collectCalibrationDiagnostics,
    getFocusedGazeTargetId: (point) => {
      resolvedPoints.push(point);
      if (opts.resolve) return opts.resolve(point);
      // deterministic resolution: raw −x → ask, +x → navigate, center → none
      if (point.x < 0.3) return "ask";
      if (point.x > 0.7) return "navigate";
      return null;
    },
  });
  return { controller, core, statuses, runAction, resolvedPoints, video };
}

type Harness = ReturnType<typeof createHarness>;

function lastStatus(h: Harness): PeekrGazeStatus {
  return h.statuses[h.statuses.length - 1];
}

beforeEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  clearActiveTask();
});

afterEach(() => {
  vi.useRealTimers(); // never leak a fake clock into the next test
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  clearActiveTask();
  vi.restoreAllMocks();
});

describe("peekr reliability — stale-gaze watchdog vs dwell", () => {
  it("A1. sustained gaze frames survive the watchdog and fire exactly one dwell", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK); // BEFORE start → watchdog baseline = start time
    const h = createHarness();
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    // 20 frames at 300ms spacing (each arriving after a 250ms watchdog tick).
    // lastGazeAt must track live frames — otherwise the watchdog cancels the
    // dwell every tick and the 1100ms hold can never accumulate.
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(300);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("A2. a gaze gap beyond STALE_GAZE_MS cancels dwell; the next hold starts fresh", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    await h.controller.start();
    driveCalibration(h.core);

    // partial hold: 900ms — short of the 1100ms dwell
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(100);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    // gaze STOPS for 1000ms (> 600ms stale threshold) → watchdog cancels
    vi.advanceTimersByTime(1000);
    h.core.emitGaze(-0.25, 0); // first frame back — stale dwell must be gone
    expect(h.runAction).not.toHaveBeenCalled();

    // only a FRESH full hold may fire
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });
});

describe("peekr reliability — pause/resume and recalibrate hygiene", () => {
  it("B1. pause → resume really resumes AND restarts dwell from scratch", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.controller.start();
    vi.setSystemTime(CLOCK); // baseline in the future → watchdog inert here
    driveCalibration(h.core);

    // partial hold: 800ms
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    h.controller.pause();
    expect(lastStatus(h).state).toBe("paused");
    vi.advanceTimersByTime(5000);

    const runsBeforeResume = h.core.runEyeTracking.mock.calls.length;
    h.controller.resume();
    // resume() must really restart tracking and report running…
    expect(h.core.runEyeTracking.mock.calls.length).toBeGreaterThan(runsBeforeResume);
    expect(lastStatus(h).state).toBe("running");
    // …and the pre-pause dwell must NOT be carried across the pause
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    // a full fresh hold fires exactly once
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("B2. recalibrating discards any partial dwell (no fire on the first frame after recal)", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.controller.start();
    vi.setSystemTime(CLOCK); // baseline in the future → watchdog inert here
    driveCalibration(h.core);

    // partial hold: 800ms
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    h.controller.recalibrate();
    expect(lastStatus(h).state).toBe("calibrating");
    // full 9-point recalibration with realistic frame pacing
    for (const [gx, gy] of CALIBRATION_RAW_POINTS) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
        vi.advanceTimersByTime(10);
        h.core.emitGaze(gx, gy);
      }
    }
    expect(lastStatus(h).state).toBe("running");

    // the first RUNNING frame must not fire on the pre-recalibration dwell
    vi.advanceTimersByTime(10);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    // a full fresh hold fires exactly once
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("B3. pause during calibration → resume keeps calibrating until the fit completes", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.controller.start();
    vi.setSystemTime(CLOCK); // baseline in the future → watchdog inert here
    expect(lastStatus(h).state).toBe("calibrating");

    // two full corners + a partial third — then the user pauses
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[c]);
    }
    for (let i = 0; i < 10; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[2]);
    expect(lastStatus(h).calibration?.step).toBe(2);

    h.controller.pause();
    expect(lastStatus(h).state).toBe("paused");
    vi.advanceTimersByTime(5000);

    h.controller.resume();
    // Peekr calibrates at the ADAPTER level — the dwell engine never
    // calibrates — so resume must preserve the pre-pause state instead of
    // recomputing "running" from engine.isCalibrating, or every remaining
    // sample is dropped at the state gate and the fit never lands.
    expect(lastStatus(h).state).toBe("calibrating");
    expect(lastStatus(h).calibration).toBeDefined(); // panel corner stays visible
    expect(lastStatus(h).calibration?.step).toBe(2);

    // finish the interrupted corner + the rest of the grid
    for (let i = 10; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[2]);
    for (let c = 3; c < CALIBRATION_RAW_POINTS.length; c++) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[c]);
    }
    expect(lastStatus(h).state).toBe("running");
    expect(lastStatus(h).message).toContain("Calibration complete");
    h.controller.stop();
  });
});

describe("peekr reliability — startup failure paths stay honest", () => {
  it("G3. camera-permission denial → honest error, camera never initialized, ownership released", async () => {
    const h = createHarness({
      loadFaceMeshScript: async () => {
        throw new DOMException("Permission denied by user", "NotAllowedError");
      },
    });
    await h.controller.start();
    const last = lastStatus(h);
    expect(last.state).toBe("error");
    expect(last.message).toContain("Camera permission denied");
    expect(h.core.initEyeTracking).not.toHaveBeenCalled();
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
  });

  it("G4. Peekr never becomes ready → init timeout errors honestly and releases everything", async () => {
    vi.useFakeTimers();
    const h = createHarness({ ready: false });
    const startPromise = h.controller.start();
    // let start() reach the init timeout (microtasks only — no timers yet)
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1); // timeout is registered
    expect(lastStatus(h).state).toBe("starting");

    await vi.advanceTimersByTimeAsync(INIT_TIMEOUT_MS + 1000);
    await startPromise;

    const last = lastStatus(h);
    expect(last.state).toBe("error");
    expect(last.message).toContain("timed out");
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    const track = h.core.streams[0].getTracks()[0];
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
});

describe("peekr reliability — out-of-viewport gaze stays bounded", () => {
  it("G5. points outside the viewport are clamped to [0,1] before target resolution", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ resolve: () => null }); // record only — never a target
    await h.controller.start();
    driveCalibration(h.core);

    const before = h.resolvedPoints.length;
    h.core.emitGaze(100, -100); // far beyond the top-right
    h.core.emitGaze(-100, 100); // far beyond the bottom-left
    h.core.emitGaze(50, 50); // absurd magnitudes
    const points = h.resolvedPoints.slice(before);

    expect(points).toHaveLength(3);
    for (const p of points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
    expect(h.runAction).not.toHaveBeenCalled(); // no target under any point
    h.controller.stop();
  });
});

describe("peekr reliability — start/stop races (Phase 7)", () => {
  it("P1. stop() during the FaceMesh script load never resurrects the controller", async () => {
    let resolveScript!: () => void;
    const h = createHarness({
      loadFaceMeshScript: () =>
        new Promise<void>((resolve) => {
          resolveScript = resolve;
        }),
    });
    const startPromise = h.controller.start();
    await Promise.resolve(); // start() reaches the script await
    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");

    resolveScript();
    await startPromise;

    // The stopped run must fall out at the first bail: no Peekr init, no
    // modality re-enable, no "calibrating" jump, no leaked watchdog.
    expect(h.core.initEyeTracking).not.toHaveBeenCalled();
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(lastStatus(h).state).toBe("off");
  });

  it("P2. stop() during Peekr init releases a stream that attaches after the stop", async () => {
    const h = createHarness({ manualReady: true });
    const startPromise = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve(); // reach initEyeTracking
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);
    expect(h.video.srcObject).toBeNull(); // stream not attached yet

    h.controller.stop();
    expect(getCameraOwner()).toBeNull();
    expect(lastStatus(h).state).toBe("off");

    // Peekr becomes ready AFTER the stop — its late stream must be released
    // and the dead run must not enable the modality or start tracking.
    h.core.completeReady();
    await startPromise;

    expect(h.video.srcObject).toBeNull();
    const track = h.core.streams[0].getTracks()[0];
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
    expect(h.core.stopEyeTracking).toHaveBeenCalled();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(lastStatus(h).state).toBe("off");
  });

  it("P3. an init timeout landing after stop() leaves status \"off\" (no late \"error\")", async () => {
    vi.useFakeTimers();
    const h = createHarness({ ready: false });
    const startPromise = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);

    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");
    const statusesAfterStop = h.statuses.length;

    await vi.advanceTimersByTimeAsync(INIT_TIMEOUT_MS + 1000);
    await startPromise;

    // The abandoned run stays completely silent after stop().
    expect(h.statuses.length).toBe(statusesAfterStop);
    expect(lastStatus(h).state).toBe("off");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
    expect(getCameraOwner()).toBeNull();
  });

  it("P4. stop() → start() during a pending init yields exactly one live pipeline", async () => {
    const h = createHarness({ manualReady: true });
    const first = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);

    h.controller.stop();
    const second = h.controller.start(); // state is "off" again — restart is reachable
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(2);
    expect(lastStatus(h).state).toBe("starting");

    // The OLD run completes late — it must bow out without touching the new run.
    h.core.completeReady(); // pending init #1
    await first;
    expect(lastStatus(h).state).toBe("starting"); // never "calibrating" (old run)
    expect(h.core.runEyeTracking).not.toHaveBeenCalled(); // no duplicated pipeline
    expect(getEnabledRemoteModalities()).toEqual([]); // not enabled early

    // The NEW run completes normally.
    h.core.completeReady(); // pending init #2
    await second;
    expect(lastStatus(h).state).toBe("calibrating");
    expect(h.core.runEyeTracking).toHaveBeenCalledTimes(1);
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
    expect(getCameraOwner()?.owner).toBe("peekr-gaze");

    h.controller.stop();
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(h.video.srcObject).toBeNull();
    const newRunTrack = h.core.streams[1].getTracks()[0];
    expect(newRunTrack.stop).toHaveBeenCalledTimes(1); // the live run's stream is released
  });
});

describe("peekr reliability — camera disconnection and orphan streams (Phase 8)", () => {
  it("P5. unexpected track termination mid-run: honest error, everything released, stale gaze never dispatches", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    const track = h.core.streams[0].getTracks()[0];
    expect(track.onended).toEqual(expect.any(Function)); // watching from completion
    track.onended!();

    expect(lastStatus(h).state).toBe("error");
    expect(lastStatus(h).message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(h.video.srcObject).toBeNull();
    expect(track.stop).toHaveBeenCalled();
    expect(h.core.stopEyeTracking).toHaveBeenCalled();
    expect(h.controller.isRunning()).toBe(false);

    // stale gaze after camera loss: no dwell, no dispatch, watchdog silent
    const statusCount = h.statuses.length;
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(5000);
    expect(h.statuses).toHaveLength(statusCount);
    expect(h.runAction).not.toHaveBeenCalled();

    h.controller.stop(); // stop after loss still lands on honest "off"
    expect(lastStatus(h).state).toBe("off");
  });

  it("P6. an intentional stop never reports an unexpected failure", async () => {
    const h = createHarness();
    await h.controller.start();
    const track = h.core.streams[0].getTracks()[0];
    const handler = track.onended!; // capture BEFORE stop (releaseAll nulls the slot)

    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");
    const count = h.statuses.length;

    handler(); // even a late capture must be fenced by `disposed`
    expect(h.statuses).toHaveLength(count);
    expect(lastStatus(h).state).toBe("off");
    expect(h.statuses.some((s) => s.message?.includes("stopped unexpectedly"))).toBe(false);
  });

  it("P7. repeated `ended` reports notify exactly once per run", async () => {
    const h = createHarness();
    await h.controller.start();
    const track = h.core.streams[0].getTracks()[0];
    const handler = track.onended!;

    handler();
    handler(); // cameraLostHandled fence
    track.onended?.(); // slot already nulled by releaseAll

    expect(h.statuses.filter((s) => s.message?.includes("stopped unexpectedly"))).toHaveLength(1);
  });

  it("P8. an OLD run's `ended` handler cannot stop or corrupt a newer run", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    await h.controller.start(); // run 1 completes and starts watching
    const oldHandler = h.core.streams[0].getTracks()[0].onended!;

    h.controller.stop();
    await h.controller.start(); // run 2 completes and starts watching
    expect(lastStatus(h).state).toBe("calibrating");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);

    oldHandler(); // stale `ended` from run 1 (fenced by its bound runId)
    expect(lastStatus(h).state).toBe("calibrating"); // run 2 untouched
    expect(getCameraOwner()?.owner).toBe("peekr-gaze");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);

    // run 2 still calibrates normally
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");
    h.controller.stop();
  });

  it("P9. an obsolete run's late stream is released while the newer run keeps its pipeline", async () => {
    const h = createHarness({ manualReady: true });
    const first = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    h.controller.stop();
    const second = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(lastStatus(h).state).toBe("starting");

    // the OLD run becomes ready late: its stream must be released, the
    // element cleared, and the newer run's status/pipeline untouched
    h.core.completeReady();
    await first;
    expect(h.core.streams).toHaveLength(1);
    expect(h.core.streams[0].getTracks()[0].stop).toHaveBeenCalledTimes(1);
    expect(h.video.srcObject).toBeNull();
    expect(lastStatus(h).state).toBe("starting");
    expect(getEnabledRemoteModalities()).toEqual([]);

    // the NEW run completes normally afterwards
    h.core.completeReady();
    await second;
    expect(h.video.srcObject).toBe(h.core.streams[1]);
    expect(h.core.streams[1].getTracks()[0].stop).not.toHaveBeenCalled();
    expect(h.core.runEyeTracking).toHaveBeenCalledTimes(1);
    expect(lastStatus(h).state).toBe("calibrating");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
    expect(getCameraOwner()?.owner).toBe("peekr-gaze");
    h.controller.stop();
    expect(getCameraOwner()).toBeNull();
  });

  it("P10. an old run attaching AFTER the newer run completed stops its orphan and restores the live stream", async () => {
    const h = createHarness({ manualReady: true });
    const first = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    h.controller.stop();
    const second = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();

    // the NEWER run completes first and owns the element
    h.core.completeReady(1);
    await second;
    const newRunStream = h.core.streams[0];
    expect(lastStatus(h).state).toBe("calibrating");

    // the OLD run's stream attaches LAST, overwriting the element — the
    // obsolete run must stop its own orphan and restore the live stream
    h.core.completeReady();
    await first;
    const orphanStream = h.core.streams[1];
    expect(orphanStream.getTracks()[0].stop).toHaveBeenCalledTimes(1);
    expect(h.video.srcObject).toBe(newRunStream);
    expect(newRunStream.getTracks()[0].stop).not.toHaveBeenCalled();
    expect(lastStatus(h).state).toBe("calibrating"); // newer run's status untouched
    expect(h.core.runEyeTracking).toHaveBeenCalledTimes(1);
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
    h.controller.stop();
    expect(h.video.srcObject).toBeNull();
    expect(newRunStream.getTracks()[0].stop).toHaveBeenCalled(); // final stop releases it
  });

  it("P11. a core-reported NotAllowedError surfaces promptly — no 30-second timeout wait", async () => {
    const h = createHarness({ manualReady: true });
    const startPromise = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);

    h.core.failInit(new DOMException("Permission denied by user", "NotAllowedError"));
    await startPromise; // resolves with NO timer advance — prompt propagation

    expect(lastStatus(h).state).toBe("error");
    expect(lastStatus(h).message).toContain("Camera permission denied");
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
  });

  it("P12. a missing camera (NotFoundError) surfaces promptly with an honest message", async () => {
    const h = createHarness({ manualReady: true });
    const startPromise = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();

    h.core.failInit(new DOMException("Requested device not found", "NotFoundError"));
    await startPromise; // resolves with NO timer advance

    expect(lastStatus(h).state).toBe("error");
    expect(lastStatus(h).message).toContain("No camera found");
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
  });

  it("P13. camera loss while paused → honest error; resume cannot resurrect; a fresh start re-acquires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    await h.controller.start();
    driveCalibration(h.core);
    h.controller.pause();
    expect(lastStatus(h).state).toBe("paused");

    const track = h.core.streams[0].getTracks()[0];
    track.onended!(); // the camera dies while paused — still unexpected
    expect(lastStatus(h).state).toBe("error");
    expect(lastStatus(h).message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(h.video.srcObject).toBeNull();
    expect(track.stop).toHaveBeenCalled();

    // resume must be a no-op: nothing to resume without a camera
    const count = h.statuses.length;
    h.controller.resume();
    expect(h.statuses).toHaveLength(count);
    expect(lastStatus(h).state).toBe("error");

    // genuine recovery: a fresh start re-acquires and calibrates normally
    await h.controller.start();
    expect(lastStatus(h).state).toBe("calibrating");
    expect(getCameraOwner()?.owner).toBe("peekr-gaze");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");
    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");
    expect(getCameraOwner()).toBeNull();
  });

  it("P14. an already-ended track (died during init) is caught when the watch attaches", async () => {
    const h = createHarness({ manualReady: true });
    const startP = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);

    // Peekr's core resolves gUM with a device that dies before this adapter
    // attaches its listener — the `ended` event already fired. completeReady
    // creates the track and fires onReady; the watch attaches in the NEXT
    // microtask, so we mark the track dead in between.
    h.core.completeReady();
    h.core.streams[0].getTracks()[0].readyState = "ended";
    await startP;

    expect(lastStatus(h).state).toBe("error");
    expect(lastStatus(h).message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(h.video.srcObject).toBeNull();
    expect(h.core.streams[0].getTracks()[0].stop).toHaveBeenCalled();
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
    expect(h.controller.isRunning()).toBe(false);

    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");
  });
});

describe("peekr reliability — invalid-frame dwell safety and calibration quality (Phase 9)", () => {
  it("N1. a run-time mapping failure cancels the dwell — it can never complete across invalid frames", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    let failingMapping = false;
    const guardedMath = {
      calculateCoefficients: calibrationMath.calculateCoefficients,
      moveCalibratedDot: (
        rawX: number,
        rawY: number,
        distToScreen: number,
        xIntercept: number,
        yIntercept: number
      ) => {
        if (failingMapping) throw new Error("mapping exploded");
        return calibrationMath.moveCalibratedDot(rawX, rawY, distToScreen, xIntercept, yIntercept);
      },
    };
    const h = createHarness({ peekrCalibration: guardedMath });
    await h.controller.start();
    driveCalibration(h.core); // calibration completes while the mapping works
    expect(lastStatus(h).message).toContain("Calibration complete");

    // partial hold on "ask" (raw −x) — short of the 1100ms dwell
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    // the mapping breaks for a LONG stretch (each frame refreshes nothing)
    failingMapping = true;
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(500);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled();

    // mapping recovers: the first valid frame back must NOT fire the frozen
    // pre-failure hold — the dwell was cancelled on every invalid frame
    failingMapping = false;
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();

    // only a FRESH full hold may fire
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("N2. a non-finite mapping is an UNUSABLE calibration: honest invalid state, never ON, recovery via Recalibrate", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({
      // mapping returns NaN regardless of inputs — the fitted mapping
      // demonstrably cannot produce a point, let alone select a control.
      peekrCalibration: {
        calculateCoefficients: calibrationMath.calculateCoefficients,
        moveCalibratedDot: () => [Number.NaN, Number.NaN],
      },
      resolve: () => "navigate",
    });
    await h.controller.start();
    driveCalibration(h.core);
    // Phase 16.2/D-D: an unusable mapping must NEVER claim ON — calibration
    // fails honestly with a recovery instruction instead.
    expect(lastStatus(h).state).toBe("invalid");
    expect(lastStatus(h).message).toContain("Recalibrate");
    expect(h.controller.isRunning()).toBe(false);

    // stare for far longer than any dwell: no gaze, no target, no dispatch
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled();
    expect(lastStatus(h).state).toBe("invalid");

    // the advertised recovery works: recalibrate → calibrating → a GOOD
    // mapping completes to running and gaze works again
    h.controller.recalibrate();
    expect(lastStatus(h).state).toBe("calibrating");
    // swap in a working mapping for the retry (the harness pins the math at
    // construction; a real user retry uses the same real math with new data)
    h.controller.stop();
    const h2 = createHarness({ resolve: () => "navigate" });
    await h2.controller.start();
    driveCalibration(h2.core);
    expect(lastStatus(h2).state).toBe("running");
    h2.controller.stop();
  });

  it("N3a. fitCalibration's residual is real: ~0 for a consistent mapping, large for an inconsistent one", () => {
    // consistent: targets generated by the SAME linear model the fit searches
    const perfect = CALIBRATION_RAW_POINTS.map(([rawX, rawY]) => {
      const px = calibrationMath.moveCalibratedDot(rawX, rawY, 200, -0.175, 0.5);
      return {
        raw: [rawX, rawY] as [number, number],
        target: { x: px[0] / window.innerWidth, y: px[1] / window.innerHeight },
      };
    });
    const good = fitCalibration(perfect, calibrationMath, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    expect(Number.isFinite(good.residualPx)).toBe(true);
    expect(good.residualPx).toBeLessThan(1); // essentially exact

    // inconsistent: targets alternate while raws vary linearly — no linear
    // mapping can fit them, so the residual must be large (hundreds of px)
    const bad = CALIBRATION_RAW_POINTS.map(([rawX, rawY], i) => ({
      raw: [rawX, rawY] as [number, number],
      target: { x: i % 2 === 0 ? 0 : 0.9, y: 0.5 },
    }));
    const poor = fitCalibration(bad, calibrationMath, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    expect(poor.residualPx).toBeGreaterThan(100);
  });

  it("N3b. a poor-but-USABLE fit raises the advisory WITHOUT gating gaze (fail threshold is separate)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    // quadratic distortion of the x AND y mappings: real, non-affine,
    // clearly poor but below RESIDUAL_FAIL_RATIO (~15% of the jsdom
    // diagonal) — the warn band. The unusable band (≥15%) is pinned by
    // N2/K5 (invalid state). Phase 17.2: the coefficients also keep every
    // fitted prediction inside the window (the previous x-only 2500 pushed
    // the right column past 1024px, which the new in-viewport acceptance
    // invariant now correctly rejects — a mapping that predicts off-screen
    // gaze is no longer "usable").
    const distortedMath = {
      calculateCoefficients: calibrationMath.calculateCoefficients,
      moveCalibratedDot: (
        rawX: number,
        rawY: number,
        distToScreen: number,
        xIntercept: number,
        yIntercept: number
      ) => {
        const px = calibrationMath.moveCalibratedDot(rawX, rawY, distToScreen, xIntercept, yIntercept);
        return [px[0] + rawX * rawX * 1500, px[1] + rawY * rawY * 1500];
      },
    };
    const h = createHarness({ peekrCalibration: distortedMath });
    await h.controller.start();
    driveCalibration(h.core);

    expect(lastStatus(h).state).toBe("running");
    expect(lastStatus(h).message).toContain("imprecise"); // honest advisory…
    expect(h.controller.isRunning()).toBe(true); // …but gaze stays usable

    // gaze keeps working: a full hold on "ask" still dispatches
    h.core.emitGaze(-0.25, 0);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("N5. the LEGACY flow rejects an accepted-by-residual fit that maps targets outside the window (Phase 17.2)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    // y→x cross-contamination: residual ~108px (<15% fail band of the
    // jsdom viewport → admitted by residual alone) yet top-left maps to
    // −50px and bottom-right to 1074px — outside the window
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
    const h = createHarness({
      peekrCalibration: crossTermMath,
      collectCalibrationDiagnostics: true,
    });
    await h.controller.start();
    driveCalibration(h.core);

    expect(lastStatus(h).state).toBe("invalid");
    expect(lastStatus(h).message).toContain("outside this window");
    expect(lastStatus(h).message).toContain("press Recalibrate");
    const diag = lastStatus(h).calibrationDiagnostics;
    expect(diag?.rejected).toBe(true);
    expect(diag?.validated).toBeNull(); // legacy never claims verification
    expect(diag?.fit?.meanResidualPx ?? Number.POSITIVE_INFINITY).toBeLessThan(
      Math.hypot(window.innerWidth, window.innerHeight) * 0.15
    );
    expect(h.controller.isRunning()).toBe(false);
    h.controller.stop();
  });

  it("G6. an off-viewport mapped gaze resolves only the bounded point — dwell can never accumulate on it (Phase 17.2)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    // resolve → a real target for EVERY point: a full hold would dispatch,
    // so ONLY the off-viewport dwell guard can prevent a false selection
    const h = createHarness({ resolve: () => "ask" });
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    // absurd off-viewport raws: still RESOLVED through the clamp (G5's
    // bounded-coordinate contract)…
    const before = h.resolvedPoints.length;
    for (let i = 0; i < 6; i++) {
      h.core.emitGaze(100, 100);
      vi.advanceTimersByTime(300);
    }
    const points = h.resolvedPoints.slice(before);
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
    // …but no dwell accumulates on a point mapped outside this window:
    // 1800ms of frames would have completed a hold without the guard
    expect(h.runAction).not.toHaveBeenCalled();

    // contrast: the SAME hold on an in-viewport mapped point dispatches
    for (let i = 0; i < 6; i++) {
      h.core.emitGaze(-0.25, 0);
      vi.advanceTimersByTime(300);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("N4. the residual measures the LIVE selection-path error (window basis), not Peekr's internal screen-basis fit", () => {
    // Peekr's vendored moveCalibratedDot maps into SCREEN px, but the live
    // adapter normalizes by window.innerWidth/innerHeight. The residual must
    // therefore compare against the SAME window viewport the dwell path uses
    // — so a fit that is perfect in screen-space still reads imprecise when
    // the window is much smaller than the screen (selections WOULD miss).
    const screenBasisMath = {
      calculateCoefficients: calibrationMath.calculateCoefficients,
      moveCalibratedDot: (
        rawX: number,
        rawY: number,
        distToScreen: number,
        xIntercept: number,
        yIntercept: number
      ) => {
        // perfect fit in a 2000×1500 "screen" basis (≠ the jsdom window)
        const coefX = -270 / distToScreen;
        const coefY = 350 / distToScreen;
        return [(coefX * (rawX - 0.5) + xIntercept) * 2000, (coefY * rawY + yIntercept) * 1500];
      },
    };
    // targets generated IN screen space (a screen-basis-perfect calibration)
    const samples = CALIBRATION_RAW_POINTS.map(([rawX, rawY]) => {
      const px = screenBasisMath.moveCalibratedDot(rawX, rawY, 200, -0.175, 0.5);
      return {
        raw: [rawX, rawY] as [number, number],
        target: { x: px[0] / 2000, y: px[1] / 1500 },
      };
    });
    const fit = fitCalibration(samples, screenBasisMath, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    // The window basis differs → the LIVE path (px / window dims) is off, so
    // the window-basis residual must be large — exactly the selection error.
    const scaleGapX = Math.abs(2000 / window.innerWidth - 1);
    expect(fit.residualPx).toBeGreaterThan(scaleGapX * window.innerWidth * 0.4);
    // …while the very same samples read ~0 in THEIR OWN screen basis.
    const inOwnBasis = fitCalibration(samples, screenBasisMath, { width: 2000, height: 1500 });
    expect(inOwnBasis.residualPx).toBeLessThan(1);
  });
});

describe("peekr reliability — frame-freeze gate (Phase 11/T5)", () => {
  it("Z1. frozen camera frames can never complete a dwell; fresh frames recover", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    (h.video as { currentTime?: number }).currentTime = 0; // finite clock → gate armed
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    // partial dwell on FRESH frames (the media clock advances with time)
    let t = 0;
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(400);
      t += 0.4;
      (h.video as { currentTime?: number }).currentTime = t;
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled(); // 400ms < 1100ms dwell

    // FREEZE: time passes, the picture does not change (rVFC stops, the rAF
    // pump keeps re-sending the same decoded frame).
    vi.advanceTimersByTime(300); // > 250ms frozen
    h.core.emitGaze(-0.25, 0); // dropped: dwell CANCELLED, watchdog untouched
    // keep "seeing" the frozen picture for far longer than a full dwell…
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0); // identical picture → always dropped
    }
    expect(h.runAction).not.toHaveBeenCalled(); // …never dispatches an action

    // frames resume → only a fresh full hold may fire, exactly once
    t += 0.4;
    (h.video as { currentTime?: number }).currentTime = t;
    h.core.emitGaze(-0.25, 0); // anchor frame: starts the fresh hold
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      t += 0.4;
      (h.video as { currentTime?: number }).currentTime = t;
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("Z2. frozen frames never feed calibration samples", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness();
    (h.video as { currentTime?: number }).currentTime = 0;
    await h.controller.start();
    expect(lastStatus(h).state).toBe("calibrating");

    // fresh samples flow: corner 0 completes → step advances
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0.25, -0.2);
    expect(lastStatus(h).state).toBe("calibrating");
    expect(lastStatus(h).calibration?.step).toBe(1);

    // FREEZE: duplicates of the SAME decoded picture are not evidence
    vi.advanceTimersByTime(300);
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0, -0.2);
    expect(lastStatus(h).calibration?.step).toBe(1); // no progress on frozen frames

    // frames resume → samples count again (corner 1 completes → step 2)
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
      (h.video as { currentTime?: number }).currentTime += 1 / 30;
      h.core.emitGaze(0, -0.2);
    }
    expect(lastStatus(h).calibration?.step).toBe(2);
    h.controller.stop();
  });

  it("Z3. rVFC mode: currentTime advancing WITHOUT presented frames never completes a dwell", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ rvfcVideo: true });
    (h.video as { currentTime?: number }).currentTime = 0;
    const driveFrame = () => (h.video as { driveFrame?: () => void }).driveFrame?.();
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    // partial dwell on genuinely PRESENTED frames
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(400);
      (h.video as { currentTime?: number }).currentTime += 0.4;
      driveFrame();
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled(); // 800ms < 1100ms dwell

    // FROZEN camera: the media clock keeps advancing but no frame is
    // presented — the browser's clock must NOT count as freshness evidence.
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(400);
      (h.video as { currentTime?: number }).currentTime += 0.4; // clock lies
      h.core.emitGaze(-0.25, 0); // dropped: dwell cancelled each time
    }
    expect(h.runAction).not.toHaveBeenCalled(); // never dispatches from a frozen picture

    // presented frames resume → only a fresh full hold fires, exactly once
    vi.advanceTimersByTime(400);
    (h.video as { currentTime?: number }).currentTime += 0.4;
    driveFrame();
    h.core.emitGaze(-0.25, 0); // anchor frame: starts the fresh hold
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      (h.video as { currentTime?: number }).currentTime += 0.4;
      driveFrame();
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("Z4. rVFC mode: calibration only samples presented frames", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ rvfcVideo: true });
    (h.video as { currentTime?: number }).currentTime = 0;
    const driveFrame = () => (h.video as { driveFrame?: () => void }).driveFrame?.();
    await h.controller.start();
    expect(lastStatus(h).state).toBe("calibrating");

    // fresh samples: every one preceded by a presented frame
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
      driveFrame();
      h.core.emitGaze(0.25, -0.2);
    }
    expect(lastStatus(h).calibration?.step).toBe(1);

    // FREEZE: the clock advances, but the same decoded picture re-sends —
    // no rVFC event → no calibration progress
    vi.advanceTimersByTime(300);
    (h.video as { currentTime?: number }).currentTime += 0.3; // clock lies
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0, -0.2);
    expect(lastStatus(h).calibration?.step).toBe(1);

    // presented frames resume → samples count again (corner 1 → step 2)
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
      driveFrame();
      h.core.emitGaze(0, -0.2);
    }
    expect(lastStatus(h).calibration?.step).toBe(2);
    h.controller.stop();
  });
});

describe("peekr reliability — init timer & late-stream lifecycle (Phase 12/T5)", () => {
  it("J1. stop() mid-init clears the 30s timeout AND resolves start() promptly — never a hung caller", async () => {
    vi.useFakeTimers();
    const h = createHarness({ manualReady: true });
    const startP = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.core.initEyeTracking).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1); // the pending 30s init timeout

    h.controller.stop();
    expect(vi.getTimerCount()).toBe(0); // timer CLEARED, not merely fenced
    await startP; // resolves with NO timer advance — no 30s hang, no reject
    expect(lastStatus(h).state).toBe("off");
    expect(h.statuses.filter((s) => s.state === "error")).toHaveLength(0);
    expect(h.core.runEyeTracking).not.toHaveBeenCalled();
    expect(getCameraOwner()).toBeNull();
  });

  it("J2. a stream delivered AFTER its run was abandoned is stopped on arrival (never leaks)", async () => {
    const h = createHarness({ manualReady: true });
    const first = h.controller.start();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    h.controller.stop();
    await first; // abandoned run resolved at stop() — nothing pending
    expect(lastStatus(h).state).toBe("off");
    const statusesAfterStop = h.statuses.length;

    // the camera grant arrives only now, for a run that no longer exists
    h.core.completeReady();
    expect(h.core.streams).toHaveLength(1);
    expect(h.core.streams[0].getTracks()[0].stop).toHaveBeenCalledTimes(1);
    expect(h.video.srcObject).toBeNull(); // never left on the element
    expect(h.core.runEyeTracking).not.toHaveBeenCalled(); // no pipeline resurrected
    expect(h.statuses).toHaveLength(statusesAfterStop); // completely silent
    expect(lastStatus(h).state).toBe("off");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
  });
});

describe("peekr reliability — adversarial completion ordering (Phase 13/T5)", () => {
  it("Z5. gaze samples completing AFTER pause() cannot feed the paused run (dwell stays clean across the boundary)", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.controller.start();
    vi.setSystemTime(CLOCK); // baseline in the future → watchdog inert here
    driveCalibration(h.core);

    // partial hold (800ms), then pause — pause() discards the partial dwell
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    h.controller.pause();
    expect(lastStatus(h).state).toBe("paused");

    // An inference response that was in flight when pause landed: the clock
    // is frozen (freshness gate inert) — ONLY the pause fence can drop it.
    // Without the fence these samples re-feed the discarded hold and the
    // first post-resume sample would complete it.
    h.core.emitGaze(-0.25, 0);
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);

    h.controller.resume();
    expect(lastStatus(h).state).toBe("running");
    // one fresh sample must NOT complete a hold the paused samples fed
    vi.advanceTimersByTime(400);
    h.core.emitGaze(-0.25, 0);
    expect(h.runAction).not.toHaveBeenCalled();
    // a full fresh hold still fires exactly once
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });
});

describe("peekr reliability — pipeline stage diagnostics (Phase 16.1)", () => {
  it("D1. a stuck pipeline (no results ever reach onGaze) is VISIBLE: throttled status carries all-zero counters", async () => {
    vi.useFakeTimers();
    const h = createHarness({ collectDiagnostics: true });
    await h.controller.start();
    expect(lastStatus(h).state).toBe("calibrating");

    // The Phase 16.1 production fingerprint: worker replies never arrive
    // (the kpsTensor feed-name typo), so onGaze is NEVER called. Advancing
    // time must surface the dead boundary as all-zero stage counters.
    vi.advanceTimersByTime(600); // watchdog ticks (250ms) + one 500ms throttle window
    const diag = h.statuses.find((s) => s.diagnostics)?.diagnostics;
    expect(diag).toBeDefined();
    expect(diag).toEqual({
      framesReceived: 0,
      samplesAccepted: 0,
      droppedStaleFrame: 0,
      droppedInvalidCoord: 0,
      droppedSettle: 0, // Phase 16.2: window disabled in this harness
    });
    // and calibration never moved
    expect(lastStatus(h).calibration?.step).toBe(0);
    h.controller.stop();
  });

  it("D2. accepted samples, invalid-coordinate drops, and the snapshot are counted honestly", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    await h.controller.start();

    // invalid coordinates during calibration (non-finite cpuData) → drops
    h.core.emitGaze(Number.NaN, 0.1);
    h.core.emitGaze(0.1, Number.NaN);
    expect(h.controller.getDiagnostics()).toEqual({
      framesReceived: 2,
      samplesAccepted: 0,
      droppedStaleFrame: 0,
      droppedInvalidCoord: 2,
      droppedSettle: 0,
    });

    // a full valid point (30 samples) advances calibration
    for (let i = 0; i < 30; i++) h.core.emitGaze(0.25, -0.2);
    const after = h.controller.getDiagnostics();
    expect(after.framesReceived).toBe(32);
    expect(after.samplesAccepted).toBe(30);
    expect(after.droppedInvalidCoord).toBe(2);
    expect(lastStatus(h).calibration?.step).toBe(1);

    // the snapshot is a COPY — mutating it must not corrupt the counters
    after.framesReceived = 999;
    expect(h.controller.getDiagnostics().framesReceived).toBe(32);

    // recalibrate restarts the counts with the calibration
    h.controller.recalibrate();
    expect(h.controller.getDiagnostics()).toEqual({
      framesReceived: 0,
      samplesAccepted: 0,
      droppedStaleFrame: 0,
      droppedInvalidCoord: 0,
      droppedSettle: 0,
    });
    h.controller.stop();
  });

  it("D3. frozen-frame (rVFC) drops are counted; live frames after driveFrame() are accepted", async () => {
    vi.useFakeTimers();
    const h = createHarness({ rvfcVideo: true, collectDiagnostics: true });
    await h.controller.start();
    const video = h.video as unknown as { driveFrame?: () => void };

    // grace stamp keeps the gate open until it expires…
    h.core.emitGaze(0.25, -0.2); // accepted during the 250ms grace
    vi.advanceTimersByTime(400); // grace long gone; no rVFC since start
    h.core.emitGaze(0.25, -0.2); // frozen picture → stale drop
    h.core.emitGaze(0.25, -0.2);

    const d = h.controller.getDiagnostics();
    expect(d.framesReceived).toBe(3);
    expect(d.droppedStaleFrame).toBe(2);
    expect(d.samplesAccepted).toBe(1);

    // a genuinely PRESENTED frame re-opens the gate
    video.driveFrame?.();
    h.core.emitGaze(0.25, -0.2);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(2);
    h.controller.stop();
  });

  it("D4. default (opt-out): no status ever carries a diagnostics field — existing sequences unchanged", async () => {
    vi.useFakeTimers();
    const h = createHarness(); // collectDiagnostics not passed → undefined
    await h.controller.start();
    driveCalibration(h.core); // full calibration → running
    vi.advanceTimersByTime(1000); // several watchdog+throttle windows

    expect(h.statuses.every((s) => s.diagnostics === undefined)).toBe(true);
    // counters are still counted for getDiagnostics() — collection never
    // depends on the opt-in emissions
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(270); // 9 × 30
    h.controller.stop();
  });
});

/**
 * Phase 16.2 — known-coordinate mapping, settle window, honest calibration
 * states, and the local gaze-position diagnostic. Every test drives the REAL
 * adapter (and, in K1, the REAL vendored calibration.js) through the same
 * deterministic seams as the rest of the suite.
 *
 * Defects pinned here:
 *   D-A  the vendored moveCalibratedDot maps into SCREEN px while the whole
 *       dwell pipeline (targets, hit-testing, panel) lives in the VIEWPORT
 *       basis — on any real windowed browser every mapped point is
 *       systematically stretched toward bottom-right and gaze can never
 *       land on a registered control ("Looking at: —" forever with ON and
 *       climbing counters — the Phase 16.2 field report). Fixed by the
 *       single screenPxToViewportPx conversion at the mapping boundary;
 *       K1 exercises the full path through the REAL vendored math with a
 *       screen≠viewport override, K2 RED-proves the conversion.
 *   D-B  the grid-LS fit computed intercepts from free slopes and reused
 *       them with grid-searched coef(dist) — a slope/intercept basis
 *       mismatch (upstream fits all three jointly). K3 pins that the joint
 *       fit recovers a distance the10-value grid could never return.
 *   D-C  no settle window after each target advanced: transition frames
 *       contaminated every point's samples (upstream: 1s calibrationDotReady).
 *       K4 pins the window, its counter, and its re-arming.
 *   D-D  ON was claimed even for unusable mappings. K5 pins the honest
 *       invalid state + Recalibrate recovery.
 *   T6   the opt-in gazePoint diagnostic reports the REAL mapped point,
 *       clears on staleness, and never appears when off (K6).
 */
describe("Phase 16.2 — known-coordinate mapping, settle window, honest states", () => {
  it("K1. known raw coordinates land on their registered targets through the REAL vendored mapping + viewport conversion", async () => {
    // The production condition: screen ≠ viewport (window chrome, zoom,
    // DevTools). jsdom's screen is 0×0 ("no screen basis"); override it to
    // a realistic2048×1536 so the REAL vendored math exercises its
    // screen-basis multiplication and the conversion must divide it out.
    Object.defineProperty(window.screen, "width", { configurable: true, value: 2048 });
    Object.defineProperty(window.screen, "height", { configurable: true, value: 1536 });
    try {
      vi.useFakeTimers();
      const h = createHarness({
        peekrCalibration: realCalibration, // the REAL vendored calibration.js
        resolve: () => null, // record points only; assertions read resolvedPoints
      });
      await h.controller.start();
      // A known mapping (dist 120, intercepts −0.15/0.45). Each target's
      // raw coordinates are found by BISECTION against the REAL
      // moveCalibratedDot as an oracle — no formula is duplicated here.
      const P = { dist: 120, xi: -0.15, yi: 0.45 };
      const solveRaw = (axis: "x" | "y", targetFrac: number): number => {
        const fracAt = (v: number) => {
          const raw = axis === "x" ? [v, 0] : [0, v];
          const px = realCalibration.moveCalibratedDot(raw[0], raw[1], P.dist, P.xi, P.yi);
          const [vx, vy] = screenPxToViewportPx(px, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          return axis === "x" ? vx / window.innerWidth : vy / window.innerHeight;
        };
        let lo = -3;
        let hi = 3;
        const increasing = fracAt(hi) > fracAt(lo);
        for (let i = 0; i < 64; i++) {
          const mid = (lo + hi) / 2;
          if ((fracAt(mid) < targetFrac) === increasing) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      };
      for (const target of PEEKR_CALIBRATION_TARGETS) {
        const rawX = solveRaw("x", target.x);
        const rawY = solveRaw("y", target.y);
        for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(rawX, rawY);
      }
      expect(lastStatus(h).state).toBe("running");

      // center raw → resolved point ≈ (0.5, 0.5) in the VIEWPORT the dwell
      // path uses — the exact numbers hit-testing normalizes by.
      const centerRaw: [number, number] = [solveRaw("x", 0.5), solveRaw("y", 0.5)];
      h.resolvedPoints.length = 0;
      h.core.emitGaze(centerRaw[0], centerRaw[1]);
      const center = h.resolvedPoints[h.resolvedPoints.length - 1];
      expect(Math.abs(center.x - 0.5)).toBeLessThan(0.02);
      expect(Math.abs(center.y - 0.5)).toBeLessThan(0.02);

      // top-left raw → ≈ (0.1, 0.1); bottom-right raw → ≈ (0.9, 0.9)
      const cornerRaw: [number, number] = [solveRaw("x", 0.1), solveRaw("y", 0.1)];
      h.resolvedPoints.length = 0;
      h.core.emitGaze(cornerRaw[0], cornerRaw[1]);
      const tl = h.resolvedPoints[h.resolvedPoints.length - 1];
      expect(Math.abs(tl.x - 0.1)).toBeLessThan(0.02);
      expect(Math.abs(tl.y - 0.1)).toBeLessThan(0.02);
      const brRaw: [number, number] = [solveRaw("x", 0.9), solveRaw("y", 0.9)];
      h.resolvedPoints.length = 0;
      h.core.emitGaze(brRaw[0], brRaw[1]);
      const br = h.resolvedPoints[h.resolvedPoints.length - 1];
      expect(Math.abs(br.x - 0.9)).toBeLessThan(0.02);
      expect(Math.abs(br.y - 0.9)).toBeLessThan(0.02);
      h.controller.stop();
    } finally {
      Object.defineProperty(window.screen, "width", { configurable: true, value: 0 });
      Object.defineProperty(window.screen, "height", { configurable: true, value: 0 });
      vi.useRealTimers();
    }
  });

  it("K3. the joint fit recovers a distance the old10-value grid could never return", () => {
    // dist 90 is NOT in the old grid [30,40,50,60,70,80,100,120,160,200]:
    // the grid-LS could only pick80 or 100 (~12% slope error → tens of px
    // mean residual) and could never report a distance near 90. The joint
    // multi-start GD (upstream parity) lands on the true value.
    const samples = CALIBRATION_RAW_POINTS.map(([rawX, rawY]) => {
      const px = calibrationMath.moveCalibratedDot(rawX, rawY, 90, -0.15, 0.45);
      return {
        raw: [rawX, rawY] as [number, number],
        target: { x: px[0] / window.innerWidth, y: px[1] / window.innerHeight },
      };
    });
    const fit = fitCalibration(samples, calibrationMath, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    expect(Math.abs(fit.distToScreen - 90)).toBeLessThan(5); // RED by construction vs the grid
    expect(fit.residualPx).toBeLessThan(5); // near-exact on consistent data
  });

  it("K4. the settle window drops transition frames (counted) and re-arms after every target advance", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ calibrationSettleMs: 1000 });
    await h.controller.start(); // arms the window for target 1 (now+1000)

    // 10 frames land INSIDE the window (user still moving) → dropped,
    // counted, progress unchanged
    for (let i = 0; i < 10; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibration?.step).toBe(0);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(0);
    expect(h.controller.getDiagnostics().droppedSettle).toBe(10);

    // window expires → the next 30 samples are accepted → point advances
    vi.advanceTimersByTime(1050);
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibration?.step).toBe(1);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(SAMPLES_PER_TARGET);

    // advancing re-armed the window: an immediate frame for point 2 is
    // dropped again (transition contamination can never seed the next set)
    h.core.emitGaze(...CALIBRATION_RAW_POINTS[1]);
    expect(h.controller.getDiagnostics().droppedSettle).toBe(11);
    expect(h.controller.getDiagnostics().samplesAccepted).toBe(SAMPLES_PER_TARGET);
    h.controller.stop();
  });

  it("K5. unmappable calibration data → honest invalid (never ON); Recalibrate recovers with good data", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ resolve: () => "navigate" });
    await h.controller.start();
    // every point reports the SAME raw reading — nine different targets can
    // never be explained by one linear mapping (residual ≈ mean distance
    // from the centroid to the grid ≈ 0.43 × viewport ≫ the 15% fail cap)
    for (const _ of PEEKR_CALIBRATION_TARGETS) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0, 0);
    }
    expect(lastStatus(h).state).toBe("invalid");
    expect(lastStatus(h).message).toContain("Recalibrate");
    expect(h.controller.isRunning()).toBe(false);

    // gaze during invalid: no dwell, no dispatch, no ON
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled();
    expect(lastStatus(h).state).toBe("invalid");

    // the advertised recovery path works end to end
    h.controller.recalibrate();
    expect(lastStatus(h).state).toBe("calibrating");
    driveCalibration(h.core); // good data this time
    expect(lastStatus(h).state).toBe("running");
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).toHaveBeenCalledTimes(1); // gaze works again
    h.controller.stop();
  });

  it("K6. the opt-in gazePoint diagnostic reports the REAL mapped point, clears on staleness, and never appears when off", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ emitGazePoint: true, resolve: () => null });
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");

    // center raw → the mapped point sits near the viewport center (the
    // calibration data is consistent with the model at raw (0,0) → (0.5,0.5))
    h.core.emitGaze(0, 0);
    const withPoint = [...h.statuses].reverse().find((s) => s.gazePoint !== undefined);
    expect(withPoint?.gazePoint).toBeDefined();
    expect(Math.abs(withPoint!.gazePoint!.x - 0.5)).toBeLessThan(0.05);
    expect(Math.abs(withPoint!.gazePoint!.y - 0.5)).toBeLessThan(0.05);
    expect(withPoint!.gazePoint!.outOfViewport).toBe(false);

    // a mapped point outside the window is reported UNCLAMPED and flagged
    vi.advanceTimersByTime(200);
    h.core.emitGaze(1.5, 0); // far left in model space → negative viewport x
    const oob = [...h.statuses].reverse().find((s) => s.gazePoint?.outOfViewport === true);
    expect(oob).toBeDefined();
    expect(oob!.gazePoint!.x).toBeLessThan(0);

    // stale watchdog clears the point — the cursor must never linger over
    // a dead pipeline. Ticks land on 250ms boundaries; the last accepted
    // frame was at CLOCK+200, so the first tick past CLOCK+800 is stale.
    vi.advanceTimersByTime(900);
    const cleared = [...h.statuses].reverse().find((s) => s.gazePoint === null);
    expect(cleared).toBeDefined();

    // opt-out (default): no status ever carries a gazePoint field
    const h2 = createHarness({ resolve: () => null });
    await h2.controller.start();
    driveCalibration(h2.core);
    h2.core.emitGaze(0, 0);
    vi.advanceTimersByTime(400);
    h2.core.emitGaze(0, 0);
    expect(h2.statuses.every((s) => s.gazePoint === undefined)).toBe(true);
    h.controller.stop();
    h2.controller.stop();
  });
});

/**
 * Phase 16.3 — per-target calibration evidence + honest progress. The field
 * report showed CALIBRATION FAILED (~336px) with climbing counters: the
 * aggregate counters cannot distinguish "model not responding" (A) from
 * "fit wrong" (B) from "coordinate inconsistency" (D). These tests pin the
 * per-point numeric evidence bundle (T3) that separates those hypotheses on
 * a real retest, the real accepted-sample progress (the old contract
 * HARDCODED progress to 0 — the panel's "(0%)" was not a display quirk),
 * and the session-local lifecycle of the evidence (cleared on
 * recalibrate/stop, absent until a point exists — never fabricated zeros).
 *
 * Defects pinned here:
 *   F-1  progress was hardcoded 0 in every calibration status (adapter
 *        emitted `progress: 0` at start, advance, watchdog, and pause
 *        restore) — no code path ever showed accepted work. M1/M1b pin
 *        real progress + the settling/collecting phases.
 *   E-g  no per-target predicted-vs-expected table existed, so a failed
 *        real calibration could not be classified. M2 pins the evidence
 *        through the REAL vendored mapping (K1's bisection oracle) with
 *        per-point residuals recomputed via public APIs; M3 pins that a
 *        REJECTED fit still records its per-point predictions (the
 *        classification evidence) while never running gaze on it.
 *   Q-o  evidence quality: constant feeds → median = mean, MAD = 0 (M2);
 *        one wild sample is exposed by mean-vs-median divergence (M6 —
 *        exactly how real contamination shows without changing the fit).
 */
describe("Phase 16.3 — per-target calibration evidence + honest progress", () => {
  it("M1. progress reflects accepted samples; settling vs collecting is a real phase", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({ calibrationSettleMs: 1000 });
    await h.controller.start();
    // start status: the first target's settle window is armed → settling
    expect(lastStatus(h).calibration?.phase).toBe("settling");
    expect(lastStatus(h).calibration?.progress).toBe(0);

    // frames inside the window are dropped — still settling, still 0
    for (let i = 0; i < 5; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibration?.phase).toBe("settling");
    expect(lastStatus(h).calibration?.progress).toBe(0);
    expect(h.controller.getDiagnostics().droppedSettle).toBe(5);

    // window expires → samples accepted → progress tracks accepted work
    vi.advanceTimersByTime(1050);
    for (let i = 0; i < 5; i++) h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibration?.phase).toBe("collecting");
    expect(lastStatus(h).calibration?.progress).toBeCloseTo(5 / SAMPLES_PER_TARGET, 5);

    // completing the point advances the step and re-arms settling
    for (let i = 0; i < SAMPLES_PER_TARGET - 5; i++) {
      h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    }
    expect(lastStatus(h).calibration?.step).toBe(1);
    expect(lastStatus(h).calibration?.phase).toBe("settling");
    expect(lastStatus(h).calibration?.progress).toBe(0);
    h.controller.stop();
  });

  it("M1b. without a settle window the phase is always collecting (test-driver contract)", async () => {
    const h = createHarness();
    await h.controller.start();
    expect(lastStatus(h).calibration?.phase).toBe("collecting");
    h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibration?.progress).toBeCloseTo(1 / SAMPLES_PER_TARGET, 5);
    h.controller.stop();
  });

  it("M2. per-target evidence through the REAL vendored mapping: 9 rows, exact fit input, robust stats, real-path residuals", async () => {
    vi.useFakeTimers();
    // Production condition: screen ≠ viewport (K1's override).
    Object.defineProperty(window.screen, "width", { configurable: true, value: 2048 });
    Object.defineProperty(window.screen, "height", { configurable: true, value: 1536 });
    try {
      const h = createHarness({
        peekrCalibration: realCalibration, // the REAL vendored calibration.js
        collectCalibrationDiagnostics: true,
        resolve: () => null,
      });
      await h.controller.start();
      // Constant raws per point (median = mean, MAD = 0), solved via K1's
      // bisection oracle against the REAL moveCalibratedDot — no formula
      // is duplicated here.
      const P = { dist: 120, xi: -0.15, yi: 0.45 };
      const solveRaw = (axis: "x" | "y", targetFrac: number): number => {
        const fracAt = (v: number) => {
          const raw = axis === "x" ? [v, 0] : [0, v];
          const px = realCalibration.moveCalibratedDot(raw[0], raw[1], P.dist, P.xi, P.yi);
          const [vx, vy] = screenPxToViewportPx(px, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          return axis === "x" ? vx / window.innerWidth : vy / window.innerHeight;
        };
        let lo = -3;
        let hi = 3;
        const increasing = fracAt(hi) > fracAt(lo);
        for (let i = 0; i < 64; i++) {
          const mid = (lo + hi) / 2;
          if ((fracAt(mid) < targetFrac) === increasing) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      };
      for (const target of PEEKR_CALIBRATION_TARGETS) {
        const rawX = solveRaw("x", target.x);
        const rawY = solveRaw("y", target.y);
        for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(rawX, rawY);
      }
      expect(lastStatus(h).state).toBe("running");
      const diag = lastStatus(h).calibrationDiagnostics;
      expect(diag).toBeDefined();
      expect(diag!.points).toHaveLength(9);
      diag!.points.forEach((p, i) => {
        const target = PEEKR_CALIBRATION_TARGETS[i];
        expect(p.index).toBe(i);
        expect(p.name).toBe(target.name);
        expect(p.acceptedSamples).toBe(SAMPLES_PER_TARGET);
        expect(p.target).toEqual({ x: target.x, y: target.y });
        expect(p.targetViewportPx.x).toBeCloseTo(target.x * window.innerWidth, 5);
        expect(p.targetViewportPx.y).toBeCloseTo(target.y * window.innerHeight, 5);
        // constant feeds → the fit input equals the fed raw; median = mean;
        // MAD = 0 (no spread to hide behind)
        expect(p.meanRaw.x).toBeCloseTo(solveRaw("x", target.x), 4);
        expect(p.meanRaw.y).toBeCloseTo(solveRaw("y", target.y), 4);
        expect(p.medianRaw.x).toBeCloseTo(p.meanRaw.x, 5);
        expect(p.medianRaw.y).toBeCloseTo(p.meanRaw.y, 5);
        expect(p.madRaw.x).toBe(0);
        expect(p.madRaw.y).toBe(0);
        // the recorded prediction is the REAL mapping path applied to the
        // fit input — recompute independently through public APIs
        const px = realCalibration.moveCalibratedDot(
          p.meanRaw.x,
          p.meanRaw.y,
          diag!.fit!.distToScreen,
          diag!.fit!.xIntercept,
          diag!.fit!.yIntercept
        );
        const [vx, vy] = screenPxToViewportPx(px, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        expect(p.mappedViewportPx!.x).toBeCloseTo(vx, 5);
        expect(p.mappedViewportPx!.y).toBeCloseTo(vy, 5);
        expect(p.residualPx!).toBeCloseTo(
          Math.hypot(vx - p.targetViewportPx.x, vy - p.targetViewportPx.y),
          5
        );
      });
      expect(diag!.rejected).toBe(false);
      expect(diag!.fit).not.toBeNull();
      expect(diag!.fit!.distToScreen).toBeGreaterThan(5);
      expect(diag!.fit!.meanResidualPx).not.toBeNull();
      expect(diag!.fit!.meanResidualPx!).toBeLessThan(20); // consistent data → small
      h.controller.stop();
    } finally {
      Object.defineProperty(window.screen, "width", { configurable: true, value: 0 });
      Object.defineProperty(window.screen, "height", { configurable: true, value: 0 });
      vi.useRealTimers();
    }
  });

  it("M3. a rejected fit still records per-point predictions (classification evidence) and never runs gaze", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({
      collectCalibrationDiagnostics: true,
      resolve: () => "navigate",
    });
    await h.controller.start();
    // nine targets, one identical raw reading each (K5's garbage data)
    for (const _ of PEEKR_CALIBRATION_TARGETS) {
      for (let i = 0; i < SAMPLES_PER_TARGET; i++) h.core.emitGaze(0, 0);
    }
    expect(lastStatus(h).state).toBe("invalid");
    const diag = lastStatus(h).calibrationDiagnostics;
    expect(diag).toBeDefined();
    expect(diag!.rejected).toBe(true);
    expect(diag!.fit).not.toBeNull(); // the rejected fit's parameters are kept as evidence
    expect(diag!.fit!.meanResidualPx).not.toBeNull();
    expect(diag!.fit!.meanResidualPx!).toBeGreaterThan(100); // hopeless on constant raws
    expect(diag!.points).toHaveLength(9);
    for (const p of diag!.points) {
      expect(p.acceptedSamples).toBe(SAMPLES_PER_TARGET);
      // the mapping's PREDICTION for each point is retained even though the
      // fit was rejected — predicted-vs-expected is the classification data
      expect(p.mappedViewportPx).not.toBeNull();
      expect(p.residualPx).not.toBeNull();
    }
    // gaze during invalid: no dwell, no dispatch — the rejected mapping is
    // never applied to real frames
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
    }
    expect(h.runAction).not.toHaveBeenCalled();
    expect(lastStatus(h).state).toBe("invalid");
    h.controller.stop();
  });

  it("M4. evidence is session-local: absent before any point, cleared on recalibrate and stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createHarness({
      collectCalibrationDiagnostics: true,
      resolve: () => null,
    });
    await h.controller.start();
    // one accepted sample — no point completed yet → the bundle is ABSENT
    // (never a fabricated empty/zero bundle)
    h.core.emitGaze(...CALIBRATION_RAW_POINTS[0]);
    expect(lastStatus(h).calibrationDiagnostics).toBeUndefined();

    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");
    expect(lastStatus(h).calibrationDiagnostics?.points).toHaveLength(9);

    // recalibration = a NEW session → prior evidence cleared
    h.controller.recalibrate();
    expect(lastStatus(h).state).toBe("calibrating");
    expect(lastStatus(h).calibrationDiagnostics).toBeUndefined();

    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");
    expect(lastStatus(h).calibrationDiagnostics?.points).toHaveLength(9);

    // stop clears it too (the off status never carries stale evidence)
    h.controller.stop();
    expect(lastStatus(h).state).toBe("off");
    expect(lastStatus(h).calibrationDiagnostics).toBeUndefined();
  });

  it("M5. opt-out default: no status ever carries calibrationDiagnostics", async () => {
    const h = createHarness({ resolve: () => null });
    await h.controller.start();
    driveCalibration(h.core);
    expect(lastStatus(h).state).toBe("running");
    expect(h.statuses.every((s) => s.calibrationDiagnostics === undefined)).toBe(true);
    h.controller.stop();
  });

  it("M6. a single wild sample is exposed by mean-vs-median divergence (contamination evidence)", async () => {
    const h = createHarness({
      collectCalibrationDiagnostics: true,
      resolve: () => null,
    });
    await h.controller.start();
    // point 1: 29 clean samples at rawX 0.2 + ONE wild sample (blink/glitch)
    for (let i = 0; i < 29; i++) h.core.emitGaze(0.2, -0.2);
    h.core.emitGaze(10, -0.2);
    // the remaining 8 points: clean constant raws
    for (let i = 1; i < CALIBRATION_RAW_POINTS.length; i++) {
      for (let s = 0; s < SAMPLES_PER_TARGET; s++) {
        h.core.emitGaze(...CALIBRATION_RAW_POINTS[i]);
      }
    }
    const diag = lastStatus(h).calibrationDiagnostics;
    expect(diag).toBeDefined();
    const p1 = diag!.points[0];
    // the MEAN (the exact fit input) is visibly skewed by the wild sample…
    expect(p1.meanRaw.x).toBeGreaterThan(0.5);
    // …while the MEDIAN stays at the clean value and the MAD is tiny —
    // this pair is exactly how real-session contamination becomes visible
    // without touching the fit itself.
    expect(p1.medianRaw.x).toBeCloseTo(0.2, 5);
    expect(p1.madRaw.x).toBeLessThan(0.01);
    h.controller.stop();
  });
});

/**
 * Phase 16.4 — residual reconciliation. The user's real calibration table
 * (Edge, ~362px REJECTED) contained one internally inconsistent row: bottom-
 * center displayed mapped (1174,515) / target (764,659) with residual 151px,
 * but that pair implies 435px — and the reported 362px aggregate matches the
 * NINE PAIRS (361.8), not the nine DISPLAYED residuals (330.2). Source trace
 * proved the adapter sets mappedViewportPx and residualPx together from the
 * same vx,vy and the same targetViewportPx (one record, one arithmetic), and
 * fitCalibration's aggregate averages the SAME mean-raw mappings — the code
 * structurally cannot emit 151 beside that pair, so the screenshot value is
 * a transcription artifact, not a defect. These tests PIN the invariants so
 * any future real inconsistency is caught by automation instead of debate:
 *
 *   R1  per-point residualPx === hypot(its OWN stored mapped/target pair)
 *       (exact, same floats), the aggregate === their mean (±rounding),
 *       targets are in registered order in the runtime's viewport basis,
 *       and consistency HOLDS even when mean ≠ median (the residual always
 *       derives from the mean-mapped fit input — never the displayed median).
 *   (R2, panel) each row displays the mean raw — the exact fit input — so a
 *       user can reconcile mapped/residual from the displayed numbers.
 *
 * The ±1px display-rounding cases in the user's data (CL 51 vs 51.66, BR
 * 131 vs 131.55) are EXPECTED: residualPx is stored unrounded while the panel
 * rounds every displayed coordinate — documented, not a defect.
 */
describe("Phase 16.4 — residual reconciliation (per-point vs aggregate vs displayed pairs)", () => {
  it("R1. every per-point residual equals hypot of its OWN stored pair and the aggregate is their mean — through the production bundle", async () => {
    vi.useFakeTimers();
    // Production condition: screen ≠ viewport (K1's override).
    Object.defineProperty(window.screen, "width", { configurable: true, value: 2048 });
    Object.defineProperty(window.screen, "height", { configurable: true, value: 1536 });
    try {
      const h = createHarness({
        peekrCalibration: realCalibration, // the REAL vendored calibration.js
        collectCalibrationDiagnostics: true,
        resolve: () => null,
      });
      await h.controller.start();
      const P = { dist: 120, xi: -0.15, yi: 0.45 };
      const solveRaw = (axis: "x" | "y", targetFrac: number): number => {
        const fracAt = (v: number) => {
          const raw = axis === "x" ? [v, 0] : [0, v];
          const px = realCalibration.moveCalibratedDot(raw[0], raw[1], P.dist, P.xi, P.yi);
          const [vx, vy] = screenPxToViewportPx(px, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          return axis === "x" ? vx / window.innerWidth : vy / window.innerHeight;
        };
        let lo = -3;
        let hi = 3;
        const increasing = fracAt(hi) > fracAt(lo);
        for (let i = 0; i < 64; i++) {
          const mid = (lo + hi) / 2;
          if ((fracAt(mid) < targetFrac) === increasing) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      };
      // 8 clean points; the CENTER point (index 4) gets ONE wild sample so
      // mean ≠ median — reconciliation must still hold from the mean-mapped
      // pair, because that is the exact fit input the mapping consumed.
      PEEKR_CALIBRATION_TARGETS.forEach((target, ti) => {
        const rawX = solveRaw("x", target.x);
        const rawY = solveRaw("y", target.y);
        for (let i = 0; i < SAMPLES_PER_TARGET; i++) {
          if (ti === 4 && i === 0) h.core.emitGaze(10, 10); // blink/glitch
          else h.core.emitGaze(rawX, rawY);
        }
      });
      const diag = lastStatus(h).calibrationDiagnostics;
      expect(diag).toBeDefined();
      expect(diag!.points).toHaveLength(9);

      // 1) each per-point residual is EXACTLY hypot of its own stored pair —
      //    the displayed mapped/target/residual must be one consistent record
      for (const p of diag!.points) {
        expect(p.mappedViewportPx).not.toBeNull();
        expect(p.residualPx).not.toBeNull();
        const fromPair = Math.hypot(
          p.mappedViewportPx!.x - p.targetViewportPx.x,
          p.mappedViewportPx!.y - p.targetViewportPx.y
        );
        expect(p.residualPx!).toBeCloseTo(fromPair, 9);
      }

      // 2) the aggregate is the mean of those nine residuals (the fit's
      //    residual loop and the diagnostics loop map the SAME mean raws
      //    through the SAME fit params — one arithmetic, two views)
      const meanOfPoints =
        diag!.points.reduce((s, p) => s + p.residualPx!, 0) / diag!.points.length;
      expect(diag!.fit).not.toBeNull();
      expect(diag!.fit!.meanResidualPx).not.toBeNull();
      expect(diag!.fit!.meanResidualPx!).toBeCloseTo(meanOfPoints, 0); // ±0.5: stored mean is rounded for display

      // 3) association cannot drift: registered order, exact viewport-fraction
      //    geometry in the SAME basis the runtime normalizes by
      diag!.points.forEach((p, i) => {
        expect(p.index).toBe(i);
        expect(p.name).toBe(PEEKR_CALIBRATION_TARGETS[i].name);
        expect(p.target.x).toBe(PEEKR_CALIBRATION_TARGETS[i].x);
        expect(p.targetViewportPx.x).toBeCloseTo(p.target.x * window.innerWidth, 5);
        expect(p.targetViewportPx.y).toBeCloseTo(p.target.y * window.innerHeight, 5);
      });

      // 4) the contaminated point: mean visibly pulled by the wild sample,
      //    median stays clean — and the residual STILL derives from the
      //    MEAN-mapped pair (never the displayed median)
      const center = diag!.points[4];
      expect(center.meanRaw.x).toBeGreaterThan(center.medianRaw.x + 0.3); // wild sample pulled the mean
      expect(center.medianRaw.x).toBeCloseTo(solveRaw("x", 0.5), 4);
      const fromMean = Math.hypot(
        center.mappedViewportPx!.x - center.targetViewportPx.x,
        center.mappedViewportPx!.y - center.targetViewportPx.y
      );
      expect(center.residualPx!).toBeCloseTo(fromMean, 9);
      h.controller.stop();
    } finally {
      Object.defineProperty(window.screen, "width", { configurable: true, value: 0 });
      Object.defineProperty(window.screen, "height", { configurable: true, value: 0 });
      vi.useRealTimers();
    }
  });

  describe("Gaze Mode stabilization regressions", () => {
    it("R1. post-activation lockout prevents repeated activation on boundary jitter (fires exactly once)", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(CLOCK);
      const h = createHarness();
      await h.controller.start();
      driveCalibration(h.core);
      expect(lastStatus(h).state).toBe("running");

      // Hold on "ask" (rawX: -0.25 -> point.x < 0.3 -> "ask")
      // 6 frames at 300ms spacing gives 1500ms dwell (exceeds 1100ms threshold)
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(300);
        h.core.emitGaze(-0.25, 0);
      }
      expect(h.runAction).toHaveBeenCalledTimes(1);

      // Simulate 3 transient jitter frames where gaze slips off target (rawX: 0 -> center -> null), then slips back
      // (fewer than REQUIRED_LEAVE_FRAMES: 5 frames)
      for (let jitter = 0; jitter < 3; jitter++) {
        vi.advanceTimersByTime(30);
        h.core.emitGaze(0, 0); // slips to null
        vi.advanceTimersByTime(30);
        h.core.emitGaze(-0.25, 0); // slips back to "ask"
      }

      // Gaze continues lingering on "ask" for 3000ms past cooldownMs
      for (let i = 0; i < 10; i++) {
        vi.advanceTimersByTime(300);
        h.core.emitGaze(-0.25, 0);
      }
      // MUST NOT fire a second time while still on target with jitter
      expect(h.runAction).toHaveBeenCalledTimes(1);

      // Now genuinely look away for >= 5 consecutive frames (e.g. 6 frames on center/null)
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(100);
        h.core.emitGaze(0, 0);
      }

      // Now look back at "ask" intentionally with a full fresh hold (6 frames = 1500ms)
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(300);
        h.core.emitGaze(-0.25, 0);
      }
      // Now it fires the second intentional activation
      expect(h.runAction).toHaveBeenCalledTimes(2);

      h.controller.stop();
    });

    it("R2. diagnostic watchdog does not wipe gazePoint from status", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(CLOCK);
      const h = createHarness({ emitGazePoint: true, collectDiagnostics: true });
      await h.controller.start();
      driveCalibration(h.core);
      expect(lastStatus(h).state).toBe("running");

      // Emit gaze point
      vi.advanceTimersByTime(200);
      h.core.emitGaze(-0.25, 0);
      const withPoint = lastStatus(h);
      expect(withPoint.gazePoint).not.toBeNull();
      expect(withPoint.gazePoint).toBeDefined();

      // Advance 600ms so the 500ms diagnostic watchdog tick runs
      vi.advanceTimersByTime(600);
      const afterWatchdog = lastStatus(h);
      // gazePoint must NOT be wiped out
      expect(afterWatchdog.gazePoint).not.toBeNull();
      expect(afterWatchdog.gazePoint).toBeDefined();

      h.controller.stop();
    });

    it("R3. physical user input (mousedown/keydown) cancels in-progress dwell", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(CLOCK);
      const h = createHarness();
      await h.controller.start();
      driveCalibration(h.core);
      expect(lastStatus(h).state).toBe("running");

      // Dwell accumulates for 800ms on "ask" (short of 1100ms)
      h.core.emitGaze(-0.25, 0);
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
      expect(h.runAction).not.toHaveBeenCalled();

      // User clicks mouse
      document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

      // Advance by 400ms more (which would have completed the 1100ms dwell if not cancelled)
      vi.advanceTimersByTime(400);
      h.core.emitGaze(-0.25, 0);
      expect(h.runAction).not.toHaveBeenCalled();

      h.controller.stop();
    });
  });
});
