import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGestureController,
  type GestureControllerOptions,
  type GestureStatus,
} from "@/lib/control/gestureAdapter";
import {
  GestureEngine,
  type GestureIntent,
  type GestureLandmarks,
} from "@/lib/control/gestures";
import {
  getCameraOwner,
  resetCameraOwnershipForTests,
} from "@/lib/control/cameraOwnership";
import {
  getEnabledRemoteModalities,
  resetControlDispatch,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { resetPendingConfirmationForTests } from "@/lib/control/confirmation";
import { clearActiveTask, setActiveTask } from "@/lib/dora/activeTask";

/**
 * Gesture-control reliability regressions (Phase 6.1).
 *
 * phase-gesture.test.ts covers the engine math, intent mapping and basic
 * lifecycle. This suite pins RUNTIME reliability defects around pause/resume
 * and start/stop races, driving the REAL adapter through a deterministic
 * frame-loop harness — only the camera and the model are replaced.
 *
 * Defects pinned here:
 *   G1  pause() only flips pause flags (the internal state machine never
 *       becomes "paused"), but resume() guarded on `state !== "paused"` —
 *       the panel's Resume button was a permanent no-op.
 *   G2  tick() returned early while paused WITHOUT re-arming the frame
 *       loop, so the first paused frame killed inference forever — resume
 *       alone could never restore it (same for page-hidden auto-pause).
 *   G3  temporal gesture state (stable pose hold, pinch engagement, wrist
 *       trajectory) survived a pause — the first frame after resume could
 *       complete a hold that predates the pause. Cooldown/discharge gates
 *       must survive the pause (pausing never re-arms a suppressed gesture).
 *   G4  stop() during an in-flight start() (camera acquisition / model load)
 *       lost the race: the late stream/recognizer leaked, the "gesture"
 *       modality was re-enabled behind stop()'s back, and a restart could
 *       run TWO pipelines at once.
 *
 * Coverage-gap additions (task 5): R11 pins camera-permission denial for the
 * gesture path (the gaze path already pins it in peekr-gaze-reliability).
 *
 * Phase 7 additions (per-frame error handling):
 *   F1  a PERMANENTLY failing recognizer must not masquerade as a healthy
 *       "on" state forever — one honest warning per failure streak, the loop
 *       stays armed (recoverable), and thrown frames never produce intent.
 *       (Phase 10: the streak status is now the distinct "degraded" state,
 *       not a healthy "running" carrying a buried message.)
 *   F2  transient failures (below the streak threshold) stay silent and a
 *       recovering recognizer still completes a full gesture hold.
 *   F3  the warning clears on recovery, re-arms on a NEW streak, survives
 *       pause/resume while still broken, and stop() clears it honestly.
 *   F4  a partial hold interrupted by an inference failure can NEVER
 *       complete later — not instantly on the first recovered frame after a
 *       long wall-clock gap (Phase 9: recognition health).
 *
 * Phase 10 additions (degraded recognition state, D1–D6):
 *   D1  transient blips (1–2 frames) never emit "degraded".
 *   D2  crossing the streak threshold emits exactly ONE "degraded" status
 *       (never per-frame) and never restarts the camera or model.
 *   D3  the first successful inference restores "running" with no stale
 *       degraded message.
 *   D4  a continuous streak beyond the threshold emits no further statuses
 *       (no per-frame announcement spam).
 *   D5  pause/resume/visibility while degraded stay consistent: paused
 *       shows "paused", resume re-attaches "degraded", recovery →
 *       "running", stop → "off" with no resurrected status.
 *   D6  stop() during a degraded streak fences late frame callbacks: they
 *       cannot change status or dispatch actions.
 *
 * Phase 11 additions (frame-freeze watchdog, FZ-A…FZ-J):
 *   FZ-A fresh frames keep arriving → no degraded status, ever.
 *   FZ-B the media clock stops while running → exactly ONE honest
 *       "degraded" status naming frozen frames (no camera/model restart).
 *   FZ-C during a stall no gesture can dispatch: past the in-tick guard
 *       inference stops (null-hand frame), the stale hold is discarded,
 *       and the watchdog-declared stall stays dispatch-free.
 *   FZ-D frames resume → honest recovery to "running" and the loop keeps
 *       inferring on the same stream/model.
 *   FZ-E pause swallows the watchdog: a long pause never reports a camera
 *       failure.
 *   FZ-F page hidden → restored: background throttling is not a failure
 *       and never produces an action.
 *   FZ-G stop() followed by old timers/frames: the stopped controller
 *       stays stopped, zero new statuses.
 *   FZ-H restart: a previous run's watchdog can never touch the new run.
 *   FZ-I panel unmount clears the watchdog interval (stop() path).
 *   FZ-J repeated stall→recover cycles emit once per episode and never
 *       tear down/restart camera or model resources.
 *
 * Phase 8 additions (camera disconnection):
 *   GL1 unexpected track termination is detected even with zero frames:
 *       honest error status, modality disabled, ownership released.
 *   GL2 no inference and no stale control action may occur after camera loss.
 *   GL3 an intentional stop never reports an unexpected failure (even if a
 *       captured `ended` handler fires afterwards).
 *   GL4 repeated `ended` reports notify exactly once per run.
 *   GL5 an OLD run's `ended` handler cannot stop or corrupt a newer run.
 *   GL6 camera loss while paused → honest error; resume never resurrects
 *       control without a camera; a fresh start genuinely re-acquires one.
 *   GL7 camera loss DURING startup (after acquisition, before the model
 *       finishes loading) bails honestly: error status, no modality, the
 *       frame loop never arms.
 *   GL8 a track that is ALREADY ended when handed to us is caught at attach
 *       time — the `ended` event itself has already fired and will not come
 *       again.
 */

// ---------------------------------------------------------------------------
// Synthetic hands (geometry pinned to the classification heuristics)
// ---------------------------------------------------------------------------

function baseHand(): GestureLandmarks {
  const lm: GestureLandmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.9 }));
  lm[0] = { x: 0.5, y: 0.9 };
  lm[9] = { x: 0.5, y: 0.6 };
  return lm;
}

function openPalm(wristX = 0.5): GestureLandmarks {
  const lm = baseHand();
  const dx = wristX - 0.5;
  lm[0] = { x: wristX, y: 0.9 };
  lm[4] = { x: 0.16 + dx, y: 0.6 };
  lm[5] = { x: 0.42 + dx, y: 0.62 };
  lm[6] = { x: 0.42 + dx, y: 0.52 };
  lm[8] = { x: 0.42 + dx, y: 0.4 };
  lm[10] = { x: 0.5 + dx, y: 0.48 };
  lm[12] = { x: 0.5 + dx, y: 0.36 };
  lm[14] = { x: 0.58 + dx, y: 0.48 };
  lm[16] = { x: 0.58 + dx, y: 0.4 };
  lm[18] = { x: 0.65 + dx, y: 0.52 };
  lm[20] = { x: 0.65 + dx, y: 0.46 };
  return lm;
}

