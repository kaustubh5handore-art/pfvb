/**
 * gestureAdapter.ts — MediaPipe Tasks-Vision adapter for gesture control
 * (Phase 2).
 *
 * Pipeline (unchanged contract):
 *   front camera → MediaPipe GestureRecognizer (landmarks) → GestureEngine
 *   (lib/control/gestures.ts) → GestureIntent → makeControlEvent("gesture", …)
 *   → dispatchControlEvent → existing target/fusion/safety → existing Dora
 *   typed action.
 *
 * The adapter NEVER navigates routes, clicks arbitrary DOM, or calls backend
 * APIs. PINCH resolves its target ONLY through the existing registry
 * (focused [data-pfvb-control] element → getControlTarget); with no eligible
 * target it is an honest no-op.
 *
 * Camera lifecycle:
 *  - getUserMedia happens ONLY inside start() — i.e. only after the user
 *    explicitly starts Gesture Control in the UI. Never at app launch.
 *  - The FRONT camera is acquired through the explicit ownership registry
 *    (lib/control/cameraOwnership.ts): while PathFinder holds the REAR
 *    camera, gesture start is refused with a clear message — the camera is
 *    never silently stolen from an active feature.
 *  - stop() (disable / user stop / unmount) stops all tracks, closes the
 *    recognizer, releases ownership and disables the "gesture" modality.
 *  - document.hidden pauses inference (no frames processed) until visible.
 *
 * Performance: MediaPipe is lazy-imported ONLY when gesture control starts;
 * no inference runs while gesture mode is OFF. Frames are processed on the
 * main thread (throttled to the video frame callback); raw landmarks stay in
 * engine-local state and are NEVER put into React state. Inference timing is
 * recorded in development builds only.
 *
 * Privacy: everything is on-device. Frames are never uploaded or stored;
 * landmarks/trajectories are transient engine state; nothing is persisted;
 * gestures are never used for identity or authentication.
 *
 * Asset hosting (documented decision): the WASM runtime is version-locked
 * to the pinned npm package on jsDelivr, and the gesture model uses Google's
 * official versioned model URL. Both are overridable via NEXT_PUBLIC_ env so
 * self-hosting can be switched on without code changes; committing the
 * ~8 MB model binary to the repo is deliberately deferred (see Phase 2
 * report) rather than silently introduced.
 */

import type { GestureRecognizer } from "@mediapipe/tasks-vision";

import {
  consumePendingConfirmation,
  getPendingConfirmation,
} from "./confirmation";
import {
  acquireCameraOwnership,
  releaseCameraOwnership,
  getCameraOwner,
} from "./cameraOwnership";
import {
  GestureEngine,
  resolveIntentAction,
  type GestureFrameInput,
  type GestureIntent,
  type GestureTuning,
} from "./gestures";
import {
  disableRemoteModality,
  dispatchControlEvent,
  enableRemoteModality,
} from "./dispatch";
import { getControlTarget } from "./targets";
import { activateDomControlTarget } from "./domTargets";
import {
  makeControlEvent,
  type ControlEvent,
  type ControlEventType,
} from "./types";

const WASM_URL =
  process.env.NEXT_PUBLIC_MEDIAPIPE_WASM_URL ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.19/wasm";
const MODEL_URL =
  process.env.NEXT_PUBLIC_GESTURE_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

/** Consecutive recognizeForVideo failures before ONE honest degraded status
 *  (Phase 7 warning, Phase 10 distinct state): ~50 frames ≈ a couple of
 *  seconds of continuous failure — short enough to not masquerade as healthy,
 *  long enough that single-frame blips never trigger it. */
const INFERENCE_FAILURE_LIMIT = 50;

/** Honest, accessible message when the camera track dies mid-run (Phase 8). */
const CAMERA_LOST_MESSAGE =
  "Camera stopped unexpectedly. Gesture Control is off — check the camera, then start it again.";

