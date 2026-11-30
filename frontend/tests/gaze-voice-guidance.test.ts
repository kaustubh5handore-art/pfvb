import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  createFacePositionEvaluator,
  type FaceBox,
} from "@/lib/control/facePositioning";
import {
  createGazeGuidanceEngine,
  formatGuidance,
  type GuidanceEvent,
} from "@/lib/control/gazeVoiceGuidance";
import {
  createPeekrGazeController,
  PEEKR_CALIBRATION_TARGETS,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
import {
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { resetCameraOwnershipForTests } from "@/lib/control/cameraOwnership";
import { clearActiveTask } from "@/lib/dora/activeTask";

/**
 * Phase 17 — voice-guided face positioning + audio-first calibration.
 *
 * Part A: the PURE face-positioning evaluator (evidence → condition; the
 *   mirrored selfie coordinate convention; stability/ready streaks).
 * Part B: the guidance ENGINE (transition dedupe/cooldowns, localization,
 *   cancel/repeat/dispose — no timers, no listeners, ever).
 * Part C: the REAL adapter driving REAL production transitions with a fake
 *   Peekr core (only camera/model replaced): per-point announcements in the
 *   actual source order, completion only after sufficient accepted data,
 *   honest fit verdicts, transition-only dwell speech, lifecycle events,
 *   and a guidance consumer that throws without breaking the pipeline.
 * Part D: privacy static scan — the new modules touch no network/disk.
 *
 * These tests mock SPEECH OUTPUT only (the engine's speak seam and the
 * browser TTS). They are deterministic unit/browser-chrome evidence — NOT
 * audible hardware evidence (see docs/GAZE_GESTURE_DEVICE_VALIDATION.md
 * P30+ for the audible retest procedure).
 */

const CLOCK = 1_000_000;
const SAMPLES_PER_TARGET = 30;

// ───────────────────────────── Part A: facePositioning ─────────────────────

describe("facePositioning evaluator (Phase 17/T3)", () => {
  const box = (x: number, y: number, width = 0.3, height = 0.35): FaceBox => ({
    x,
    y,
    width,
    height,
  });

  it("reports no-face for a null observation (test item 1)", () => {
    const ev = createFacePositionEvaluator();
    expect(ev.observe(null)).toBe("no-face");
  });

  it("treats an invalid box as no-face — invalid data never guides (item 17)", () => {
    const ev = createFacePositionEvaluator();
    expect(ev.observe({ x: Number.NaN, y: 0.5, width: 0.3, height: 0.3 })).toBe(
      "no-face"
    );
    expect(ev.observe({ x: 0.5, y: 0.5, width: 0, height: 0.3 })).toBe("no-face");
  });

  it("reports each outside-frame direction from real frame coordinates (items 2–3)", () => {
    const ev = createFacePositionEvaluator();
    expect(ev.observe(box(0.2, 0.5))).toBe("face-left"); // near left edge
    ev.reset();
    expect(ev.observe(box(0.8, 0.5))).toBe("face-right");
    ev.reset();
    expect(ev.observe(box(0.5, 0.15))).toBe("face-top"); // near top edge
    ev.reset();
    expect(ev.observe(box(0.5, 0.85))).toBe("face-bottom");
  });

  it("uses the SELFIE coordinate convention: small x = user's own left (item 4)", () => {
    // selfieMode: moving YOUR head to YOUR left decreases x. face-left means
    // "displaced to your own left" → the guidance engine says MOVE RIGHT.
    const ev = createFacePositionEvaluator();
    expect(ev.observe(box(0.05, 0.5))).toBe("face-left");
    const phrase = formatGuidance(
      { kind: "face", condition: "face-left" },
      "english"
    );
    expect(phrase?.text).toBe("Move slightly right");
    ev.reset();
    expect(ev.observe(box(0.95, 0.5))).toBe("face-right");
    expect(
      formatGuidance({ kind: "face", condition: "face-right" }, "english")?.text
    ).toBe("Move slightly left");
  });

  it("confirms a stable, centered face only after the ready streak (item 5)", () => {
    const ev = createFacePositionEvaluator({ readyStreak: 3 });
    // correctly positioned -> centered/holding until the streak completes
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.501, 0.499))).toBe("face-centered");
    expect(ev.observe(box(0.499, 0.501))).toBe("face-ready");
    // still stable → stays ready
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");
  });

  it("reports unstable for large center jitter even while centered", () => {
    const ev = createFacePositionEvaluator({ stabilityTol: 0.03 });
    expect(ev.observe(box(0.45, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.55, 0.5))).toBe("face-unstable"); // spread 0.10 > 0.03
    expect(ev.observe(box(0.5, 0.5))).toBe("face-unstable"); // streak was reset
  });

  it("reset() clears history so a restart never guides from old data (item 13)", () => {
    const ev = createFacePositionEvaluator({ readyStreak: 2 });
    ev.observe(box(0.5, 0.5));
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");
    ev.reset();
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered"); // streak rebuilt
  });

  it("picks ONE direction for diagonal displacement (never contradictory)", () => {
    const ev = createFacePositionEvaluator();
    // far left + slightly high → horizontal deviation dominates
    expect(ev.observe(box(0.1, 0.4))).toBe("face-left");
  });
});

