/**
 * gazeAdapter.ts — MediaPipe Face Landmarker adapter for gaze-dwell control
 * (Phase 3).
 *
 * Pipeline (unchanged contract):
 *   front camera → Face Landmarker (landmarks) → GazeEngine (gaze.ts)
 *   → screen point → registered [data-pfvb-control] target → dwell intent
 *   → makeControlEvent("gaze", "dwell", {target}) → dispatchControlEvent
 *   → existing target/fusion/safety → existing Dora typed action.
 *
 * The adapter NEVER navigates routes, clicks arbitrary DOM, or calls backend
 * APIs. The dwell target resolves ONLY through the existing registry (the
 * registered control under the estimated point); an unregistered or absent
 * target is an honest no-op.
 *
 * Camera lifecycle mirrors gestureAdapter.ts exactly:
 *  - getUserMedia ONLY inside start() (explicit Start tap; never at launch).
 *  - FRONT camera through the ownership registry — PathFinder (rear) or
 *    Gesture Control (front) holding the camera blocks Gaze start honestly.
 *  - stop() stops tracks, closes the landmarker, releases ownership and
 *    disables the "gaze" modality; unmount and settings-off do the same.
 *  - document.hidden pauses inference until visible.
 *
 * Performance: MediaPipe lazy-imported ONLY on start; main thread with
 * requestVideoFrameCallback (rAF fallback) and a 1-in-2 frame processing
 * schedule (dwell is slow — precision per frame is not needed); raw
 * landmarks stay in engine-local state, never in React state; inference
 * timing logged in development builds only.
 *
 * Privacy: everything on-device. No frames, landmarks, gaze traces or
 * calibration coordinates are ever uploaded, stored, or persisted; no face
 * recognition, no authentication, no identity.
 *
 * Asset hosting (documented decision, same policy as Gesture Control): the
 * WASM runtime is version-locked to the pinned npm package on jsDelivr and
 * the face model uses Google's official versioned URL; both overridable via
 * NEXT_PUBLIC_ env for self-hosting without code changes.
 */

import type { FaceLandmarker } from "@mediapipe/tasks-vision";

import { dispatchControlEvent, disableRemoteModality, enableRemoteModality } from "./dispatch";
import {
  GazeEngine,
  type GazeFrameInput,
  type GazeIntent,
  type GazeTuning,
} from "./gaze";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
} from "./cameraOwnership";
import { getControlTarget } from "./targets";
import { activateDomControlTarget } from "./domTargets";
import {
  makeControlEvent,
  type ControlEvent,
} from "./types";

const WASM_URL =
  process.env.NEXT_PUBLIC_MEDIAPIPE_WASM_URL ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.19/wasm";
const MODEL_URL =
  process.env.NEXT_PUBLIC_FACE_LANDMARKER_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export type GazeControlState =
  | "off"
  | "starting"
  | "calibrating"
  | "running"
  | "paused"
  | "error";

export interface GazeStatus {
  state: GazeControlState;
  message?: string;
  /** Calibration progress while calibrating (step 0..3, progress 0..1). */
  calibration?: { step: number; corner: string; progress: number };
  /** Last gazed target label-ish id (changes only — never per-frame). */
  target?: string | null;
  /** Phase 16: what happened to the last completed dwell (never silent). */
  lastEvent?: string;
}

interface LandmarkerLike {
  detectForVideo: (
    video: HTMLVideoElement,
    timestamp: number
  ) => { faceLandmarks?: Array<Array<{ x: number; y: number; z?: number }>> };
  close?: () => void;
}

type LandmarkerLoader = (delegate: "GPU" | "CPU") => Promise<LandmarkerLike>;

async function defaultLoadLandmarker(delegate: "GPU" | "CPU"): Promise<LandmarkerLike> {
  const vision = await import("@mediapipe/tasks-vision");
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  return (await vision.FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO" as const,
    numFaces: 1, // V1: one face — lower CPU, fewer false positives
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  })) as unknown as LandmarkerLike;
}

export interface GazeIntentDeps {
  getFocusedGazeTargetId: (point: { x: number; y: number }) => string | null;
  dispatch: (event: ControlEvent) => { status?: string; reason?: string } | null | void;
  /** Phase 16: native activation of a whitelisted DOM control (optional —
   *  omitted → the pre-Phase-16 no-target behaviour is kept). */
  activateDomTarget?: (id: string) => { activated: boolean; label?: string; reason?: string };
}