/** THUMB_UP geometry pinned to classifyPose: elevated thumb, curled fingers. */
function thumbUp(): GestureLandmarks {
  const lm = baseHand(); // wrist (0.5, 0.9), middle MCP (0.5, 0.6) → size 0.3
  lm[4] = { x: 0.5, y: 0.28 }; // thumb tip elevation = (0.9-0.28)/0.3 ≈ 2.07 ≥ 1.0
  lm[6] = { x: 0.5, y: 0.75 };
  lm[8] = { x: 0.5, y: 0.78 };
  lm[10] = { x: 0.52, y: 0.75 };
  lm[12] = { x: 0.52, y: 0.78 };
  lm[14] = { x: 0.54, y: 0.75 };
  lm[16] = { x: 0.54, y: 0.78 };
  lm[18] = { x: 0.56, y: 0.75 };
  lm[20] = { x: 0.56, y: 0.78 };
  return lm;
}

// ---------------------------------------------------------------------------
// Deterministic frame-loop harness
// ---------------------------------------------------------------------------

interface DrivenVideo {
  video: HTMLVideoElement;
  pending: () => number;
  setTime: (t: number) => void;
  drive: (frames?: number) => void;
  /** rVFC cancellation spy (Phase 12/G) — only in rVFC mode. */
  cancelCalls: number[];
  /** Take the queued callbacks out of the scheduler without firing them —
   *  simulates a browser that already DEQUEUED the callback so the later
   *  cancelVideoFrameCallback(handle) is a no-op (Phase 13/G2). */
  stealPending: () => Array<() => void>;
}

/**
 * Deterministic frame scheduler (Phase 12).
 *  - rvfc mode (default): the fake implements request/cancel
 *    VideoFrameCallback; `drive()` = a new frame PRESENTED (this is the only
 *    thing that may fire an rVFC callback on a real browser).
 *  - rvfc:false: the element has no rVFC — the adapter falls back to the
 *    global requestAnimationFrame, which the harness stubs into the same
 *    queue; `drive()` = an animation frame tick, which on a real browser can
 *    happen over a FROZEN picture (only currentTime tells them apart).
 */
function createDrivenVideo(opts: { rvfc?: boolean } = {}): DrivenVideo {
  const useRVFC = opts.rvfc !== false;
  const callbacks = new Map<number, () => void>();
  let nextHandle = 1;
  const cancelCalls: number[] = [];
  const video = {
    srcObject: null,
    readyState: 4,
    // Media clock: only an advancing currentTime is freshness evidence in
    // rAF-fallback mode — tests bump it explicitly to simulate live video.
    currentTime: 0,
    play: async () => {},
  } as unknown as HTMLVideoElement;
  if (useRVFC) {
    const v = video as unknown as {
      requestVideoFrameCallback: (cb: () => void) => number;
      cancelVideoFrameCallback: (handle: number) => void;
    };
    v.requestVideoFrameCallback = (cb) => {
      const handle = nextHandle++;
      callbacks.set(handle, cb);
      return handle;
    };
    v.cancelVideoFrameCallback = (handle) => {
      cancelCalls.push(handle);
      callbacks.delete(handle);
    };
  } else {
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      const handle = nextHandle++;
      callbacks.set(handle, cb);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      callbacks.delete(handle);
    });
  }
  return {
    video,
    cancelCalls,
    pending: () => callbacks.size,
    /** Simulate the media clock advancing (fresh frame in fallback mode). */
    setTime(t: number) {
      (video as unknown as { currentTime: number }).currentTime = t;
    },
    drive(frames = 1) {
      for (let i = 0; i < frames; i++) {
        const batch = [...callbacks.values()];
        callbacks.clear();
        batch.forEach((cb) => cb());
      }
    },
    stealPending() {
      const stolen = [...callbacks.values()];
      callbacks.clear();
      return stolen;
    },
  };
}

function createRecognizer(hand?: () => GestureLandmarks | null) {
  const close = vi.fn();
  const recognizeForVideo = vi.fn(() => {
    const lm = hand ? hand() : null;
    return {
      landmarks: lm ? [lm] : [],
      handedness: lm ? [[{ score: 0.9 }]] : [],
    };
  });
  return { recognizeForVideo, close };
}

type GestureUM = NonNullable<GestureControllerOptions["getUserMedia"]>;
type RecognizerLoader = NonNullable<GestureControllerOptions["loadRecognizer"]>;

interface HarnessOptions {
  getUserMedia?: GestureUM;
  loadRecognizer?: RecognizerLoader;
  tuning?: NonNullable<GestureControllerOptions["tuning"]>;
  frameStallMs?: NonNullable<GestureControllerOptions["frameStallMs"]>;
}

function createHarness(v: DrivenVideo, opts: HarnessOptions = {}) {
  const statuses: GestureStatus[] = [];
  const track = { stop: vi.fn(), kind: "video", onended: null as (() => void) | null };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const rec = createRecognizer();
  const controller = createGestureController({
    video: v.video,
    onStatus: (s) => statuses.push(s),
    getEnabled: () => true,
    getUserMedia: opts.getUserMedia ?? (async () => stream),
    loadRecognizer: opts.loadRecognizer ?? (async () => rec),
    tuning: opts.tuning,
    frameStallMs: opts.frameStallMs,
  });
  return {
    controller,
    statuses,
    track,
    stream,
    rec,
    last: () => statuses[statuses.length - 1],
  };
}

type Harness = ReturnType<typeof createHarness>;

async function flush(rounds = 12) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function setPageHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** An active journey whose stop handler observes OPEN_PALM cancel dispatch. */
function trackCancellation(): ReturnType<typeof vi.fn> {
  const stopNavigation = vi.fn();
  setActiveTask({
    type: "journey",
    route: "/journey",
    label: "Guided Journey",
    handlers: [{ id: "stopNavigation", keywords: [], description: "stop", run: stopNavigation }],
  });
  return stopNavigation;
}

function feed(
  engine: GestureEngine,
  frames: Array<GestureLandmarks | null>,
  startT: number,
  step = 50
): GestureIntent[] {
  const out: GestureIntent[] = [];
  frames.forEach((lm, i) => {
    const intent = engine.processFrame({ landmarks: lm, score: 0.9, t: startT + i * step });
    if (intent) out.push(intent);
  });
  return out;
}

beforeEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  resetPendingConfirmationForTests();
  clearActiveTask();
});