// ─────────────────────── Part B: guidance engine + phrases ───────────────────────

describe("gaze guidance engine (Phase 17/T2/T4)", () => {
  function makeEngine(language: "english" | "hindi" = "english") {
    const speaks: Array<{ text: string; roman?: string; interrupt: boolean }> = [];
    let t = CLOCK;
    const engine = createGazeGuidanceEngine(
      {
        speak: (text, roman, interrupt) => speaks.push({ text, roman, interrupt }),
        cancelSpeech: () => speaks.push({ text: "__CANCEL__", interrupt: false }),
        now: () => t,
      },
      language
    );
    return {
      engine,
      speaks,
      advance: (ms: number) => {
        t += ms;
      },
      texts: () => speaks.map((s) => s.text),
    };
  }

  it("does NOT speak on every frame — same condition inside cooldown is suppressed (item 6)", () => {
    const h = makeEngine();
    for (let i = 0; i < 500; i++) {
      h.engine.notify({ kind: "face", condition: "no-face" });
    }
    expect(h.texts()).toEqual(["Move into camera view"]);
  });

  it("speaks again for the same condition only after the long repeat cooldown", () => {
    const h = makeEngine();
    h.engine.notify({ kind: "face", condition: "no-face" });
    h.advance(5999);
    h.engine.notify({ kind: "face", condition: "no-face" });
    expect(h.texts().length).toBe(1); // still inside 6s
    h.advance(2);
    h.engine.notify({ kind: "face", condition: "no-face" });
    expect(h.texts().length).toBe(2);
  });

  it("announces state transitions without duplicates, honoring the min gap (item 7)", () => {
    const h = makeEngine();
    h.engine.notify({ kind: "face", condition: "face-left" });
    h.advance(100);
    h.engine.notify({ kind: "face", condition: "face-left" }); // same, in gap → suppressed
    h.engine.notify({ kind: "face", condition: "no-face" }); // changed, but in 1.5s gap → suppressed
    expect(h.texts()).toEqual(["Move slightly right"]);
    h.advance(1500);
    h.engine.notify({ kind: "face", condition: "no-face" });
    expect(h.texts()).toEqual([
      "Move slightly right",
      "Move into camera view",
    ]);
  });

  it("honors the user's language: Hindi phrases + roman fallback (item 8)", () => {
    const point: GuidanceEvent = {
      kind: "point",
      index: 0,
      name: "top-left",
    };
    const en = formatGuidance(point, "english")!;
    expect(en.text).toBe(
      "Point 1 of 9. Look toward the upper-left area of the screen and hold still."
    );
    const hi = formatGuidance(point, "hindi")!;
    expect(hi.text).toContain("बिंदु 1");
    expect(hi.roman).toContain("Bindu 1");
    // face phrases localize too
    expect(
      formatGuidance({ kind: "face", condition: "face-top" }, "hindi")?.text
    ).toContain("नीचे");
    // marathi + tamil catalogs exist for every core phrase
    for (const lang of ["marathi", "tamil"] as const) {
      expect(formatGuidance(point, lang)?.text.length).toBeGreaterThan(0);
      expect(
        formatGuidance({ kind: "calibration-failed" }, lang)?.text.length
      ).toBeGreaterThan(0);
      expect(
        formatGuidance({ kind: "calibration-success", imprecise: false }, lang)
          ?.text.length
      ).toBeGreaterThan(0);
    }
  });

  it("uses the actual calibration direction words per target name", () => {
    expect(
      formatGuidance(
        { kind: "point", index: 0, name: "top-left" },
        "english"
      )?.text
    ).toContain("upper-left");
    expect(
      formatGuidance(
        { kind: "point-advance", completedIndex: 0, nextName: "top-center" },
        "english"
      )?.text
    ).toBe(
      "Point 1 complete. Now look toward the upper-center area and hold still."
    );
    expect(
      formatGuidance(
        { kind: "point-advance", completedIndex: 8, nextName: null },
        "english"
      )?.text
    ).toBe("Point 9 complete. Fitting calibration.");
  });

  it("speaks DIFFERENT success phrases for precise vs imprecise fits (item 12)", () => {
    expect(
      formatGuidance(
        { kind: "calibration-success", imprecise: false },
        "english"
      )?.text
    ).toBe("Calibration completed successfully.");
    const imprecise = formatGuidance(
      { kind: "calibration-success", imprecise: true },
      "english"
    )!;
    expect(imprecise.text).toContain("imprecise");
    expect(imprecise.text).not.toBe("Calibration completed successfully.");
    // failure is a different phrase AND interrupts (never a success claim)
    const failed = formatGuidance({ kind: "calibration-failed" }, "english")!;
    expect(failed.text).toContain("could not be completed");
    expect(failed.interrupt).toBe(true);
  });

  it("cancel() flushes speech and clears conversational state; repeat then no-ops (item 13)", () => {
    const h = makeEngine();
    h.engine.notify({ kind: "camera-started" });
    expect(h.engine.repeatLast()).toBe(true);
    h.engine.cancel();
    expect(h.texts()).toContain("__CANCEL__");
    expect(h.engine.repeatLast()).toBe(false);
    expect(h.engine.lastSpoken()).toBeNull();
    // after cancel, the SAME event speaks again (state was dropped):
    // initial + repeatLast + post-cancel re-notify = 3 utterances of the phrase
    h.engine.notify({ kind: "camera-started" });
    expect(
      h.texts().filter((t) => t.startsWith("Camera started")).length
    ).toBe(3);
  });

  it("repeatLast() re-speaks the current instruction without waiting for transitions", () => {
    const h = makeEngine();
    h.engine.notify({ kind: "face", condition: "face-bottom" });
    h.engine.notify({ kind: "face", condition: "face-bottom" }); // suppressed
    expect(h.engine.repeatLast()).toBe(true);
    expect(h.texts().filter((t) => t.includes("slightly up")).length).toBe(2);
  });

  it("dispose() is terminal — later events never speak (item 13)", () => {
    const h = makeEngine();
    h.engine.notify({ kind: "camera-started" });
    h.engine.dispose();
    const after = h.texts().length;
    h.engine.notify({ kind: "calibration-failed" });
    expect(h.texts().length).toBe(after); // nothing new (plus the dispose cancel)
    expect(h.engine.repeatLast()).toBe(false);
  });

  it("holds NO timers — 10k same-condition notifies schedule zero background work (item 14)", () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const h = makeEngine();
    for (let i = 0; i < 10_000; i++) {
      h.engine.notify({ kind: "face", condition: "no-face" });
    }
    h.engine.cancel();
    h.engine.dispose();
    // The engine itself must never schedule timers/listeners — dedupe is
    // pure timestamp arithmetic, so repeated events cannot accumulate
    // background work (item 14).
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
    setIntervalSpy.mockRestore();
    // 10k identical events → exactly ONE speak (plus cancel + dispose flushes)
    expect(h.texts()).toEqual([
      "Move into camera view",
      "__CANCEL__",
      "__CANCEL__",
    ]);
  });

  it("dwell phrases exist and distinguish success from refusal (T7)", () => {
    expect(formatGuidance({ kind: "dwell-target" }, "english")?.text).toBe(
      "Target detected. Hold your gaze to select."
    );
    expect(
      formatGuidance({ kind: "dwell-done", success: true }, "english")?.text
    ).toBe("Selection complete.");
    expect(
      formatGuidance({ kind: "dwell-done", success: false }, "english")?.text
    ).toBe("Not selected.");
  });
});