export interface GazeIntentOutcome {
  type: "dwell" | null;
  action: "dispatched" | "no-target" | "ignored";
  reason: string;
  /** Phase 16: the gateway's own status/reason when a dispatch happened. */
  dispatchStatus?: string;
  dispatchReason?: string;
}

/**
 * Maps one dwell intent onto the existing control pipeline. Pure w.r.t. its
 * inputs (deps injected) so gating is deterministically testable:
 *  - unregistered/absent target → Phase 16 fall back to natively activating
 *    the whitelisted DOM control under the dwell (same path as a mouse
 *    click); with neither → honest no-target no-op (never guessed)
 *  - registered target → makeControlEvent("gaze","dwell") → dispatch gateway,
 *    with the gateway's own status/reason surfaced in the outcome
 */
export function handleGazeIntent(
  intent: GazeIntent,
  deps: GazeIntentDeps
): GazeIntentOutcome {
  if (!intent.targetId || !getControlTarget(intent.targetId)) {
    if (intent.targetId && deps.activateDomTarget) {
      const activation = deps.activateDomTarget(intent.targetId);
      if (activation.activated) {
        return {
          type: "dwell",
          action: "dispatched",
          reason: `dwell activated native control (${activation.label ?? intent.targetId})`,
          dispatchStatus: "executed",
          dispatchReason: "native DOM activation (same path as a mouse click)",
        };
      }
      return {
        type: "dwell",
        action: "no-target",
        reason: `dwell on "${intent.targetId}" — ${activation.reason ?? "not activatable"}`,
      };
    }
    return {
      type: "dwell",
      action: "no-target",
      reason: "dwell on unregistered/absent target — no action (never guessed)",
    };
  }
  const event = makeControlEvent("gaze", "dwell", {
    target: { id: intent.targetId },
    confidence: intent.confidence,
  });
  const result = deps.dispatch(event);
  return {
    type: "dwell",
    action: "dispatched",
    reason: "dispatched via gateway",
    ...(result && typeof result === "object" && "status" in result
      ? { dispatchStatus: result.status ?? undefined, dispatchReason: result.reason ?? undefined }
      : {}),
  };
}

// ---------------------------------------------------------------------------

export interface GazeControllerOptions {
  video: HTMLVideoElement;
  onStatus: (status: GazeStatus) => void;
  /** Settings gate — must read the persisted store; false → never start. */
  getEnabled: () => boolean;
  /** Test seams (default: real MediaPipe + real getUserMedia). The loader
   *  receives the requested delegate ("GPU" first, "CPU" on recovery). */
  loadLandmarker?: LandmarkerLoader;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** DOM hook for tests: resolve target id under a normalized screen point. */
  getFocusedGazeTargetId?: (point: { x: number; y: number }) => string | null;
  tuning?: Partial<GazeTuning>;
}

export interface GazeController {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  /** Restart the 4-point session calibration (running only). */
  recalibrate: () => void;
  isRunning: () => boolean;
}

