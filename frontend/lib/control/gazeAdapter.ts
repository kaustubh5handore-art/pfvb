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

import { dispatchControlEvent } from "./dispatch";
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
import {
  makeControlEvent,
  type ControlEvent,
} from "./types";
import { setEnabledRemoteModalities } from "./dispatch";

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
}

interface LandmarkerLike {
  detectForVideo: (
    video: HTMLVideoElement,
    timestamp: number
  ) => { faceLandmarks?: Array<Array<{ x: number; y: number; z?: number }>> };
  close?: () => void;
}

type LandmarkerLoader = () => Promise<LandmarkerLike>;

async function defaultLoadLandmarker(): Promise<LandmarkerLike> {
  const vision = await import("@mediapipe/tasks-vision");
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  const options = (delegate: "GPU" | "CPU") => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO" as const,
    numFaces: 1, // V1: one face — lower CPU, fewer false positives
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
  try {
    // Prefer the GPU delegate; fall back to CPU on unsupported devices.
    return (await vision.FaceLandmarker.createFromOptions(fileset, options("GPU"))) as unknown as LandmarkerLike;
  } catch {
    return (await vision.FaceLandmarker.createFromOptions(fileset, options("CPU"))) as unknown as LandmarkerLike;
  }
}

export interface GazeIntentDeps {
  getFocusedGazeTargetId: (point: { x: number; y: number }) => string | null;
  dispatch: (event: ControlEvent) => unknown;
}

export interface GazeIntentOutcome {
  type: "dwell" | null;
  action: "dispatched" | "no-target" | "ignored";
  reason: string;
}

/**
 * Maps one dwell intent onto the existing control pipeline. Pure w.r.t. its
 * inputs (deps injected) so gating is deterministically testable:
 *  - unregistered/absent target → honest no-target no-op (never guessed)
 *  - registered target → makeControlEvent("gaze","dwell") → dispatch gateway
 */
export function handleGazeIntent(
  intent: GazeIntent,
  deps: GazeIntentDeps
): GazeIntentOutcome {
  if (!intent.targetId || !getControlTarget(intent.targetId)) {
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
  deps.dispatch(event);
  return { type: "dwell", action: "dispatched", reason: "dispatched via gateway" };
}

// ---------------------------------------------------------------------------

export interface GazeControllerOptions {
  video: HTMLVideoElement;
  onStatus: (status: GazeStatus) => void;
  /** Settings gate — must read the persisted store; false → never start. */
  getEnabled: () => boolean;
  /** Test seams (default: real MediaPipe + real getUserMedia). */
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
      if (process.env.NODE_ENV !== "production" && t - lastTimingLog > 2000) {
        lastTimingLog = t;
        // Development-only inference timing (never shipped to prod builds).
        console.debug(`[gaze] inference ${(performance.now() - t0).toFixed(1)}ms`);
      }
      const lm = result.faceLandmarks?.[0] ?? null;
      input = { landmarks: lm, score: lm ? 1 : 0, t };
    } catch {
      // A transient inference error is one skipped frame — never a crash.
    }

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
      });
      if (outcome.action === "dispatched") {
        setStatus({ state: "running", target: intent.targetId });
      } else {
        setStatus({ state: "running", target: null, message: outcome.reason });
      }
    } else if (targetId !== lastTarget) {
      setStatus({ state: "running", target: targetId });
    }
  };

  const tick = () => {
    if (disposed || state !== "running" || effectivePaused()) return;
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
    setEnabledRemoteModalities([]);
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

        setEnabledRemoteModalities(["gaze"]);

        const loader = opts.loadLandmarker ?? defaultLoadLandmarker;
        landmarker = await loader();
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