afterEach(() => {
  vi.unstubAllGlobals(); // rAF-fallback stubs from rvfc:false harnesses
  vi.useRealTimers();
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  resetPendingConfirmationForTests();
  clearActiveTask();
  vi.restoreAllMocks();
});

describe("gesture reliability — pause/resume actually works", () => {
  it("R1. pause() stops inference immediately and keeps the camera alive", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);

    h.controller.pause();
    expect(h.last().state).toBe("paused");
    expect(h.controller.isRunning()).toBe(false);

    v.drive(3);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1); // paused frames infer nothing
    expect(h.track.stop).not.toHaveBeenCalled(); // preview camera stays on
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);

    h.controller.stop();
    expect(h.track.stop).toHaveBeenCalledTimes(1); // stop still cleans up

    h.controller.resume(); // nothing to resume after stop — never resurrect "running"
    expect(h.last().state).toBe("off");
  });

  it("R2. resume() actually leaves pause: status running and isRunning() true", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    h.controller.pause();
    expect(h.last().state).toBe("paused");

    h.controller.resume();
    expect(h.last().state).toBe("running"); // RED before the resume guard fix
    expect(h.controller.isRunning()).toBe(true);

    const count = h.statuses.length;
    h.controller.resume(); // already running → honest no-op
    expect(h.statuses).toHaveLength(count);

    h.controller.stop();
  });

  it("R3. frames are processed again after resume — the loop survives the pause", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);

    h.controller.pause();
    v.drive(2);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1); // no inference while paused

    h.controller.resume();
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(2); // RED before G1+G2
    expect(h.last().state).toBe("running");
    h.controller.stop();
  });

  it("R4. page-hidden auto-pause keeps the loop armed: showing the page resumes inference", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);

    setPageHidden(true);
    expect(h.last().state).toBe("paused");
    expect(h.last().message).toContain("automatically");
    v.drive(2);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);

    setPageHidden(false);
    expect(h.last().state).toBe("running");
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(2); // RED before G2
    h.controller.stop();
  });
});

describe("gesture reliability — no gesture survives a pause boundary", () => {
  it("R5. a hold interrupted by pause() cannot fire on the first resumed frame", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => createRecognizer(() => openPalm()),
    });
    await h.controller.start();

    v.drive(4); // frozen clock: ring stable at frame 3, hold still accumulating
    expect(stopNavigation).not.toHaveBeenCalled();

    h.controller.pause();
    vi.advanceTimersByTime(10000); // the user steps away for 10s
    expect(performance.now()).toBeGreaterThanOrEqual(10000); // sanity: the clock really moved
    h.controller.resume();

    v.drive(1); // first frame back must start from scratch
    expect(stopNavigation).not.toHaveBeenCalled(); // RED before the engine reset

    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1); // a fresh full hold still fires once
    h.controller.stop();
  });

  it("R6. a hold interrupted by page-hide cannot fire on return either", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => createRecognizer(() => openPalm()),
    });
    await h.controller.start();

    v.drive(4);
    expect(stopNavigation).not.toHaveBeenCalled();

    setPageHidden(true);
    expect(h.last().state).toBe("paused");
    vi.advanceTimersByTime(10000);
    setPageHidden(false);
    expect(h.last().state).toBe("running");

    v.drive(1);
    expect(stopNavigation).not.toHaveBeenCalled(); // RED before the auto-pause reset

    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("R10. engine reset clears in-progress state but preserves cooldown and discharge gates", () => {
    // discharge gate survives the reset: the same palm may not fire twice
    const e1 = new GestureEngine({ openPalmHoldMs: 0, cooldownMs: 0 });
    expect(feed(e1, [openPalm(), openPalm(), openPalm()], 0, 50).map((i) => i.kind)).toEqual([
      "cancel",
    ]);
    e1.resetInProgressState();
    expect(feed(e1, [openPalm(), openPalm(), openPalm()], 200, 50)).toHaveLength(0);
    expect(feed(e1, [null, null, null], 400, 50)).toHaveLength(0); // hand absence re-arms…
    expect(feed(e1, [openPalm(), openPalm(), openPalm()], 600, 50).map((i) => i.kind)).toEqual([
      "cancel",
    ]); // …and the re-armed gesture fires again

    // cooldown survives the reset: re-arming does not forget the last fire
    const e2 = new GestureEngine({ openPalmHoldMs: 0, cooldownMs: 1500 });
    expect(feed(e2, [openPalm(), openPalm(), openPalm()], 0, 50)).toHaveLength(1); // fires at t=100
    e2.resetInProgressState();
    expect(feed(e2, [null, null], 150, 50)).toHaveLength(0); // re-arm for free…
    expect(feed(e2, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 300, 50)).toHaveLength(
      0
    ); // …but still inside the 1500ms cooldown window
    const late: GestureIntent[] = [];
    for (let t = 550; t <= 1700; t += 50) late.push(...feed(e2, [openPalm()], t, 0));
    expect(late.map((i) => i.kind)).toEqual(["cancel"]); // exactly one fire once the window opens
  });
});