// ───────────────── Part C: REAL adapter integration (fake core) ─────────────────

type FakeTrack = { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null };
type FakeInitConfig = {
  onReady: () => void;
  onGaze: (gaze: any) => void;
  onFace?: (box: FaceBox | null) => void;
  onStream?: (stream: unknown) => void;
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
    // Mirrors the real core.js happy path: attach stream + ready IMMEDIATELY
    // (the adapter awaits only the script/module loads, then init runs).
    initEyeTracking: vi.fn((config: FakeInitConfig) => {
      gazeListeners.length = 0;
      faceListeners.length = 0;
      gazeListeners.push(config.onGaze);
      if (config.onFace) faceListeners.push(config.onFace);
      const track: FakeTrack = { stop: vi.fn(), onended: null };
      const stream = { getTracks: () => [track] };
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

function driveCalibration(
  core: ReturnType<typeof makeFakePeekrCore>,
  points = CALIBRATION_RAW_POINTS
) {
  for (const [gx, gy] of points) {
    for (let i = 0; i < SAMPLES_PER_TARGET; i++) core.emitGaze(gx, gy);
  }
}

function createGuidanceHarness(
  opts: {
    peekrCalibration?: typeof calibrationMath;
    onGuidance?: (e: GuidanceEvent) => void;
    resolve?: (p: { x: number; y: number }) => string | null;
  } = {}
) {
  const core = makeFakePeekrCore();
  const statuses: PeekrGazeStatus[] = [];
  const guidance: GuidanceEvent[] = [];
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
    onGuidance: (e) => {
      guidance.push(e);
      opts.onGuidance?.(e);
    },
    getFocusedGazeTargetId: (point) => {
      if (opts.resolve) return opts.resolve(point);
      if (point.x < 0.3) return "ask";
      if (point.x > 0.7) return "navigate";
      return null;
    },
  });
  return { core, statuses, guidance, controller, runAction };
}

async function startAndReady(h: ReturnType<typeof createGuidanceHarness>) {
  await h.controller.start();
}

describe("adapter voice-guidance integration (Phase 17/T5/T6/T7)", () => {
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

  it("announces the nine points in the ACTUAL source order (item 9)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    driveCalibration(h.core);
    const points = h.guidance.filter((e) => e.kind === "point");
    expect(points).toEqual([
      { kind: "point", index: 0, name: "top-left" },
    ]);
    const advances = h.guidance.filter((e) => e.kind === "point-advance");
    expect(advances.map((e: any) => e.nextName)).toEqual(
      PEEKR_CALIBRATION_TARGETS.slice(1).map((t) => t.name).concat([null])
    );
    expect(advances.map((e: any) => e.completedIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    h.controller.stop();
  });

  it("speaks camera-started before point 1 (T5 session opening)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    expect(h.guidance[0]).toEqual({ kind: "camera-started" });
    expect(h.guidance[1]).toEqual({ kind: "point", index: 0, name: "top-left" });
    h.controller.stop();
  });

  it("completes a point only after its required accepted samples (item 10)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    for (let i = 0; i < SAMPLES_PER_TARGET - 1; i++) h.core.emitGaze(0.25, -0.2);
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([]);
    h.core.emitGaze(0.25, -0.2); // the 30th accepted sample
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([
      { kind: "point-advance", completedIndex: 0, nextName: "top-center" },
    ]);
    h.controller.stop();
  });

  it("never announces calibration success before the real fit accepts (item 12)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    // only 8 points driven — the ninth is still missing
    driveCalibration(h.core, CALIBRATION_RAW_POINTS.slice(0, 8));
    expect(h.guidance.filter((e) => e.kind === "calibration-success")).toEqual([]);
    expect(h.guidance.filter((e) => e.kind === "calibration-failed")).toEqual([]);
    h.controller.stop();
  });

  it("a successful production fit announces success (item 12)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    driveCalibration(h.core);
    const success = h.guidance.filter((e) => e.kind === "calibration-success");
    expect(success).toEqual([{ kind: "calibration-success", imprecise: false }]);
    expect(h.statuses.at(-1)?.state).toBe("running");
    h.controller.stop();
  });

  it("a FAILED fit never announces success — honest failure phrase only (item 11)", async () => {
    // Degenerate mapping: every raw point maps to the same screen pixel →
    // residuals enormous → the production residual gate must reject.
    const brokenMath = {
      calculateCoefficients: calibrationMath.calculateCoefficients,
      moveCalibratedDot: () => [0, 0],
    };
    const h = createGuidanceHarness({ peekrCalibration: brokenMath });
    await startAndReady(h);
    driveCalibration(h.core);
    expect(h.guidance.filter((e) => e.kind === "calibration-success")).toEqual([]);
    expect(h.guidance.filter((e) => e.kind === "calibration-failed")).toEqual([
      { kind: "calibration-failed" },
    ]);
    expect(h.statuses.at(-1)?.state).toBe("invalid");
    h.controller.stop();
  });

  it("recalibrate() announces the restart and point 1 again; no stale success", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    driveCalibration(h.core);
    const before = h.guidance.length;
    h.controller.recalibrate();
    const after = h.guidance.slice(before);
    expect(after[0]).toEqual({ kind: "calibration-restarted" });
    expect(after[1]).toEqual({ kind: "point", index: 0, name: "top-left" });
    h.controller.stop();
  });

  it("stop() announces stop; later frames/face events are silent (item 13)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    driveCalibration(h.core);
    h.controller.stop();
    const atStop = h.guidance.length;
    expect(h.guidance[atStop - 1]).toEqual({ kind: "stopped" });
    h.core.emitGaze(0.25, -0.2);
    h.core.emitFace(null);
    expect(h.guidance.length).toBe(atStop); // dead session speaks nothing
  });

  it("pause() announces pause and gates further face guidance (item 13)", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    h.controller.pause();
    expect(h.guidance.at(-1)).toEqual({ kind: "paused" });
    const at = h.guidance.length;
    h.core.emitFace(null); // paused pipeline: no face events
    expect(h.guidance.length).toBe(at);
    h.controller.stop();
  });

  it("face positioning emits evidence-gated events while CALIBRATING only", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    h.core.emitFace(null);
    h.core.emitFace({ x: 0.1, y: 0.5, width: 0.3, height: 0.35 });
    const faceEvents = h.guidance.filter((e) => e.kind === "face");
    expect(faceEvents).toEqual([
      { kind: "face", condition: "no-face" },
      { kind: "face", condition: "face-left" },
    ]);
    // finish calibration → running: face events stop (dwell owns the audio)
    driveCalibration(h.core);
    const before = h.guidance.filter((e) => e.kind === "face").length;
    h.core.emitFace(null);
    expect(
      h.guidance.filter((e) => e.kind === "face").length
    ).toBe(before);
    h.controller.stop();
  });

  it("dwell speech is transition-only and success comes only after the hold (item 7)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLOCK);
    const h = createGuidanceHarness();
    await startAndReady(h);
    driveCalibration(h.core);
    expect(h.guidance.at(-1)).toEqual({ kind: "calibration-success", imprecise: false });
    // frames at the top-left raw → mapped near (0.1,0.1) → resolve → "ask"
    // 4 frames × 400ms: first→last span 1200ms ≥ the 1100ms hold.
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(400);
      h.core.emitGaze(0.25, -0.2);
    }
    const targets = h.guidance.filter((e) => e.kind === "dwell-target");
    expect(targets.length).toBe(1); // many frames, ONE announcement
    const dones = h.guidance.filter((e) => e.kind === "dwell-done");
    expect(dones).toEqual([{ kind: "dwell-done", success: true }]);
    expect(h.runAction).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("a guidance consumer that THROWS never breaks the gaze pipeline (item 15)", async () => {
    const h = createGuidanceHarness({
      onGuidance: () => {
        throw new Error("speech engine exploded");
      },
    });
    await startAndReady(h);
    driveCalibration(h.core); // every guidance emit threw — pipeline continues
    expect(h.statuses.at(-1)?.state).toBe("running"); // calibration still finished
    h.controller.stop();
  });

  it("camera loss announces the loss honestly and interrupts setup chatter", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    // the live stream sits on the video element (completeReady attached it)
    const video = h.core.initEyeTracking.mock.calls[0][0].video;
    const track = video.srcObject.getTracks()[0];
    track.readyState = "live";
    track.onended?.();
    expect(h.guidance.at(-1)).toEqual({ kind: "camera-lost" });
    expect(h.statuses.at(-1)?.state).toBe("error");
  });

  it("invalid coordinates during calibration are still dropped, never guided", async () => {
    const h = createGuidanceHarness();
    await startAndReady(h);
    for (let i = 0; i < 10; i++) h.core.emitGaze(Number.NaN, 0);
    expect(h.controller.getDiagnostics().droppedInvalidCoord).toBeGreaterThanOrEqual(10);
    // no point-advance from garbage
    expect(h.guidance.filter((e) => e.kind === "point-advance")).toEqual([]);
    h.controller.stop();
  });
});