export function createGazeController(opts: GazeControllerOptions): GazeController {
  const GAZE_OWNER = "gaze-control";

  let state: GazeControlState = "off";
  let stream: MediaStream | null = null;
  let landmarker: LandmarkerLike | null = null;
  let engine: GazeEngine | null = null;
  let disposed = false;
  let userPaused = false;
  let autoPaused = false;
  let frameCounter = 0;
  let lastTarget: string | null = null;
  let lastTimingLog = 0;
  let lastCalibrationKey = "";
  let consecutiveInferenceFailures = 0;
  let cpuRecoveryAttempted = false;

  const setStatus = (status: GazeStatus) => {
    if (status.target !== undefined) lastTarget = status.target;
    opts.onStatus(status);
  };

  const effectivePaused = () => userPaused || autoPaused;

  const resolveTargetId = (point: { x: number; y: number }): string | null => {
    if (opts.getFocusedGazeTargetId) return opts.getFocusedGazeTargetId(point);
    if (typeof document === "undefined") return null;
    const el = document.elementFromPoint(
      point.x * window.innerWidth,
      point.y * window.innerHeight
    ) as HTMLElement | null;
    return el?.closest<HTMLElement>("[data-pfvb-control]")?.dataset.pfvbControl ?? null;
  };

  const processFrame = (t: number) => {
    if (!landmarker || !engine) return;
    // Conservative schedule: dwell is slow — every 2nd frame is enough.
    frameCounter += 1;
    if (frameCounter % 2 !== 0) return;
    const video = opts.video;
    let input: GazeFrameInput = { landmarks: null, score: 0, t };
    try {
      const t0 = performance.now();
      const result = landmarker.detectForVideo(video, t);
      if (process.env.NODE_ENV !== "production") {
        const faceCount = result.faceLandmarks?.length ?? 0;
        if (t - lastTimingLog > 2000) {
          lastTimingLog = t;
          // Development-only diagnostics: counts and flags ONLY — never raw
          // landmarks, frames, or gaze history.
          console.debug(
            `[gaze] ${(performance.now() - t0).toFixed(1)}ms face=%s landmarkCount=%s inferenceFailures=%d`,
            faceCount > 0 ? "yes" : "no",
            faceCount > 0 ? result.faceLandmarks![0].length : 0,
            consecutiveInferenceFailures
          );
        }
      }
      const lm = result.faceLandmarks?.[0] ?? null;
      input = { landmarks: lm, score: lm ? 1 : 0, t };
      consecutiveInferenceFailures = 0;
    } catch (err) {
      // Inference errors are NEVER allowed to silently stall calibration:
      // count them and recover on the CPU delegate when the GPU keeps failing.
      consecutiveInferenceFailures += 1;
      if (process.env.NODE_ENV !== "production") {
        console.debug(`[gaze] inference failure #${consecutiveInferenceFailures}:`, String(err).slice(0, 120));
      }
      if (consecutiveInferenceFailures >= 5) {
        if (!cpuRecoveryAttempted) {
          cpuRecoveryAttempted = true;
          landmarker?.close?.(); // clean up the failing GPU instance
          landmarker = null;
          setStatus({
            state: "calibrating",
            message: "Switching gaze processing to CPU mode (this device's GPU inference failed)…",
          });
          void (async () => {
            try {
              const loader = opts.loadLandmarker ?? defaultLoadLandmarker;
              landmarker = await loader("CPU");
              consecutiveInferenceFailures = 0;
            } catch (recoverErr) {
              releaseAll();
              state = "error";
              setStatus({
                state: "error",
                message:
                  "Gaze inference is not working on this device (GPU and CPU failed). " +
                  String(recoverErr).slice(0, 100),
              });
            }
          })();
        } else {
          // CPU recovery was already tried and inference STILL fails — surface
          // an honest error instead of retrying forever. The loop self-stops
          // because "error" is not a processing state.
          releaseAll();
          state = "error";
          setStatus({
            state: "error",
            message:
              "Gaze inference is not working on this device (GPU and CPU failed). " +
              String(err).slice(0, 100),
          });
        }
      }
    }

    // The failure handler may have released everything (recovery exhausted)
    // — never touch the engine afterwards.
    if (!engine) return;
    if (engine.isCalibrating) {
      const progress = engine.calibrate(input);
      if (progress) {
        const key = `${progress.step}:${progress.corner}:${Math.round(progress.progress * 20)}`;
        if (key !== lastCalibrationKey) {
          lastCalibrationKey = key;
          setStatus({
            state: "calibrating",
            calibration: { step: progress.step, corner: progress.corner, progress: progress.progress },
          });
        }
      } else {
        // calibration complete → control begins
        lastCalibrationKey = "";
        setStatus({ state: "running", target: null });
      }
      return;
    }

    const point = engine.estimate(input);
    const targetId = point ? resolveTargetId(point) : null;
    const intent = engine.updateDwell(targetId, point?.confidence ?? 0, t);
    if (intent) {
      const outcome = handleGazeIntent(intent, {
        getFocusedGazeTargetId: () => intent.targetId,
        dispatch: (event) => dispatchControlEvent(event, { execute: true }),
        activateDomTarget: activateDomControlTarget,
      });
      if (outcome.action === "dispatched") {
        setStatus({ state: "running", target: intent.targetId, lastEvent: outcome.reason });
      } else {
        setStatus({ state: "running", target: null, message: outcome.reason, lastEvent: outcome.reason });
      }
    } else if (targetId !== lastTarget) {
      setStatus({ state: "running", target: targetId });
    }
  };

  const tick = () => {
    // The loop must process frames in BOTH calibrating and running states —
    // gating on "running" alone would stall calibration forever (the real
    // Vivo device bug: progress pinned at 0%).
    if (
      disposed ||
      effectivePaused() ||
      (state !== "running" && state !== "calibrating")
    ) {
      return;
    }
    const video = opts.video;
    if (video.readyState < 2) {
      scheduleNext();
      return;
    }
    processFrame(performance.now());
    scheduleNext();
  };

  const scheduleNext = () => {
    if (disposed) return;
    const video = opts.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof video.requestVideoFrameCallback === "function") {
      video.requestVideoFrameCallback(() => tick());
    } else if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => tick());
    }
    // else: no frame scheduler available — the loop stays idle (test envs).
  };

  const releaseAll = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    opts.video.srcObject = null;
    landmarker?.close?.();
    landmarker = null;
    engine = null;
    releaseCameraOwnership(GAZE_OWNER);
    disableRemoteModality("gaze"); // never clears another modality's entry
  };

  const onVisibility = () => {
    if (typeof document === "undefined" || disposed || state === "off") return;
    if (document.hidden && !userPaused && (state === "running" || state === "calibrating")) {
      autoPaused = true;
      setStatus({ state: "paused", message: "Paused automatically (page hidden)" });
    } else if (!document.hidden && autoPaused && !userPaused) {
      autoPaused = false;
      // resume where we were: calibration continues or control resumes
      if (engine?.isCalibrating) {
        setStatus({ state: "calibrating", calibration: { step: 0, corner: "top-left", progress: 0 } });
      } else {
        setStatus({ state: "running", target: lastTarget });
      }
    }
  };

  return {
    async start() {
      if (state === "running" || state === "starting" || state === "calibrating") return;
      disposed = false;
      userPaused = false;
      autoPaused = false;
      frameCounter = 0;
      lastCalibrationKey = "";
      consecutiveInferenceFailures = 0;
      cpuRecoveryAttempted = false;

      // Settings gate FIRST — disabled gaze mode never touches the camera.
      if (!opts.getEnabled()) {
        state = "error";
        setStatus({
          state: "error",
          message: "Gaze Control is turned off in settings. Turn it on to start.",
        });
        return;
      }

      // Explicit ownership handoff — never steal PathFinder's or Gesture's camera.
      if (!acquireCameraOwnership(GAZE_OWNER, "front")) {
        const owner = getCameraOwner();
        state = "error";
        setStatus({
          state: "error",
          message: `Camera is in use by ${owner?.owner ?? "another feature"}. Stop it, then start Gaze Control.`,
        });
        return;
      }

      state = "starting";
      setStatus({ state: "starting", message: "Starting camera…" });
      try {
        const gUM =
          opts.getUserMedia ??
          navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        stream = await gUM({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        opts.video.srcObject = stream;
        await opts.video.play();

        enableRemoteModality("gaze");

        const loader = opts.loadLandmarker ?? defaultLoadLandmarker;
        landmarker = await loader("GPU");
        engine = new GazeEngine(opts.tuning);
        engine.startCalibration(); // every session starts with a fresh calibration

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVisibility);
        }
        state = "calibrating";
        setStatus({
          state: "calibrating",
          message: "Look at each highlighted corner until it advances.",
          calibration: { step: 0, corner: "top-left", progress: 0 },
        });
        scheduleNext();
      } catch (err) {
        releaseAll();
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
        }
        state = "error";
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission denied. Gaze Control needs the camera — allow access and try again."
            : "Could not start Gaze Control. Check the camera and internet connection (the model loads once).";
        setStatus({ state: "error", message });
      }
    },

    pause() {
      if (state !== "running" && state !== "calibrating") return;
      userPaused = true;
      setStatus({ state: "paused", message: "Gaze Control paused" });
    },

    resume() {
      if (state !== "paused") return;
      userPaused = false;
      autoPaused = false;
      if (engine?.isCalibrating) {
        state = "calibrating";
        setStatus({ state: "calibrating", calibration: { step: 0, corner: "top-left", progress: 0 } });
      } else {
        state = "running";
        setStatus({ state: "running", target: lastTarget });
      }
    },

    stop() {
      if (disposed && state === "off") return;
      disposed = true;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      releaseAll();
      state = "off";
      setStatus({ state: "off", target: null });
    },

    recalibrate() {
      if (!engine || (state !== "running" && state !== "calibrating")) return;
      engine.startCalibration();
      state = "calibrating";
      lastCalibrationKey = "";
      setStatus({
        state: "calibrating",
        message: "Look at each highlighted corner until it advances.",
        calibration: { step: 0, corner: "top-left", progress: 0 },
      });
    },

    isRunning: () => (state === "running" || state === "calibrating") && !effectivePaused(),
  };
}