describe("gesture reliability — start/stop races stay single-pipeline", () => {
  it("R7. stop() during camera acquisition releases the late stream honestly", async () => {
    let resolveGUM!: (s: MediaStream) => void;
    const gUM = vi.fn(
      () =>
        new Promise<MediaStream>((res) => {
          resolveGUM = res;
        })
    );
    const v = createDrivenVideo();
    const h = createHarness(v, { getUserMedia: gUM });
    const p = h.controller.start();
    expect(gUM).toHaveBeenCalledTimes(1);
    expect(getCameraOwner()?.owner).toBe("gesture-control");

    h.controller.stop(); // user gives up while the camera is opening
    expect(h.last().state).toBe("off");

    resolveGUM(h.stream);
    await p;

    expect(h.track.stop).toHaveBeenCalledTimes(1); // RED before G4
    expect(getEnabledRemoteModalities()).toEqual([]); // RED before G4
    expect(h.last().state).toBe("off"); // RED before G4
    expect(h.controller.isRunning()).toBe(false); // RED before G4
    expect(getCameraOwner()).toBeNull();
  });

  it("R8. stop() during model load closes the late recognizer and stays off", async () => {
    const lateRec = createRecognizer();
    let resolveLoader!: (r: typeof lateRec) => void;
    const loadRecognizer = vi.fn(
      () =>
        new Promise<typeof lateRec>((res) => {
          resolveLoader = res;
        })
    );
    const v = createDrivenVideo();
    const h = createHarness(v, { loadRecognizer });
    const p = h.controller.start();
    await flush();
    expect(loadRecognizer).toHaveBeenCalledTimes(1);

    h.controller.stop();
    expect(h.track.stop).toHaveBeenCalledTimes(1); // stop released the live stream

    resolveLoader(lateRec);
    await p;

    expect(lateRec.close).toHaveBeenCalledTimes(1); // RED before G4
    expect(h.last().state).toBe("off"); // RED before G4
    expect(h.controller.isRunning()).toBe(false); // RED before G4
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
  });

  it("R9. restarting during initialization never runs two pipelines", async () => {
    const trackA = { stop: vi.fn(), kind: "video" };
    const trackB = { stop: vi.fn(), kind: "video" };
    const streamA = { getTracks: () => [trackA] } as unknown as MediaStream;
    const streamB = { getTracks: () => [trackB] } as unknown as MediaStream;
    const resolvers: Array<(s: MediaStream) => void> = [];
    const gUM = vi.fn(
      () =>
        new Promise<MediaStream>((res) => {
          resolvers.push(res);
        })
    );
    const recognizers: Array<ReturnType<typeof createRecognizer>> = [];
    const loadRecognizer = vi.fn(async () => {
      const r = createRecognizer();
      recognizers.push(r);
      return r;
    });
    const v = createDrivenVideo();
    const h = createHarness(v, { getUserMedia: gUM, loadRecognizer });

    const p1 = h.controller.start();
    expect(gUM).toHaveBeenCalledTimes(1);
    const pDup = h.controller.start(); // duplicate activation while starting → refused
    await pDup;
    expect(gUM).toHaveBeenCalledTimes(1);

    h.controller.stop();
    const p2 = h.controller.start();
    expect(gUM).toHaveBeenCalledTimes(2);

    resolvers[0](streamA); // the first start's camera arrives late
    await p1;
    resolvers[1](streamB);
    await p2;

    expect(trackA.stop).toHaveBeenCalledTimes(1); // RED before G4 (orphan stream leaked)
    expect(trackB.stop).not.toHaveBeenCalled();
    expect(recognizers).toHaveLength(1); // RED before G4
    expect(h.controller.isRunning()).toBe(true);
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);

    v.drive(1);
    expect(recognizers[0].recognizeForVideo).toHaveBeenCalledTimes(1); // exactly ONE frame loop

    h.controller.stop();
    expect(trackB.stop).toHaveBeenCalledTimes(1);
  });

  it("R11. camera-permission denial stays honest: error message, no model load, ownership released", async () => {
    const gUM = vi.fn(async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    });
    const loadRecognizer = vi.fn(async () => createRecognizer());
    const v = createDrivenVideo();
    const h = createHarness(v, { getUserMedia: gUM, loadRecognizer });
    await h.controller.start();

    expect(h.last().state).toBe("error");
    expect(h.last().message).toContain("Camera permission denied");
    expect(gUM).toHaveBeenCalledTimes(1);
    expect(loadRecognizer).not.toHaveBeenCalled();
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(h.controller.isRunning()).toBe(false);
  });
});

describe("gesture reliability — inference failures stay honest (Phase 7)", () => {
  it("F1. a permanently failing recognizer cannot fake a healthy \"on\" state forever", async () => {
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const throwing = {
      recognizeForVideo: vi.fn(() => {
        throw new Error("GPU device lost");
      }),
      close: vi.fn(),
    };
    const h = createHarness(v, { loadRecognizer: async () => throwing });
    await h.controller.start();

    v.drive(60); // well past the 50-frame streak threshold
    expect(throwing.recognizeForVideo).toHaveBeenCalledTimes(60);

    // exactly ONE honest warning per failure streak…
    const warnings = h.statuses.filter((s) => s.message?.includes("keeps failing"));
    expect(warnings).toHaveLength(1);
    expect(h.last().state).toBe("degraded"); // Phase 10: never a healthy "running"
    expect(h.last().message).toContain("keeps failing");

    v.drive(60);
    expect(h.statuses.filter((s) => s.message?.includes("keeps failing"))).toHaveLength(1);

    // thrown frames feed the engine a null-hand — never a selection
    expect(stopNavigation).not.toHaveBeenCalled();
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);

    h.controller.stop();
    expect(h.last().state).toBe("off");
    expect(h.last().message).toBeUndefined(); // stop clears the warning honestly
    expect(throwing.close).toHaveBeenCalledTimes(1); // recognizer released (Phase 9)
  });

  it("F2. transient failures stay silent and a recovering recognizer still fires a full hold", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const stopNavigation = trackCancellation();
    let failing = false;
    const base = createRecognizer(() => openPalm());
    const recognizeForVideo = vi.fn((video: HTMLVideoElement, t: number) => {
      if (failing) throw new Error("transient inference error");
      return base.recognizeForVideo(video, t);
    });
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => ({ recognizeForVideo, close: vi.fn() }),
    });
    await h.controller.start();

    // 10 consecutive failures — BELOW the streak threshold → fully silent
    failing = true;
    v.drive(10);
    expect(h.statuses.filter((s) => s.message?.includes("keeps failing"))).toHaveLength(0);

    // recovery: a full palm hold still completes exactly once
    failing = false;
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1);
    expect(h.statuses.filter((s) => s.message?.includes("keeps failing"))).toHaveLength(0);
    h.controller.stop();
  });

  it("F3. the failure warning clears on recovery, re-arms on a new streak, and survives pause/resume", async () => {
    const v = createDrivenVideo();
    let failing = true;
    const base = createRecognizer(() => openPalm());
    const recognizeForVideo = vi.fn((video: HTMLVideoElement, t: number) => {
      if (failing) throw new Error("device lost");
      return base.recognizeForVideo(video, t);
    });
    const h = createHarness(v, {
      loadRecognizer: async () => ({ recognizeForVideo, close: vi.fn() }),
    });
    await h.controller.start();

    v.drive(50);
    expect(h.last().message).toContain("keeps failing");

    // first good frame clears the warning honestly
    failing = false;
    v.drive(1);
    expect(h.last().state).toBe("running");
    expect(h.last().message).toBeUndefined();

    // a NEW streak warns again (once per streak — counter re-armed)
    failing = true;
    v.drive(50);
    expect(h.statuses.filter((s) => s.message?.includes("keeps failing"))).toHaveLength(2);

    // pause → resume while still broken keeps the degraded warning visible
    h.controller.pause();
    expect(h.last().state).toBe("paused");
    h.controller.resume();
    expect(h.last().state).toBe("degraded"); // Phase 10: still broken → degraded, not healthy running
    expect(h.last().message).toContain("keeps failing");

    h.controller.stop();
    expect(h.last().state).toBe("off");
    expect(h.last().message).toBeUndefined();
  });

  it("F4. a partial hold interrupted by an inference failure can never complete later", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const stopNavigation = trackCancellation();
    let failing = false;
    const base = createRecognizer(() => openPalm());
    const recognizeForVideo = vi.fn((video: HTMLVideoElement, t: number) => {
      if (failing) throw new Error("gpu stall");
      return base.recognizeForVideo(video, t);
    });
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => ({ recognizeForVideo, close: vi.fn() }),
    });
    await h.controller.start();

    // build a partial palm hold (3 stable frames + 300ms — short of 450ms)
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).not.toHaveBeenCalled();

    // recognition dies mid-hold for 6+ seconds (also crossing the warning
    // threshold) — no action may fire, ever
    failing = true;
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(100);
      v.drive(1);
    }
    expect(stopNavigation).not.toHaveBeenCalled();
    expect(h.statuses.filter((s) => s.message?.includes("keeps failing"))).toHaveLength(1);

    // recovery: the pre-FAILURE hold state was discarded — the first frame
    // back must not complete a hold spanning the gap
    failing = false;
    vi.advanceTimersByTime(300);
    v.drive(1);
    expect(stopNavigation).not.toHaveBeenCalled();

    // a genuinely fresh full hold fires exactly once
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });
});