// ───────────────────── Part D: privacy static scan (item 18) ─────────────────────

describe("Phase 17 privacy static scan", () => {
  const ROOT = join(process.cwd(), "lib", "control");
  const FILES = [
    "facePositioning.ts",
    "gazeVoiceGuidance.ts",
    "peekrGazeAdapter.ts",
    "peekr/eyetracking.js",
    "peekr/core.js",
  ];
  const FORBIDDEN =
    /\bfetch\s*\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB|WebSocket|RTCPeerConnection/;

  it("new/edited guidance modules touch no network or persistent storage (item 18)", () => {
    for (const rel of FILES) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src, `${rel} must not contain network/persistence calls`).not.toMatch(
        FORBIDDEN
      );
    }
  });

  it("guidance phrases are static catalog text — no coordinate interpolation", () => {
    const src = readFileSync(join(ROOT, "gazeVoiceGuidance.ts"), "utf8");
    // the phrase catalog must never interpolate raw numbers beyond {n} point indices
    expect(src).not.toMatch(/toFixed|Math\.round|residualPx|cpuData/);
  });
});

// ────────── Part E: Face Position Detection Accuracy, Hysteresis & Stability ──────────

describe("Face Position Detection Accuracy, Hysteresis & Stability (PART B/C)", () => {
  const box = (
    x: number,
    y: number,
    width = 0.35,
    height = 0.40,
    confidence?: number,
    isFrontal?: boolean
  ): FaceBox => ({
    x,
    y,
    width,
    height,
    confidence,
    isFrontal,
  });

  it("classifies face too far away and face too close based on bbox size", () => {
    const ev = createFacePositionEvaluator({ minFaceWidth: 0.18, maxFaceWidth: 0.60 });
    // Too far away (small width)
    expect(ev.observe(box(0.5, 0.5, 0.12, 0.16))).toBe("face-too-far");
    expect(
      formatGuidance({ kind: "face", condition: "face-too-far" }, "english")?.text
    ).toBe("Move closer");

    ev.reset();
    // Too close (large width)
    expect(ev.observe(box(0.5, 0.5, 0.70, 0.75))).toBe("face-too-close");
    expect(
      formatGuidance({ kind: "face", condition: "face-too-close" }, "english")?.text
    ).toBe("Move back slightly");
  });

  it("classifies non-frontal face orientation correctly", () => {
    const ev = createFacePositionEvaluator();
    // Explicit isFrontal: false
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.9, false))).toBe("face-not-frontal");
    expect(
      formatGuidance({ kind: "face", condition: "face-not-frontal" }, "english")?.text
    ).toBe("Keep your face straight");

    ev.reset();
    // Severe profile aspect ratio (narrow width relative to height)
    expect(ev.observe(box(0.5, 0.5, 0.19, 0.45))).toBe("face-not-frontal");
  });

  it("classifies correctly positioned face as face-centered before readyStreak", () => {
    const ev = createFacePositionEvaluator({ readyStreak: 3 });
    // First observation in center
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(
      formatGuidance({ kind: "face", condition: "face-centered" }, "english")?.text
    ).toBe("Hold still");

    // Second observation in center
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");

    // Third observation completes ready streak
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");
    expect(
      formatGuidance({ kind: "face", condition: "face-ready" }, "english")?.text
    ).toBe("Starting calibration...");
  });

  it("prevents flickering on boundary values with hysteresis", () => {
    // centerTolX = 0.10 (enter: [0.40, 0.60]), leaveTolX = 0.135 (leave: [0.365, 0.635])
    const ev = createFacePositionEvaluator({ centerTolX: 0.10, leaveTolX: 0.135, readyStreak: 2 });
    
    // User enters center
    expect(ev.observe(box(0.58, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.58, 0.5))).toBe("face-ready");

    // Face sits near boundary (e.g. x = 0.605, which is outside enterTol 0.10, but inside leaveTol 0.135)
    // Sensor noise around x = 0.605 (0.602 .. 0.608) has spread 0.028 <= 0.05.
    // Hysteresis ensures it does NOT flip to face-right!
    expect(ev.observe(box(0.605, 0.5))).toBe("face-ready");
    expect(ev.observe(box(0.608, 0.5))).toBe("face-ready");
    expect(ev.observe(box(0.602, 0.5))).toBe("face-ready");

    // Exceeding leave tolerance (e.g. 0.66) for confirmed frames transitions out
    ev.observe(box(0.66, 0.5));
    expect(ev.observe(box(0.66, 0.5))).toBe("face-right");
  });

  it("temporal smoothing ignores single-frame noise spikes when centered", () => {
    const ev = createFacePositionEvaluator({ confirmFrames: 2, readyStreak: 2 });
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");

    // Single glitch frame (e.g. tracking anomaly at x = 0.15)
    // Evaluator smooths it out and maintains current condition
    expect(ev.observe(box(0.15, 0.5))).toBe("face-ready");

    // Next frame back to center continues smoothly
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");
  });

  it("handles temporary tracking loss and recovers without reset; sustained loss resets", () => {
    const ev = createFacePositionEvaluator({ readyStreak: 2, maxTrackingLossFrames: 2 });
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");

    // Frame 1 of missing face (e.g. blink): reports face-unstable, not immediate no-face
    expect(ev.observe(null)).toBe("face-unstable");

    // Recovery on next frame
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");

    // Sustained loss (3 consecutive nulls): declares no-face
    expect(ev.observe(null)).toBe("face-unstable");
    expect(ev.observe(null)).toBe("face-unstable");
    expect(ev.observe(null)).toBe("no-face");
  });

  it("low confidence frames never claim face-centered or face-ready", () => {
    const ev = createFacePositionEvaluator({ minConfidence: 0.5 });
    // Low confidence frame (0.25 < 0.50)
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.25))).toBe("face-unstable");
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.25))).toBe("face-unstable");

    // High confidence frame allows centered/ready
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.95))).toBe("face-centered");
  });

  it("ensures visual indicator message is consistent with spoken guidance for all conditions", () => {
    const conditions: Array<{ condition: FaceCondition; text: string }> = [
      { condition: "no-face", text: "Move into camera view" },
      { condition: "face-too-far", text: "Move closer" },
      { condition: "face-too-close", text: "Move back slightly" },
      { condition: "face-left", text: "Move slightly right" },
      { condition: "face-right", text: "Move slightly left" },
      { condition: "face-top", text: "Move slightly down" },
      { condition: "face-bottom", text: "Move slightly up" },
      { condition: "face-not-frontal", text: "Keep your face straight" },
      { condition: "face-centered", text: "Hold still" },
      { condition: "face-ready", text: "Starting calibration..." },
      { condition: "face-unstable", text: "Face not detected. Reposition" },
    ];

    for (const { condition, text } of conditions) {
      const phrase = formatGuidance({ kind: "face", condition }, "english");
      expect(phrase?.text).toBe(text);
    }
  });

  it("supports all 4 languages for every face condition", () => {
    const langs: Array<"english" | "hindi" | "marathi" | "tamil"> = [
      "english",
      "hindi",
      "marathi",
      "tamil",
    ];
    const conds: FaceCondition[] = [
      "no-face",
      "face-too-far",
      "face-too-close",
      "face-left",
      "face-right",
      "face-top",
      "face-bottom",
      "face-not-frontal",
      "face-centered",
      "face-ready",
      "face-unstable",
    ];

    for (const lang of langs) {
      for (const condition of conds) {
        const phrase = formatGuidance({ kind: "face", condition }, lang);
        expect(phrase, `Language ${lang} must have phrase for ${condition}`).not.toBeNull();
        expect(phrase?.text.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("Part 6 Regression: Setup Experience, Short Guidance & Rapid Transition", () => {
  const box = (
    x: number,
    y: number,
    width = 0.35,
    height = 0.40,
    confidence = 0.95,
    isFrontal = true
  ): FaceBox => ({
    x,
    y,
    width,
    height,
    confidence,
    isFrontal,
  });

  it("provides short face-position instructions across all four languages matching requirements", () => {
    const expected = {
      english: {
        "no-face": "Move into camera view",
        "face-too-far": "Move closer",
        "face-too-close": "Move back slightly",
        "face-left": "Move slightly right",
        "face-right": "Move slightly left",
        "face-top": "Move slightly down",
        "face-bottom": "Move slightly up",
        "face-not-frontal": "Keep your face straight",
        "face-centered": "Hold still",
        "face-ready": "Starting calibration...",
        "face-unstable": "Face not detected. Reposition",
      },
      hindi: {
        "no-face": "कैमरे के सामने आएं",
        "face-too-far": "पास आएं",
        "face-too-close": "थोड़ा पीछे जाएं",
        "face-left": "थोड़ा दाएँ जाएँ",
        "face-right": "थोड़ा बाएँ जाएँ",
        "face-top": "थोड़ा नीचे आएँ",
        "face-bottom": "थोड़ा ऊपर आएँ",
        "face-not-frontal": "चेहरा सीधा रखें",
        "face-centered": "स्थिर रहें",
        "face-ready": "कैलिब्रेशन शुरू हो रहा है...",
        "face-unstable": "चेहरा नहीं दिखा। फिर से सामने आएं",
      },
      marathi: {
        "no-face": "कॅमेरासमोर या",
        "face-too-far": "जवळ या",
        "face-too-close": "थोडे मागे व्हा",
        "face-left": "थोडे उजवीकडे व्हा",
        "face-right": "थोडे डावीकडे व्हा",
        "face-top": "थोडे खाली व्हा",
        "face-bottom": "थोडे वर व्हा",
        "face-not-frontal": "चेहरा सरळ ठेवा",
        "face-centered": "शांत राहा",
        "face-ready": "कॅलिब्रेशन सुरू होत आहे...",
        "face-unstable": "चेहरा आढळला नाही. पुन्हा समोर या",
      },
      tamil: {
        "no-face": "கேமரா முன் வாருங்கள்",
        "face-too-far": "அருகில் வாருங்கள்",
        "face-too-close": "சற்று பின் செல்லுங்கள்",
        "face-left": "சற்று வலதுபுறம் நகருங்கள்",
        "face-right": "சற்று இடதுபுறம் நகருங்கள்",
        "face-top": "சற்று கீழே வாருங்கள்",
        "face-bottom": "சற்று மேலே வாருங்கள்",
        "face-not-frontal": "முகத்தை நேராக வையுங்கள்",
        "face-centered": "அசையாமல் இருங்கள்",
        "face-ready": "அளவுத்திருத்தம் தொடங்குகிறது...",
        "face-unstable": "முகம் தெரியவில்லை. மீண்டும் நிலைநிறுத்தவும்",
      },
    };

    for (const [lang, map] of Object.entries(expected)) {
      for (const [cond, txt] of Object.entries(map)) {
        const res = formatGuidance({ kind: "face", condition: cond as FaceCondition }, lang as GuidanceLanguage);
        expect(res?.text, `Lang ${lang} for ${cond}`).toBe(txt);
      }
    }
  });

  it("resets readiness streak immediately on momentary face loss or low confidence", () => {
    const ev = createFacePositionEvaluator({ readyStreak: 2 });
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");

    // Face temporarily lost
    expect(ev.observe(null)).toBe("face-unstable");

    // Face returns: readiness streak must restart from beginning (centered, not ready)
    expect(ev.observe(box(0.5, 0.5))).toBe("face-centered");
    expect(ev.observe(box(0.5, 0.5))).toBe("face-ready");

    // Low confidence resets readiness immediately
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.20))).toBe("face-unstable");
    expect(ev.observe(box(0.5, 0.5, 0.35, 0.40, 0.95))).toBe("face-centered");
  });

  it("suppresses unnecessary repeated voice instructions for the same condition", () => {
    let t = 1_000_000;
    const speaks: string[] = [];
    const engine = createGazeGuidanceEngine(
      {
        speak: (txt) => { speaks.push(txt); },
        cancelSpeech: () => {},
        now: () => t,
      },
      "english"
    );

    // Initial instruction
    engine.notify({ kind: "face", condition: "face-too-far" });
    expect(speaks).toEqual(["Move closer"]);

    // Rapid repeated events inside 6s cooldown are suppressed
    t += 500;
    engine.notify({ kind: "face", condition: "face-too-far" });
    t += 1000;
    engine.notify({ kind: "face", condition: "face-too-far" });
    expect(speaks.length).toBe(1);

    // Transition to a different condition honors min gap (1.5s)
    t += 1500; // 2.5s from last speak
    engine.notify({ kind: "face", condition: "face-centered" });
    expect(speaks).toEqual(["Move closer", "Hold still"]);

    // Repeating the same instruction later inside 6s even after a brief blip is suppressed
    t += 1600;
    engine.notify({ kind: "face", condition: "face-centered" });
    expect(speaks.length).toBe(2);
  });
});