/**
 * Frame-freeze watchdog (Phase 11, hardened in Phase 12). A camera track can
 * stay "live" while producing NO new frames (hardware stall, decoder wedge,
 * driver freeze).
 *
 * Freshness evidence — what actually PROVES a new frame arrived (Phase 12/T3):
 *  - PRIMARY (requestVideoFrameCallback where supported): the callback fires
 *    only when a new video frame is presented for composition. While the
 *    camera stalls the callback simply stops — the loop never ticks, so a
 *    stale picture cannot even reach inference, and the watchdog declares the
 *    stall from the time of the last fired callback. `video.currentTime` is
 *    deliberately NOT trusted in this mode: for live streams some browsers
 *    keep advancing the media clock while no new frames are presented.
 *  - FALLBACK (no rVFC — e.g. older Safari): the rAF loop keeps re-reading
 *    the same picture, so the ONLY cheap signal is the media clock advancing.
 *    Only an advancing `currentTime` marks freshness (documented limitation:
 *    a browser that advances the live clock without delivering frames cannot
 *    be detected here — see docs/GAZE_GESTURE_DEVICE_VALIDATION.md).
 *
 * Two documented thresholds:
 *  - FRAME_STALL_GUARD_MS (in-tick): in fallback mode, once the media clock
 *    has been frozen this long, ticks stop inferring and feed a null-hand
 *    frame instead — shortest deliberate hold is pinchHoldMs=300ms, so a
 *    stale picture can never build or complete a gesture past 250ms of
 *    freeze. In rVFC mode this guard cannot trip (every tick IS a presented
 *    frame) and stale frames never tick at all.
 *  - FRAME_STALL_MS (status): prolonged absence while visibly running →
 *    ONE honest "degraded" emit per stall episode (camera-track-ended is
 *    still handled separately by the `ended` watcher). Background tabs,
 *    pause, and startup are excluded so throttling never reports a failure.
 * Both are overridable per-controller for tests (frameStallMs option).
 */
const FRAME_STALL_GUARD_MS = 250;
const FRAME_STALL_MS = 1000;
const FRAME_WATCHDOG_MS = 500;
const FRAME_STALL_MESSAGE =
  "Camera frames stopped arriving — gesture control can't read a frozen picture. Keyboard and touch controls still work; wait for the picture to resume, or stop and start Gesture Control.";

/** rVFC pair — some TS lib versions lack these declarations. */
type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** Phase 10: "degraded" is an EMITTED STATUS ONLY — the internal state machine
 *  stays "running" (camera open, frame loop armed, pause/resume intact). A
 *  persistently failing recognizer must never present itself as a healthy "on"
 *  just because the camera is still open; recovery returns it to "running". */
export type GestureControlState = "off" | "starting" | "running" | "paused" | "error" | "degraded";

export interface GestureInteractionCounts {
  /** Intent emitted by the temporal engine (any kind, including ignored). */
  recognized: number;
  /** Intent reached a real action: dispatched, confirmed, or DOM-activated. */
  activated: number;
  /** Intent was honestly dropped (no confirmation pending / no target). */
  ignored: number;
}

export interface GestureStatus {
  state: GestureControlState;
  /** Honest human-readable state/error line for the status UI. */
  message?: string;
  /** Last detected gesture name (changes only — never per-frame). */
  detected?: string | null;
  /** Phase 16: what happened to the last recognized intent (never silent). */
  lastEvent?: string;
  /** Phase 16: factual tallies for this run — no scores, no landmarks. */
  counts?: GestureInteractionCounts;
}

interface RecognizerLike {
  recognizeForVideo: (
    video: HTMLVideoElement,
    timestamp: number
  ) => {
    landmarks?: Array<Array<{ x: number; y: number; z?: number }>>;
    handedness?: Array<Array<{ score: number; categoryName?: string }>>;
  };
  close?: () => void;
}

type RecognizerLoader = () => Promise<RecognizerLike>;