describe("gesture reliability — degraded recognition state (Phase 10)", () => {
  it("D1. transient blips (1–2 failed frames) never emit a degraded status", async () => {
    let failing = false;
    const base = createRecognizer(() => openPalm());
    const recognizeForVideo = vi.fn((video: HTMLVideoElement, t: number) => {
      if (failing) throw new Error("single-frame blip");
      return base.recognizeForVideo(video, t);
    });
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => ({ recognizeForVideo, close: vi.fn() }),
    });
    await h.controller.start();

    failing = true;
    v.drive(2); // two failed frames — far below the 50-frame streak
    failing = false;
    v.drive(2);
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.last().state).toBe("running");
    expect(h.last().message ?? "").not.toContain("keeps failing");
    h.controller.stop();
  });

  it("D2. crossing the streak threshold emits exactly one degraded status; camera/model never restart", async () => {
    const v = createDrivenVideo();
    const throwing = {
      recognizeForVideo: vi.fn(() => {
        throw new Error("GPU device lost");
      }),
      close: vi.fn(),
    };
    const gUM = vi.fn(async () => {
      const track = { stop: vi.fn(), kind: "video", onended: null as (() => void) | null };
      return { getTracks: () => [track] } as unknown as MediaStream;
    });
    const h = createHarness(v, { loadRecognizer: async () => throwing, getUserMedia: gUM });
    await h.controller.start();

    v.drive(50); // exactly at the threshold
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(1);
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain("keeps failing");

    expect(gUM).toHaveBeenCalledTimes(1); // no camera restart on failure (req 9)
    expect(throwing.close).not.toHaveBeenCalled(); // no model teardown mid-streak
    expect(getCameraOwner()?.owner).toBe("gesture-control");

    h.controller.stop();
  });

  it("D3. the first successful inference restores running with no stale degraded message", async () => {
    let failing = true;
    const base = createRecognizer(() => openPalm());
    const recognizeForVideo = vi.fn((video: HTMLVideoElement, t: number) => {
      if (failing) throw new Error("device lost");
      return base.recognizeForVideo(video, t);
    });
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => ({ recognizeForVideo, close: vi.fn() }),
    });
    await h.controller.start();

    v.drive(50);
    expect(h.last().state).toBe("degraded");

    failing = false;
    v.drive(1); // first healthy frame
    expect(h.last().state).toBe("running"); // recovery: degraded → running
    expect(h.last().message).toBeUndefined(); // warning gone, nothing stale
    h.controller.stop();
  });

  it("D4. a continuous streak emits no further statuses after the single degraded announcement", async () => {
    const v = createDrivenVideo();
    const throwing = {
      recognizeForVideo: vi.fn(() => {
        throw new Error("persistent");
      }),
      close: vi.fn(),
    };
    const h = createHarness(v, { loadRecognizer: async () => throwing });
    await h.controller.start();

    v.drive(50);
    const afterThreshold = h.statuses.length;
    v.drive(200); // three more seconds of continuous failure
    expect(h.statuses).toHaveLength(afterThreshold); // zero per-frame spam (req 4)
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(1);
    h.controller.stop();
  });

  it("D5. pause/resume/visibility during a degraded streak stay consistent", async () => {
    const v = createDrivenVideo();
    const throwing = {
      recognizeForVideo: vi.fn(() => {
        throw new Error("device lost");
      }),
      close: vi.fn(),
    };
    const h = createHarness(v, { loadRecognizer: async () => throwing });
    await h.controller.start();
    v.drive(50);
    expect(h.last().state).toBe("degraded");

    // pause → the pause state takes over; resume re-attaches degraded
    h.controller.pause();
    expect(h.last().state).toBe("paused");
    expect(h.last().message).toBe("Gesture Control paused");
    h.controller.resume();
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain("keeps failing");

    // page-hidden auto-pause behaves the same
    setPageHidden(true);
    expect(h.last().state).toBe("paused");
    setPageHidden(false);
    expect(h.last().state).toBe("degraded");

    // recovery restores healthy running
    const healthy = createRecognizer(() => openPalm());
    // swap the throwing recognizer for a healthy one mid-run via the mock:
    throwing.recognizeForVideo.mockImplementation(() =>
      healthy.recognizeForVideo()
    );
    v.drive(1);
    expect(h.last().state).toBe("running");
    expect(h.last().message).toBeUndefined();

    // stop lands on honest off
    h.controller.stop();
    expect(h.last().state).toBe("off");
    expect(h.last().message).toBeUndefined();
  });

  it("D6. stop() during a degraded streak fences late frames: no status change, no action", async () => {
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const throwing = {
      recognizeForVideo: vi.fn(() => {
        throw new Error("persistent");
      }),
      close: vi.fn(),
    };
    const h = createHarness(v, { loadRecognizer: async () => throwing });
    await h.controller.start();
    v.drive(50);
    expect(h.last().state).toBe("degraded");

    h.controller.stop();
    expect(h.last().state).toBe("off");
    const count = h.statuses.length;

    v.drive(20); // late frame callbacks from the dead run
    expect(h.statuses).toHaveLength(count); // fenced — status never resurrected
    expect(h.last().state).toBe("off");
    expect(stopNavigation).not.toHaveBeenCalled();
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
  });
});

describe("gesture reliability — frame-freeze watchdog (Phase 11)", () => {
  const FROZEN_TOFAKE = ["performance", "Date", "setInterval", "clearInterval"] as const;
  const STALL_MESSAGE = "Camera frames stopped arriving";

  const useFrameTimers = () => vi.useFakeTimers({ toFake: [...FROZEN_TOFAKE] });

  it("FZ-A. fresh frames keep arriving → no degraded status is ever emitted", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();

    let t = 0;
    for (let i = 0; i < 40; i++) {
      t += 33; // ~30fps media clock
      v.setTime(t);
      v.drive(1); // tick observes a fresh frame
      vi.advanceTimersByTime(300); // watchdog cycles across 12s of wall time
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.last().state).toBe("running");
    h.controller.stop();
  });

  it("FZ-B. frames stop while running → exactly one honest degraded status, no restart", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1);
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);

    // The media clock freezes and (rVFC-style) no further frame callbacks
    // arrive — the track stays live the whole time.
    for (let i = 0; i < 6; i++) vi.advanceTimersByTime(500); // 3s ≫ 1000ms

    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(1);
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain(STALL_MESSAGE);
    expect(h.last().message).not.toContain("internet"); // never blames the network
    // no resource churn: one camera acquisition, model untouched, track alive
    expect(h.track.stop).not.toHaveBeenCalled();
    expect(h.rec.close).not.toHaveBeenCalled();
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    h.controller.stop();
  });

  it("FZ-C. a stall can never dispatch from stale data (rAF fallback)", async () => {
    // Phase 12/T3: run WITHOUT rVFC — the element has no
    // requestVideoFrameCallback, so the adapter falls back to
    // requestAnimationFrame (harness-stubbed), which keeps ticking over the
    // same picture. Only an advancing media clock (setTime) proves freshness.
    useFrameTimers();
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo({ rvfc: false });
    const h = createHarness(v, { loadRecognizer: async () => createRecognizer(() => openPalm()) });
    await h.controller.start();

    // partial palm hold built on FRESH frames (3 stable frames, hold at 0ms)
    let t = 0;
    for (let i = 0; i < 3; i++) {
      t += 300;
      v.setTime(t);
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).not.toHaveBeenCalled();

    // FREEZE: animation frames keep firing but the media clock stands still.
    vi.advanceTimersByTime(300); // > 250ms guard
    v.drive(1);
    const callsAtGuard = h.rec.recognizeForVideo.mock.calls.length;
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(500);
      v.drive(1);
    }
    // past the guard: inference stopped entirely (no stale recognition)
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsAtGuard);
    // and the watchdog declared the stall
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain(STALL_MESSAGE);
    // the stale hold was discarded — it can never complete or dispatch
    expect(stopNavigation).not.toHaveBeenCalled();
    // frames resume → fresh full hold fires exactly once (recovery path)
    t += 1000;
    v.setTime(t);
    v.drive(1);
    expect(h.last().state).toBe("running");
    for (let i = 0; i < 5; i++) {
      t += 300;
      v.setTime(t);
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1);
    h.controller.stop();
  });

  it("FZ-D. frames resume after a declared stall → honest recovery, same run continues", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1);

    vi.advanceTimersByTime(1500); // stall declared
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain(STALL_MESSAGE);

    v.setTime(2); // picture moves again
    v.drive(1);
    expect(h.last().state).toBe("running"); // recovered honestly
    expect(h.last().message).toBeUndefined(); // stall message gone
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(1); // once

    // the SAME run keeps inferring on the SAME stream/model
    v.setTime(3);
    v.drive(1);
    expect(h.rec.recognizeForVideo.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(h.track.stop).not.toHaveBeenCalled();
    expect(h.rec.close).not.toHaveBeenCalled();
    h.controller.stop();
  });

  it("FZ-E. pause across a long gap never reports a camera failure", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1);

    h.controller.pause();
    expect(h.last().state).toBe("paused");
    vi.advanceTimersByTime(30_000); // watchdog interval cleared while paused
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);

    h.controller.resume();
    expect(h.last().state).toBe("running");
    v.setTime(2);
    v.drive(1);
    vi.advanceTimersByTime(500);
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    h.controller.stop();
  });

  it("FZ-F. page hidden → restored: throttling is not a failure and never acts", async () => {
    useFrameTimers();
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const h = createHarness(v, { loadRecognizer: async () => createRecognizer(() => openPalm()) });
    await h.controller.start();
    v.setTime(1);
    v.drive(1);

    setPageHidden(true);
    expect(h.last().state).toBe("paused");
    vi.advanceTimersByTime(30_000);
    v.drive(2); // throttled callbacks while hidden — no inference, no action
    expect(stopNavigation).not.toHaveBeenCalled();
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);

    setPageHidden(false);
    expect(h.last().state).toBe("running");
    v.setTime(2);
    v.drive(1);
    vi.advanceTimersByTime(500);
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(stopNavigation).not.toHaveBeenCalled();
    h.controller.stop();
  });

  it("FZ-G. stop() followed by old timers/frames leaves the controller stopped", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1);
    h.controller.stop();
    expect(h.last().state).toBe("off");
    const count = h.statuses.length;

    vi.advanceTimersByTime(30_000); // an old watchdog callback would fire here
    v.setTime(99);
    v.drive(10); // and old frame callbacks would tick here
    expect(h.statuses).toHaveLength(count); // zero resurrection
    expect(h.last().state).toBe("off");
    expect(h.statuses.some((s) => s.state === "degraded")).toBe(false);
  });

  it("FZ-H. a previous run's watchdog can never touch a newer run", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);

    await h.controller.start();
    v.setTime(1);
    v.drive(1);
    vi.advanceTimersByTime(400); // under threshold — run 1 never declared
    h.controller.stop();

    await h.controller.start(); // run 2 with fresh frames
    let t = 100;
    for (let i = 0; i < 30; i++) {
      t += 100;
      v.setTime(t);
      v.drive(1);
      vi.advanceTimersByTime(300); // well past run 1's would-be timeout
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.last().state).toBe("running");
    expect(h.rec.recognizeForVideo.mock.calls.length).toBeGreaterThanOrEqual(30);
    h.controller.stop();
  });

  it("FZ-J. repeated stall→recover cycles emit once per episode with no resource churn", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();

    let t = 0;
    for (let cycle = 0; cycle < 3; cycle++) {
      t += 100;
      v.setTime(t);
      v.drive(1); // fresh frame
      vi.advanceTimersByTime(1500); // freeze → declare
      t += 100;
      v.setTime(t); // resume
      v.drive(1); // recover
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(3); // one per episode
    // no duplicate teardown/notification side effects ever
    expect(h.track.stop).not.toHaveBeenCalled();
    expect(h.rec.close).not.toHaveBeenCalled();
    expect(h.statuses.filter((s) => s.state === "error")).toHaveLength(0);
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    h.controller.stop();
    expect(h.last().state).toBe("off");
  });
});