async function defaultLoadRecognizer(): Promise<RecognizerLike> {
  const vision = await import("@mediapipe/tasks-vision");
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  const recognizer = await vision.GestureRecognizer.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
    runningMode: "VIDEO",
    numHands: 1, // V1: one hand — lower CPU, fewer false positives
  });
  return recognizer as unknown as RecognizerLike;
}

/** Structural view of a dispatch-gateway result (Phase 16 diagnostics). */
export interface GestureDispatchResultLike {
  status?: string;
  reason?: string;
}

export interface GestureIntentDeps {
  /** A gesture-confirmable confirmation is currently pending. */
  gestureConfirmPending: boolean;
  consumePendingConfirmation: () => { onConfirm: () => void } | null;
  getFocusedControlTargetId: () => string | null;
  /** The single dispatch gateway (lib/control/dispatch.ts). */
  dispatch: (event: ControlEvent) => GestureDispatchResultLike | null | void;
  /** Phase 16: native activation of a whitelisted DOM control (optional —
   *  omitted → the pre-Phase-16 no-target behaviour is kept). */
  activateDomTarget?: (id: string) => { activated: boolean; label?: string; reason?: string };
}

export interface GestureIntentOutcome {
  type: ControlEventType | null;
  action: "dispatched" | "confirmed" | "ignored" | "no-target";
  reason: string;
  /** Phase 16: the gateway's own status/reason when a dispatch happened. */
  dispatchStatus?: string;
  dispatchReason?: string;
}

/**
 * Maps one engine intent onto the existing control pipeline. Pure w.r.t. its
 * inputs (deps injected) so the gating is deterministically testable:
 *  - THUMB_UP without a pending gesture-confirmable confirmation → ignored
 *  - THUMB_UP with one → the flow's OWN onConfirm() runs (existing workflow)
 *  - PINCH without a focused registered target → Phase 16: fall back to
 *    natively activating the focused whitelisted DOM control (same path as
 *    a mouse click); with neither → honest no-target no-op
 *  - everything else → makeControlEvent + the dispatch gateway, with the
 *    gateway's own status/reason surfaced in the outcome (Phase 16)
 */