describe("gesture reliability — frame-freshness signal & lifecycle (Phase 12)", () => {
  const FROZEN_TOFAKE = ["performance", "Date", "setInterval", "clearInterval"] as const;
  const STALL_MESSAGE = "Camera frames stopped arriving";

  const useFrameTimers = () => vi.useFakeTimers({ toFake: [...FROZEN_TOFAKE] });

  it("G. stop() cancels the pending rVFC frame callback — no live callback outlives the run", async () => {
    useFrameTimers();
    const v = createDrivenVideo(); // rVFC mode
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1); // one presented frame → the next callback is armed
    expect(v.pending()).toBe(1);
    const callsBeforeStop = h.rec.recognizeForVideo.mock.calls.length;

    h.controller.stop();
    expect(h.last().state).toBe("off");
    expect(v.cancelCalls.length).toBeGreaterThanOrEqual(1); // handle canceled…
    expect(v.pending()).toBe(0); // …and nothing left to fire

    // even a hypothetical late frame would be fenced: zero new inference
    v.setTime(2);
    v.drive(5);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsBeforeStop);
    expect(h.last().state).toBe("off");
  });

  it("H. rAF fallback (no rVFC): an advancing media clock keeps inference healthy — no false stall", async () => {
    useFrameTimers();
    const v = createDrivenVideo({ rvfc: false }); // element without rVFC
    const h = createHarness(v);
    await h.controller.start();
    let t = 0;
    for (let i = 0; i < 12; i++) {
      t += 300; // one frame per 300ms: past the 250ms guard, under the 1000ms watchdog
      v.setTime(t);
      vi.advanceTimersByTime(300);
      v.drive(1); // an animation tick over a MOVING picture
    }
    expect(h.rec.recognizeForVideo.mock.calls.length).toBeGreaterThanOrEqual(12);
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.last().state).toBe("running");
    h.controller.stop();
  });

  it("J. presented frames are the primary signal: an advancing currentTime with NO rVFC events still stalls", async () => {
    useFrameTimers();
    const v = createDrivenVideo(); // rVFC mode — the watchdog must NOT sample currentTime
    const h = createHarness(v);
    await h.controller.start();
    let t = 0;
    for (let i = 0; i < 3; i++) {
      t += 300;
      v.setTime(t);
      vi.advanceTimersByTime(300);
      v.drive(1); // presented frames — fresh
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);

    // The camera stops presenting frames while the browser keeps advancing
    // the media clock (browser-dependent) — the clock cannot mask the stall.
    const callsAtFreeze = h.rec.recognizeForVideo.mock.calls.length;
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(500);
      t += 0.5; // currentTime MOVES…
      v.setTime(t);
      // …but no rVFC event fires: no frame was presented
    }
    expect(h.last().state).toBe("degraded");
    expect(h.last().message).toContain(STALL_MESSAGE);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsAtFreeze);
    h.controller.stop();
  });

  it("K. repeated start/stop cycles keep exactly one watchdog interval — none leaks past stop", async () => {
    useFrameTimers(); // setInterval/clearInterval are faked → getTimerCount() measures them
    const v = createDrivenVideo();
    const h = createHarness(v);
    for (let cycle = 0; cycle < 3; cycle++) {
      await h.controller.start();
      v.setTime(cycle + 1);
      v.drive(1);
      expect(vi.getTimerCount()).toBe(1); // the single 500ms watchdog — never two
      h.controller.stop();
      expect(vi.getTimerCount()).toBe(0); // cleared on stop — no zombie watchdog
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.last().state).toBe("off");
  });

  it("L. low-frequency presented frames (every 700ms) never false-stall", async () => {
    useFrameTimers();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    let t = 0;
    for (let i = 0; i < 6; i++) {
      t += 700; // slow but GENUINE frames: past the 250ms guard, under the 1000ms watchdog
      v.setTime(t);
      vi.advanceTimersByTime(700);
      v.drive(1);
    }
    expect(h.statuses.filter((s) => s.state === "degraded")).toHaveLength(0);
    expect(h.rec.recognizeForVideo.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(h.last().state).toBe("running");
    h.controller.stop();
  });
});

describe("gesture reliability — adversarial callback delivery (Phase 13/T5)", () => {
  it("G2. a stale rVFC callback dequeued from a dead run cannot stamp or tick a newer run", async () => {
    vi.useFakeTimers({ toFake: ["performance", "Date", "setInterval", "clearInterval"] });
    const v = createDrivenVideo(); // rVFC mode
    const h = createHarness(v);
    await h.controller.start();
    v.setTime(1);
    v.drive(1); // run 1 infers one frame and arms the next callback
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);

    // The browser has already DEQUEUED run 1's next callback — the later
    // cancelVideoFrameCallback(handle) during stop() cannot find it.
    const stolen = v.stealPending();
    expect(stolen).toHaveLength(1);

    h.controller.stop();
    await h.controller.start(); // run 2 — fresh handle armed, live pipeline
    const callsBefore = h.rec.recognizeForVideo.mock.calls.length;

    // Late delivery of the dead run's callback: the runId fence must reject
    // it BEFORE it stamps frame freshness or ticks the new pipeline.
    stolen.forEach((cb) => cb());
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsBefore);
    expect(h.last().state).toBe("running"); // run-2 status untouched

    // run 2 itself is still fully functional afterwards
    v.setTime(2);
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsBefore + 1);
    h.controller.stop();
  });
});