export function handleGestureIntent(
  intent: GestureIntent,
  deps: GestureIntentDeps
): GestureIntentOutcome {
  const resolved = resolveIntentAction(intent, {
    gestureConfirmPending: deps.gestureConfirmPending,
  });
  if (!resolved.type) {
    return { type: null, action: "ignored", reason: resolved.reason };
  }
  if (resolved.type === "confirm") {
    const pending = deps.consumePendingConfirmation();
    pending?.onConfirm();
    return { type: "confirm", action: "confirmed", reason: "existing confirm workflow executed" };
  }
  let target: { id: string } | undefined;
  if (intent.kind === "select") {
    const id = deps.getFocusedControlTargetId();
    if (!id || !getControlTarget(id)) {
      if (id && deps.activateDomTarget) {
        const activation = deps.activateDomTarget(id);
        if (activation.activated) {
          return {
            type: "select",
            action: "dispatched",
            reason: `PINCH activated native control (${activation.label ?? id})`,
            dispatchStatus: "executed",
            dispatchReason: "native DOM activation (same path as a mouse click)",
          };
        }
        return {
          type: "select",
          action: "no-target",
          reason: `PINCH with focused control "${id}" — ${activation.reason ?? "not activatable"}`,
        };
      }
      return {
        type: "select",
        action: "no-target",
        reason: "PINCH with no focused registered target — no action (never guessed)",
      };
    }
    target = { id };
  }
  const event = makeControlEvent("gesture", resolved.type, {
    target,
    confidence: intent.confidence,
  });
  const result = deps.dispatch(event);
  return {
    type: resolved.type,
    action: "dispatched",
    reason: "dispatched via gateway",
    ...(result && typeof result === "object" && "status" in result
      ? {
          dispatchStatus: result.status ?? undefined,
          dispatchReason: result.reason ?? undefined,
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------

export interface GestureControllerOptions {
  /** The preview video element (owned by the UI panel, mirrored via CSS). */
  video: HTMLVideoElement;
  onStatus: (status: GestureStatus) => void;
  /** Settings gate — must read the persisted store; false → never start. */
  getEnabled: () => boolean;
  /** Test seams (default: real MediaPipe + real getUserMedia). */
  loadRecognizer?: RecognizerLoader;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  tuning?: Partial<GestureTuning>;
  /** Frame-freeze timeout (ms) before the honest degraded status — default
   *  FRAME_STALL_MS (1000ms: ~30 missed frames at 30fps, long enough to
   *  ride out normal scheduling jitter, short enough to stay honest). */
  frameStallMs?: number;
}

export interface GestureController {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

export function createGestureController(opts: GestureControllerOptions): GestureController {
  const GESTURE_OWNER = "gesture-control";

  let state: GestureControlState = "off";
  let stream: MediaStream | null = null;
  let recognizer: RecognizerLike | null = null;
  let engine: GestureEngine | null = null;
  let disposed = false;
  let userPaused = false;
  let autoPaused = false;
  /** Monotonic id of the most recent start() — invalidates in-flight runs. */
  let startRunId = 0;
  let lastDetected: string | null = null;
  let lastTimingLog = 0;
  /** Phase 16: factual interaction tallies for this run (never scores). */
  let interactionCounts: GestureInteractionCounts = { recognized: 0, activated: 0, ignored: 0 };
  /**
   * Consecutive recognizeForVideo failures (Phase 7): a PERSISTENT failure
   * must not masquerade as a healthy "on" state forever. One honest status
   * is emitted per failure streak — transient single-frame errors stay silent.
   */
  let inferenceFailures = 0;
  let inferenceWarned = false;
  /** Frame-freeze bookkeeping (Phase 11/12): freshness = evidence a NEW frame
   *  was delivered/presented, not track liveness — `ended` tracks are watched
   *  separately. `lastFreshFrameAt` is written by the rVFC callback (primary)
   *  or by the tick's media-clock check (rAF fallback); nothing else. */
  let lastVideoTime = Number.NaN; // fallback mode: video.currentTime at last fresh tick
  let lastFreshFrameAt = 0; // Date.now() of the last frame-delivery evidence
  let frameStalled = false; // one degraded emit per stall episode
  let frameWatchdog: ReturnType<typeof setInterval> | null = null;
  /** Pending rVFC handle — canceled on stop/unmount (Phase 12/G) so no
   *  callback outlives its run even before the runId fence can reject it. */
  let pendingFrameCallback: number | null = null;
  const stallThresholdMs = opts.frameStallMs ?? FRAME_STALL_MS;
  /** One camera-lost notification per run, no matter how many tracks report. */
  let cameraLostHandled = false;

  const setStatus = (status: GestureStatus) => {
    if (status.detected !== undefined) lastDetected = status.detected;
    opts.onStatus(status);
  };

  const INFERENCE_WARNING =
    "Gesture inference keeps failing — check the camera connection and reload if it continues.";

  /**
   * One honest shape for every "the pipeline is alive" emit (Phase 10):
   * healthy recognition reports "running"; a warned failure streak OR a
   * frame-freeze episode reports "degraded" WITH its message, so the UI can
   * never show a plain healthy ON while the recognizer is broken or the
   * picture is frozen. `extra` wins on conflicts (e.g. a no-target reason)
   * — never on `state`.
   */
  const runningStatus = (extra: Omit<GestureStatus, "state"> = {}): GestureStatus => ({
    state: inferenceWarned || frameStalled ? "degraded" : "running",
    ...(frameStalled
      ? { message: FRAME_STALL_MESSAGE }
      : inferenceWarned
        ? { message: INFERENCE_WARNING }
        : {}),
    ...extra,
  });

  const effectivePaused = () => userPaused || autoPaused;

  const handleIntent = (intent: GestureIntent) => {
    const pending = getPendingConfirmation();
    const outcome = handleGestureIntent(intent, {
      gestureConfirmPending: pending?.gestureConfirmable === true,
      consumePendingConfirmation,
      getFocusedControlTargetId: () => {
        const el = document.activeElement as HTMLElement | null;
        return el?.closest<HTMLElement>("[data-pfvb-control]")?.dataset.pfvbControl ?? null;
      },
      dispatch: (event) => {
        // Single Phase 1 gateway — gestures carry real intent (execute: true).
        return dispatchControlEvent(event, { execute: true });
      },
      activateDomTarget: activateDomControlTarget,
    });
    // "activated" is factual: only a confirmation, an executed dispatch, or
    // a native DOM activation counts — no-op/blocked/deferred gateways do not.
    const reachedAction =
      outcome.action === "confirmed" ||
      (outcome.action === "dispatched" &&
        (outcome.dispatchStatus === undefined || outcome.dispatchStatus === "executed"));
    interactionCounts = {
      recognized: interactionCounts.recognized + 1,
      activated: interactionCounts.activated + (reachedAction ? 1 : 0),
      ignored:
        interactionCounts.ignored + (outcome.action === "ignored" || outcome.action === "no-target" ? 1 : 0),
    };
    const gestureName = intent.gesture.replace(/_/g, " ").toLowerCase();
    const eventLine = `${gestureName} — ${outcome.reason}`;
    const diag = { lastEvent: eventLine, counts: { ...interactionCounts } };
    // Phase 16: OPEN_PALM is advertised as "stop". With no active task the
    // cancel event is an honest gateway no-op — so "stop" falls back to
    // pausing THIS session: observable, reversible (Resume), non-destructive.
    if (
      intent.kind === "cancel" &&
      outcome.dispatchStatus === "no-op" &&
      typeof outcome.dispatchReason === "string" &&
      outcome.dispatchReason.includes("no active task")
    ) {
      userPaused = true;
      engine?.resetInProgressState();
      stopFrameWatchdog();
      setStatus({
        state: "paused",
        message: "Open palm — no active task; gesture session paused. Resume to continue.",
        detected: intent.gesture,
        ...diag,
      });
      return;
    }
    if (outcome.action === "no-target") {
      setStatus(runningStatus({ detected: intent.gesture, message: outcome.reason, ...diag }));
      return;
    }
    // dispatched / confirmed / ignored — every intent is visible in
    // lastEvent (Phase 16: a recognized-but-ignored THUMB_UP is never silent).
    setStatus(runningStatus({ detected: intent.gesture, ...diag }));
  };

  const tick = () => {
    if (disposed || state !== "running" || !recognizer || !engine) return;
    if (effectivePaused()) {
      // Paused: infer nothing, but KEEP the frame loop armed — otherwise the
      // first paused frame kills inference permanently and resume can never
      // restore it.
      scheduleNext();
      return;
    }
    const video = opts.video;
    if (video.readyState < 2) {
      scheduleNext();
      return;
    }
    // --- frame freshness (Phase 12/T3): freshness evidence was already
    // recorded by the scheduler that got us here — the rVFC callback fires
    // only on a genuinely presented frame (it wrote lastFreshFrameAt before
    // this tick), so in rVFC mode this tick IS fresh by construction. The
    // rAF fallback keeps re-reading the same picture, so THERE we require an
    // advancing media clock; past the guard we stop inferring and feed a
    // null-hand frame — a stale picture can never build or complete a
    // gesture.
    const nowMs = Date.now();
    const hasRVFC = typeof (opts.video as RVFCVideo).requestVideoFrameCallback === "function";
    if (!hasRVFC && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      lastFreshFrameAt = nowMs;
    }
    if (nowMs - lastFreshFrameAt > FRAME_STALL_GUARD_MS) {
      engine.processFrame({ landmarks: null, score: 0, t: performance.now() });
      scheduleNext();
      return;
    }
    if (frameStalled) {
      // Fresh frames resumed while this run's fences (disposed/state/
      // recognizer/engine — checked at tick entry) still hold → recover.
      frameStalled = false;
      setStatus(runningStatus({ detected: lastDetected }));
    }
    const t = performance.now();
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    let frame: GestureFrameInput = { landmarks: null, score: 0, t };
    let inferred = false;
    try {
      const result = recognizer.recognizeForVideo(video, t);
      const lm = result.landmarks?.[0] ?? null;
      const score = result.handedness?.[0]?.[0]?.score ?? 0;
      frame = { landmarks: lm, score, t };
      inferred = true;
    } catch {
      // A transient inference error is one skipped frame — never a crash.
    }
    if (inferred) {
      inferenceFailures = 0;
      if (inferenceWarned) {
        inferenceWarned = false;
        // Recovery restores the healthy "running" status and drops the
        // degraded message — one honest transition, no stale warning.
        setStatus(runningStatus({ detected: lastDetected }));
      }
    } else {
      inferenceFailures += 1;
      if (inferenceFailures === INFERENCE_FAILURE_LIMIT) {
        inferenceWarned = true;
        // One degraded emit per streak (never per-frame): the state itself
        // says "degraded", not a healthy "running" with a buried message.
        setStatus(runningStatus({ detected: null }));
      }
    }
    if (process.env.NODE_ENV !== "production") {
      const dt = performance.now() - t0;
      if (t - lastTimingLog > 2000) {
        lastTimingLog = t;
        // Development-only inference timing (never shipped to prod builds).
        console.debug(`[gesture] inference ${dt.toFixed(1)}ms`);
      }
    }
    const intent = engine.processFrame(frame);
    if (intent) handleIntent(intent);
    scheduleNext();
  };

  const scheduleNext = () => {
    if (disposed) return;
    // Fence the queued callback by the run that scheduled it: a leftover
    // frame from a stopped/lost run must never tick a newer run (it would
    // infer the same frame twice and could double-dispatch an intent).
    const scheduledForRun = startRunId;
    const video = opts.video as RVFCVideo;
    const frameCallback = () => {
      if (scheduledForRun !== startRunId) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        // rVFC fired = a new frame was presented (Phase 12/T3 primary
        // evidence). This is what the watchdog measures against — NOT
        // currentTime, which some browsers advance without new frames.
        pendingFrameCallback = null; // this handle is consumed
        lastFreshFrameAt = Date.now();
      }
      tick();
    };
    if (typeof video.requestVideoFrameCallback === "function") {
      pendingFrameCallback = video.requestVideoFrameCallback(frameCallback);
    } else if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(frameCallback);
    }
    // else: no frame scheduler available — the loop stays idle (test envs).
  };

  /** Cancel any pending rVFC (Phase 12/G): stop/unmount must not leave a
   *  live callback behind, even one the runId fence would later reject. */
  const cancelPendingFrameCallback = () => {
    const video = opts.video as RVFCVideo;
    if (
      pendingFrameCallback !== null &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      video.cancelVideoFrameCallback(pendingFrameCallback);
    }
    pendingFrameCallback = null;
  };

  const releaseAll = () => {
    cancelPendingFrameCallback(); // no frame callback may outlive this run
    stream?.getTracks().forEach((track) => {
      track.onended = null; // intentional release — never reports an unexpected failure
      track.stop();
    });
    stream = null;
    opts.video.srcObject = null;
    recognizer?.close?.();
    recognizer = null;
    engine = null;
    inferenceFailures = 0;
    inferenceWarned = false;
    if (frameWatchdog !== null) {
      // stop / camera-loss / error teardown all funnel here: the watchdog
      // interval can never outlive the run that created it (Phase 11).
      clearInterval(frameWatchdog);
      frameWatchdog = null;
    }
    frameStalled = false;
    lastVideoTime = Number.NaN;
    releaseCameraOwnership(GESTURE_OWNER);
    disableRemoteModality("gesture"); // never clears another modality's entry
  };

  /**
   * The single frame-freshness watchdog (Phase 11, Phase 12/T3) — one
   * interval per run, never two. It measures `lastFreshFrameAt`, which is
   * written ONLY by real frame-delivery evidence (rVFC presentation, or the
   * fallback's advancing media clock) — it never samples currentTime itself,
   * so a live-stream clock that advances without new frames cannot mask a
   * stall. A stall is declared only while visibly running and NOT
   * paused/hidden (background throttling is not a camera failure), once per
   * episode, and is fenced by the run that started it: a stale timeout from
   * a previous run can never touch a newer run's status.
   */
  const startFrameWatchdog = (runId: number) => {
    if (frameWatchdog !== null) return;
    frameWatchdog = setInterval(() => {
      if (disposed || runId !== startRunId || state !== "running") return;
      if (effectivePaused() || (typeof document !== "undefined" && document.hidden)) {
        lastFreshFrameAt = Date.now(); // throttling/pause gets a fresh grace window
        return;
      }
      const fresh = Date.now() - lastFreshFrameAt <= stallThresholdMs;
      if (frameStalled) {
        if (fresh) {
          // Fresh frame evidence arrived while this run's fences (disposed/
          // state — checked above) still hold → honest recovery.
          frameStalled = false;
          setStatus(runningStatus({ detected: lastDetected }));
        }
        return;
      }
      if (!fresh) {
        frameStalled = true;
        engine?.resetInProgressState(); // stale hold can never complete
        setStatus({ state: "degraded", message: FRAME_STALL_MESSAGE, detected: null });
      }
    }, FRAME_WATCHDOG_MS);
  };

  /** Pause boundaries drop the watchdog callback itself (Phase 11 req). */
  const stopFrameWatchdog = () => {
    if (frameWatchdog === null) return;
    clearInterval(frameWatchdog);
    frameWatchdog = null;
  };

  const onVisibility = () => {
    if (typeof document === "undefined" || disposed || state !== "running") return;
    if (document.hidden && !userPaused) {
      autoPaused = true;
      engine?.resetInProgressState(); // discard any in-progress gesture
      stopFrameWatchdog(); // background throttling must never read as a stall
      setStatus({ state: "paused", message: "Paused automatically (page hidden)" });
    } else if (!document.hidden && autoPaused && !userPaused) {
      autoPaused = false;
      lastFreshFrameAt = Date.now(); // grace window: hidden→visible is not a failure
      startFrameWatchdog(startRunId);
      setStatus(runningStatus({ detected: lastDetected })); // degraded re-attaches while still broken
    }
  };

  /**
   * Camera disconnection (Phase 8): rVFC stops delivering frames when the
   * track dies, so inference counters would never notice — the track's OWN
   * `ended` event is the only reliable signal. Fences: `disposed` covers
   * intentional stop (and this handler's own teardown), and the runId bound
   * at attach time means an OLDER run's track can never report against a
   * newer run.
   */
  const onCameraLost = (runId: number) => {
    if (disposed || cameraLostHandled || runId !== startRunId) return;
    cameraLostHandled = true;
    disposed = true; // teardown: no inference, no stale intents, no re-arming
    userPaused = false;
    autoPaused = false;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
    releaseAll(); // stops tracks, closes the recognizer, releases ownership
    state = "error";
    setStatus({ state: "error", message: CAMERA_LOST_MESSAGE });
  };

  const watchCameraTracks = (s: MediaStream, runId: number) => {
    s.getTracks().forEach((track) => {
      track.onended = () => onCameraLost(runId);
      // A track can die BEFORE this listener attaches (the `ended` event has
      // already fired and will never come again) — catch it at attach time.
      if (track.readyState === "ended") onCameraLost(runId);
    });
  };

  return {
    async start() {
      if (state === "running" || state === "starting") return;
      disposed = false;
      userPaused = false;
      autoPaused = false;
      // One in-flight start "owns" the pipeline: a later start() (reachable
      // only after a stop()) bumps startRunId, so a slow predecessor can
      // never come back and run a second camera/model loop behind it.
      const runId = ++startRunId;
      interactionCounts = { recognized: 0, activated: 0, ignored: 0 }; // fresh run, fresh tallies
      inferenceFailures = 0;
      inferenceWarned = false;
      cameraLostHandled = false;

      // Settings gate FIRST — disabled gesture mode never touches the camera.
      if (!opts.getEnabled()) {
        state = "error";
        setStatus({
          state: "error",
          message: "Gesture Control is turned off in settings. Turn it on to start.",
        });
        return;
      }

      // Explicit front/rear handoff — never steal the camera from PathFinder.
      if (!acquireCameraOwnership(GESTURE_OWNER, "front")) {
        const owner = getCameraOwner();
        state = "error";
        setStatus({
          state: "error",
          message: `Camera is in use by ${owner?.owner ?? "another feature"}. Stop it, then start Gesture Control.`,
        });
        return;
      }

      state = "starting";
      setStatus({ state: "starting", message: "Starting camera…" });
      try {
        const gUM =
          opts.getUserMedia ??
          navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        const acquired = await gUM({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (disposed || runId !== startRunId) {
          // stop()/restart won the race — release only what THIS run acquired.
          acquired.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = acquired;
        opts.video.srcObject = stream;
        watchCameraTracks(acquired, runId); // detect camera loss even with no frames
        await opts.video.play();
        if (disposed || runId !== startRunId) {
          acquired.getTracks().forEach((track) => track.stop());
          if (opts.video.srcObject === acquired) opts.video.srcObject = null;
          if (stream === acquired) stream = null;
          return;
        }

        enableRemoteModality("gesture");

        const loader = opts.loadRecognizer ?? defaultLoadRecognizer;
        const loaded = await loader();
        if (disposed || runId !== startRunId) {
          loaded.close?.();
          return;
        }
        recognizer = loaded;
        engine = new GestureEngine(opts.tuning);

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVisibility);
        }
        state = "running";
        // Fresh run bookkeeping for the frame-freeze watchdog (Phase 11).
        lastVideoTime = Number.NaN;
        lastFreshFrameAt = Date.now();
        frameStalled = false;
        startFrameWatchdog(runId);
        setStatus({ state: "running", message: "Gesture Control is on. Show one hand to the camera." });
        scheduleNext();
      } catch (err) {
        if (disposed || runId !== startRunId) {
          // A stop()/restart during this run already reported honestly.
          return;
        }
        releaseAll();
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
        }
        state = "error";
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission denied. Gesture Control needs the camera — allow access and try again."
            : "Could not start Gesture Control. Check the camera and internet connection (the model loads once).";
        setStatus({ state: "error", message });
      }
    },

    pause() {
      if (state !== "running") return;
      userPaused = true;
      engine?.resetInProgressState(); // no pre-pause gesture may complete across the pause
      stopFrameWatchdog(); // paused = not "supposed to be actively running"
      setStatus({ state: "paused", message: "Gesture Control paused" });
    },

    resume() {
      // pause()/auto-pause only flip the pause flags — the internal state
      // machine stays "running" ("paused" lives only in the emitted STATUS).
      // Gate on the flags, or the panel's Resume button is a permanent no-op.
      if (!effectivePaused()) return;
      userPaused = false;
      autoPaused = false;
      if (state === "running") {
        lastFreshFrameAt = Date.now(); // grace window for frames to resume
        startFrameWatchdog(startRunId);
      }
      setStatus(runningStatus({ detected: lastDetected })); // degraded re-attaches while still broken
    },

    stop() {
      if (disposed && state === "off") return;
      disposed = true;
      userPaused = false;
      autoPaused = false; // nothing to resume after stop — never resurrect a dead status
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      releaseAll();
      state = "off";
      setStatus({ state: "off", detected: null });
    },

    isRunning: () => state === "running" && !effectivePaused(),
  };
}