describe("gesture reliability — camera disconnection (Phase 8)", () => {
  it("GL1. unexpected track termination is detected: error status, modality off, ownership released", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    expect(h.track.onended).toEqual(expect.any(Function)); // watching from the start
    expect(getCameraOwner()?.owner).toBe("gesture-control");

    h.track.onended!();

    expect(h.last().state).toBe("error");
    expect(h.last().message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(h.track.stop).toHaveBeenCalled(); // resources released
    expect(h.controller.isRunning()).toBe(false);

    // stop-from-error lands on honest "off" (no stuck error state)
    h.controller.stop();
    expect(h.last().state).toBe("off");
    expect(h.last().message).toBeUndefined();
  });

  it("GL2. no inference and no stale control action occur after camera loss", async () => {
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    h.track.onended!();

    const callsBefore = h.rec.recognizeForVideo.mock.calls.length;
    v.drive(5);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(callsBefore); // loop dead
    expect(stopNavigation).not.toHaveBeenCalled();
    expect(v.pending()).toBe(0); // nothing re-arms the frame callback
  });

  it("GL3. an intentional stop never reports an unexpected failure", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    const handler = h.track.onended!; // capture BEFORE stop (releaseAll nulls the slot)

    h.controller.stop();
    expect(h.last().state).toBe("off");
    const count = h.statuses.length;

    handler(); // even a late capture must be fenced by `disposed`
    expect(h.statuses).toHaveLength(count);
    expect(h.last().state).toBe("off");
    expect(h.statuses.some((s) => s.message?.includes("stopped unexpectedly"))).toBe(false);
  });

  it("GL4. repeated `ended` reports notify exactly once per run", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    const handler = h.track.onended!;

    handler();
    handler(); // cameraLostHandled fence
    h.track.onended?.(); // slot already nulled by releaseAll

    expect(h.statuses.filter((s) => s.message?.includes("stopped unexpectedly"))).toHaveLength(1);
  });

  it("GL5. an old run's `ended` handler cannot stop or corrupt a newer run", async () => {
    const v = createDrivenVideo();
    const createdTracks: Array<{ stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }> = [];
    const gUM = vi.fn(() => {
      const track = { stop: vi.fn(), kind: "video", onended: null as (() => void) | null };
      createdTracks.push(track);
      return Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream);
    });
    const h = createHarness(v, { getUserMedia: gUM });
    await h.controller.start();
    const oldHandler = createdTracks[0].onended!;

    h.controller.stop();
    await h.controller.start(); // second run, second track
    expect(createdTracks).toHaveLength(2);
    expect(h.last().state).toBe("running");

    oldHandler(); // stale `ended` from run 1 (fenced by its bound runId)
    expect(h.last().state).toBe("running"); // run 2 untouched
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);

    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1); // run 2 still infers
    h.controller.stop();
  });

  it("GL6. camera loss while paused → honest error; resume cannot resurrect; a fresh start re-acquires", async () => {
    const v = createDrivenVideo();
    const h = createHarness(v);
    await h.controller.start();
    h.controller.pause();
    expect(h.last().state).toBe("paused");

    h.track.onended!(); // the camera dies while paused — still unexpected
    expect(h.last().state).toBe("error");
    expect(h.last().message).toContain("stopped unexpectedly");

    h.controller.resume();
    expect(h.last().state).toBe("error"); // never claims working without a camera
    expect(h.controller.isRunning()).toBe(false);

    // genuine recovery: a fresh start re-acquires the camera and model path
    await h.controller.start();
    expect(h.last().state).toBe("running");
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);
    v.drive(1);
    expect(h.rec.recognizeForVideo).toHaveBeenCalledTimes(1);
    h.controller.stop();
    expect(h.last().state).toBe("off");
  });

  it("GL7. camera loss DURING startup bails honestly: error, no modality, frame loop never arms", async () => {
    const v = createDrivenVideo();
    const track = { stop: vi.fn(), kind: "video", onended: null as (() => void) | null };
    const gUM = vi.fn(() =>
      Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream)
    );
    let resolveModel!: (r: ReturnType<typeof createRecognizer>) => void;
    const loadRecognizer = vi.fn(
      () => new Promise<ReturnType<typeof createRecognizer>>((res) => { resolveModel = res; })
    );
    const h = createHarness(v, { getUserMedia: gUM, loadRecognizer });

    const startP = h.controller.start();
    await flush(); // gUM resolved → watch attached → model still loading
    expect(loadRecognizer).toHaveBeenCalledTimes(1);
    expect(h.last().state).toBe("starting");
    expect(track.onended).toEqual(expect.any(Function));

    track.onended!(); // camera dies mid-start
    resolveModel(h.rec); // startup continues — and must bail
    await startP;

    expect(h.last().state).toBe("error");
    expect(h.last().message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(h.rec.recognizeForVideo).not.toHaveBeenCalled();
    expect(v.pending()).toBe(0); // the frame loop never armed
    expect(h.controller.isRunning()).toBe(false);

    h.controller.stop(); // stop-from-error still lands on honest "off"
    expect(h.last().state).toBe("off");
  });

  it("GL8. an already-ended track is caught at attach time (the event fired before we could listen)", async () => {
    const v = createDrivenVideo();
    const track = {
      stop: vi.fn(),
      kind: "video",
      onended: null as (() => void) | null,
      readyState: "ended" as MediaStreamTrackState,
    };
    const gUM = vi.fn(() =>
      Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream)
    );
    const h = createHarness(v, { getUserMedia: gUM });
    await h.controller.start();

    expect(h.last().state).toBe("error");
    expect(h.last().message).toContain("stopped unexpectedly");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
    expect(track.stop).toHaveBeenCalled();
    expect(v.pending()).toBe(0);
    expect(h.rec.recognizeForVideo).not.toHaveBeenCalled();
  });
});

describe("gesture reliability — Phase 16 interaction outcomes", () => {
  it("P16-1. OPEN_PALM with NO active task pauses the session (honest stop fallback)", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    // deliberately NO trackCancellation(): /settings has no active task
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => createRecognizer(() => openPalm()),
    });
    await h.controller.start();

    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(h.last().state).toBe("paused");
    expect(h.last().message).toContain("no active task");
    expect(h.last().message).toContain("Resume");
    expect(h.last().lastEvent).toContain("open palm");
    expect(h.last().counts?.recognized).toBeGreaterThanOrEqual(1);
    expect(h.last().counts?.activated).toBe(0); // a gateway no-op never counts as activated

    // paused: inference stops, but the camera/ownership stay (Resume works)
    const calls = h.rec.recognizeForVideo.mock.calls.length;
    v.drive(2);
    expect(h.rec.recognizeForVideo.mock.calls.length).toBe(calls);
    expect(getCameraOwner()?.owner).toBe("gesture-control");

    h.controller.resume();
    expect(h.last().state).toBe("running");
    h.controller.stop();
    expect(h.last().state).toBe("off");
  });

  it("P16-2. OPEN_PALM WITH an active task keeps the existing task-handler path (no pause)", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const stopNavigation = trackCancellation();
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => createRecognizer(() => openPalm()),
    });
    await h.controller.start();

    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(stopNavigation).toHaveBeenCalledTimes(1); // executed via the task handler
    expect(h.last().state).toBe("running"); // NOT paused — a real action happened
    expect(h.last().lastEvent).toContain("open palm");
    expect(h.last().counts?.activated).toBe(1);
    h.controller.stop();
  });

  it("P16-3. a recognized-but-ignored THUMB_UP is never silent: lastEvent + counts show it", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const v = createDrivenVideo();
    const h = createHarness(v, {
      loadRecognizer: async () => createRecognizer(() => thumbUp()),
    });
    await h.controller.start();

    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      v.drive(1);
    }
    expect(h.last().state).toBe("running");
    expect(h.last().detected).toBe("THUMB_UP");
    expect(h.last().lastEvent).toContain("thumb up");
    expect(h.last().lastEvent).toContain("no gesture-confirmable confirmation is pending");
    expect(h.last().counts).toEqual({ recognized: 1, activated: 0, ignored: 1 });
    h.controller.stop();
  });
});
