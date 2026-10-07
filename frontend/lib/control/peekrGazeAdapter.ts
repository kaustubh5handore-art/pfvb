/**
 * peekrGazeAdapter.ts — Peekr-backed gaze controller (Phase 3 integration).
 *
 * Architecture (UNCHANGED contract):
 *   Peekr (camera + FaceMesh + ONNX worker + Kalman + 9-point calibration fit)
 *     → calibrated screen point (px)
 *     → registered [data-pfvb-control] target (existing registry)
 *     → GazeEngine.updateDwell (existing dwell/cooldown/re-arm — gaze.ts)
 *     → makeControlEvent("gaze", "dwell", {target})
 *     → dispatchControlEvent (existing gateway/safety)
 *     → existing Dora action seam.
 *
 * Peekr owns: webcam acquisition (facingMode user), MediaPipe FaceMesh, the
 * ONNX gaze model (worker inference), Kalman smoothing, and the 9-point
 * calibration MATH (calculateCoefficients/moveCalibratedDot). PFVB owns:
 * camera ownership gating, target resolution, dwell/cooldown/re-arm,
 * safety, dispatch, UI.
 *
 * Camera: Peekr's initEyeTracking performs its own getUserMedia on the video
 * element PFVB passes in — PFVB acquires the ownership claim FIRST (refusing
 * while PathFinder/Gesture hold the camera) and releases it by stopping the
 * very stream Peekr attached to that element.
 *
 * Privacy: all inference is local (FaceMesh wasm + ONNX wasm, no server);
 * no frames, landmarks, or gaze points are stored — only the fitted
 * calibration parameters live in memory for the session.
 */

import {
  GazeEngine,
  type GazeIntent,
  type GazeTuning,
} from "./gaze";
import { dispatchControlEvent } from "./dispatch";
import { getControlTarget } from "./targets";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
} from "./cameraOwnership";
import { handleGazeIntent } from "./gazeAdapter";
import {
  makeControlEvent,
  type ControlEvent,
} from "./types";
import { setEnabledRemoteModalities } from "./dispatch";

const FACE_MESH_SCRIPT_URL =
  process.env.NEXT_PUBLIC_FACE_MESH_SCRIPT_URL ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/face_mesh.js";

/** Peekr's 9-point calibration geometry (identical values to our grid). */
export const PEEKR_CALIBRATION_TARGETS = [
  { name: "top-left", x: 0.1, y: 0.1 },
  { name: "top-center", x: 0.5, y: 0.1 },
  { name: "top-right", x: 0.9, y: 0.1 },
  { name: "center-left", x: 0.1, y: 0.5 },
  { name: "center", x: 0.5, y: 0.5 },
  { name: "center-right", x: 0.9, y: 0.5 },
  { name: "bottom-left", x: 0.1, y: 0.9 },
  { name: "bottom-center", x: 0.5, y: 0.9 },
  { name: "bottom-right", x: 0.9, y: 0.9 },
] as const;

const SAMPLES_PER_POINT = 30;
const INIT_TIMEOUT_MS = 30000;
const STALE_GAZE_MS = 600;

export type PeekrGazeState =
  | "off"
  | "starting"
  | "calibrating"
  | "running"
  | "paused"
  | "error";

export interface PeekrGazeStatus {
  state: PeekrGazeState;
  message?: string;
  /** Calibration progress while calibrating (step 0..8, progress 0..1). */
  calibration?: { step: number; corner: string; progress: number };
  /** Last resolved registered target id (changes only — never per-frame). */
  target?: string | null;
}

interface PeekrCoreLike {
  initEyeTracking: (config: {
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    leftEyeCanvas: HTMLCanvasElement;
    rightEyeCanvas: HTMLCanvasElement;
    onReady: () => void;
    onGaze: (gaze: any) => void;
  }) => void;
  runEyeTracking: () => void;
  stopEyeTracking: () => void;
  applyFilter: (x: number, y: number) => [number, number];
}

interface PeekrCalibrationMathLike {
  calculateCoefficients: (distToScreen: number) => { coef_x: number; coef_y: number };
  moveCalibratedDot: (
    rawX: number,
    rawY: number,
    distToScreen: number,
    xIntercept: number,
    yIntercept: number
  ) => number[];
}

export interface PeekrIntentDeps {
  getFocusedGazeTargetId: (point: { x: number; y: number }) => string | null;
  dispatch: (event: ControlEvent) => unknown;
}

export interface PeekrIntentOutcome {
  type: "dwell" | null;
  action: "dispatched" | "no-target" | "ignored";
  reason: string;
}

/**
 * Maps one dwell intent onto the existing control pipeline (same contract as
 * gazeAdapter.handleGazeIntent): unregistered/absent target → honest no-op;
 * registered target → makeControlEvent("gaze","dwell") → dispatch gateway.
 */
export function handlePeekrDwellIntent(
  intent: GazeIntent,
  deps: PeekrIntentDeps
): PeekrIntentOutcome {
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

export interface PeekrGazeControllerOptions {
  /** The panel's preview video element (Peekr attaches its stream here). */
  video: HTMLVideoElement;
  onStatus: (status: PeekrGazeStatus) => void;
  /** Settings gate — must read the persisted store; false → never start. */
  getEnabled: () => boolean;
  /** Test seams (default: real CDN FaceMesh script + real vendored Peekr). */
  loadFaceMeshScript?: () => Promise<void>;
  peekrCore?: PeekrCoreLike;
  peekrCalibration?: PeekrCalibrationMathLike;
  getFocusedGazeTargetId?: (point: { x: number; y: number }) => string | null;
  dwellEngine?: GazeEngine;
  tuning?: Partial<GazeTuning>;
}

export interface PeekrGazeController {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  recalibrate: () => void;
  isRunning: () => boolean;
}

interface FitParams {
  distToScreen: number;
  xIntercept: number;
  yIntercept: number;
}

interface CornerSample {
  raw: [number, number];
  target: { x: number; y: number };
}

/**
 * Closed-form per-axis least squares over a distance grid — the deterministic
 * equivalent of Peekr's gradient-descent fit for (distToScreen, xIntercept,
 * yIntercept), evaluated with Peekr's own moveCalibratedDot mapping.
 */
export function fitCalibration(
  samples: CornerSample[],
  calibrationMath: PeekrCalibrationMathLike,
  viewport: { width: number; height: number }
): FitParams {
  const distances = [30, 40, 50, 60, 70, 80, 100, 120, 160, 200];
  let best: FitParams | null = null;
  let bestError = Infinity;
  for (const distToScreen of distances) {
    // least squares per axis: pred = slope*(raw)+intercept (rawX centered)
    let n = 0;
    let sxX = 0;
    let sxxX = 0;
    let sxT = 0;
    let sxxT = 0;
    let syY = 0;
    let syyY = 0;
    let syT = 0;
    let syyT = 0;
    for (const { raw, target } of samples) {
      const centered = raw[0] - 0.5;
      n += 1;
      sxX += centered;
      sxxX += centered * centered;
      sxT += target.x;
      sxxT += centered * target.x;
      syY += raw[1];
      syyY += raw[1] * raw[1];
      syT += target.y;
      syyT += raw[1] * target.y;
    }
    const denomX = n * sxxX - sxX * sxX;
    const denomY = n * syyY - syY * syY;
    if (Math.abs(denomX) < 1e-9 || Math.abs(denomY) < 1e-9) continue;
    const slopeX = (n * sxxT - sxX * sxT) / denomX;
    const xiX = (sxT - slopeX * sxX) / n;
    const slopeY = (n * syyT - syY * syT) / denomY;
    const yiY = (syT - slopeY * syY) / n;
    // convert into Peekr's form: moveCalibratedDot applies
    // coef*(rawX-0.5)+xIntercept and coef*rawY+yIntercept
    const xIntercept = xiX + slopeX * 0.5;
    const yIntercept = yiY;
    let err = 0;
    for (const { raw, target } of samples) {
      const px = calibrationMath.moveCalibratedDot(raw[0], raw[1], distToScreen, xIntercept, yIntercept);
      err += Math.hypot(
        px[0] - target.x * viewport.width,
        px[1] - target.y * viewport.height
      );
    }
    if (err < bestError) {
      bestError = err;
      best = { distToScreen, xIntercept, yIntercept };
    }
  }
  return best ?? { distToScreen: 60, xIntercept: 0, yIntercept: 0 };
}

export function createPeekrGazeController(
  opts: PeekrGazeControllerOptions
): PeekrGazeController {
  const GAZE_OWNER = "peekr-gaze";

  let state: PeekrGazeState = "off";
  let engine: GazeEngine | null = null;
  let disposed = false;
  let userPaused = false;
  let autoPaused = false;
  let lastGazeAt = 0;
  let lastTarget: string | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let fit: FitParams | null = null;
  // calibration sampling state (lives on the closure — one controller per page)
  let calibrationStep = 0;
  let calibrationRawSamples: Array<[number, number]> = [];
  let calibrationFitSamples: CornerSample[] = [];

  const core = () => opts.peekrCore;
  const calibrationMath = () =>
    opts.peekrCalibration ?? peekrCalibrationMath;

  const setStatus = (status: PeekrGazeStatus) => {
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

  const onGaze = (gaze: any) => {
    if (!engine || disposed || userPaused || autoPaused) return;
    if (state === "calibrating") {
      // calibration sampling: the adapter collects Peekr's RAW output while
      // the panel shows the target; the fit runs after all 9 corners.
      const cpu = gaze?.output?.cpuData;
      if (!cpu || cpu.length < 2 || ![cpu[0], cpu[1]].every(Number.isFinite)) return;
      calibrationRawSamples.push([cpu[0], cpu[1]]);
      if (calibrationRawSamples.length >= SAMPLES_PER_POINT) {
        const avgX = calibrationRawSamples.reduce((s, d) => s + d[0], 0) / calibrationRawSamples.length;
        const avgY = calibrationRawSamples.reduce((s, d) => s + d[1], 0) / calibrationRawSamples.length;
        calibrationFitSamples.push({
          raw: [avgX, avgY],
          target: { ...PEEKR_CALIBRATION_TARGETS[calibrationStep] },
        });
        calibrationRawSamples = [];
        calibrationStep += 1;
        if (calibrationStep >= PEEKR_CALIBRATION_TARGETS.length) {
          fit = fitCalibration(
            calibrationFitSamples,
            calibrationMath(),
            { width: window.innerWidth, height: window.innerHeight }
          );
          state = "running";
          setStatus({
            state: "running",
            message: "Gaze Control is on. Calibration complete.",
            target: null,
          });
        } else {
          setStatus({
            state: "calibrating",
            calibration: {
              step: calibrationStep,
              corner: PEEKR_CALIBRATION_TARGETS[calibrationStep].name,
              progress: 0,
            },
          });
        }
      }
      return;
    }
    if (state !== "running" || !fit) return;

    // calibrated screen point (px), clamped to the viewport
    const raw = gaze?.output?.cpuData;
    if (!raw || raw.length < 2 || ![raw[0], raw[1]].every(Number.isFinite)) {
      engine.updateDwell(null, 0, Date.now()); // invalid frame → cancel dwell
      return;
    }
    let px: number[];
    try {
      px = calibrationMath().moveCalibratedDot(
        raw[0],
        raw[1],
        fit.distToScreen,
        fit.xIntercept,
        fit.yIntercept
      );
    } catch {
      return; // one bad mapping is one skipped frame
    }
    const nx = Math.min(1, Math.max(0, px[0] / window.innerWidth));
    const ny = Math.min(1, Math.max(0, px[1] / window.innerHeight));
    const targetId = resolveTargetId({ x: nx, y: ny });
    const intent = engine.updateDwell(targetId, 0.9, Date.now());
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

  // stale-gaze watchdog: no fresh gaze → cancel dwell honestly
  const startWatchdog = () => {
    if (watchdog !== null) return;
    watchdog = setInterval(() => {
      if (!engine || disposed || userPaused || autoPaused) return;
      if (Date.now() - lastGazeAt > STALE_GAZE_MS) {
        engine.updateDwell(null, 0, Date.now());
      }
    }, 250);
  };

  const stopWatchdog = () => {
    if (watchdog !== null) {
      clearInterval(watchdog);
      watchdog = null;
    }
  };

  const releaseAll = () => {
    // Peekr attached its own stream to OUR video element — release it here.
    const video = opts.video;
    if (video && video.srcObject) {
      (video.srcObject as MediaStream).getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    }
    releaseCameraOwnership(GAZE_OWNER);
    setEnabledRemoteModalities([]);
  };

  const onVisibility = () => {
    if (typeof document === "undefined" || disposed || state === "off") return;
    if (document.hidden && !userPaused && (state === "running" || state === "calibrating")) {
      autoPaused = true;
      core()?.stopEyeTracking();
      setStatus({ state: "paused", message: "Paused automatically (page hidden)" });
    } else if (!document.hidden && autoPaused && !userPaused) {
      autoPaused = false;
      core()?.runEyeTracking();
      state = engine?.isCalibrating ? "calibrating" : "running";
      setStatus({ state, target: lastTarget });
    }
  };

  return {
    async start() {
      if (state === "running" || state === "starting" || state === "calibrating") return;
      disposed = false;
      userPaused = false;
      autoPaused = false;
      calibrationStep = 0;
      calibrationRawSamples = [];
      calibrationFitSamples = [];

      // Settings gate FIRST — disabled gaze mode never touches the camera.
      if (!opts.getEnabled()) {
        state = "error";
        setStatus({
          state: "error",
          message: "Gaze Control is turned off in settings. Turn it on to start.",
        });
        return;
      }

      // Explicit ownership handoff — never steal PathFinder's/Gesture's camera.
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
      setStatus({ state: "starting", message: "Loading gaze engine and camera…" });
      try {
        if (opts.loadFaceMeshScript) {
          await opts.loadFaceMeshScript();
        } else {
          await loadFaceMeshScript();
        }
        const coreModule = await loadPeekrModules();
        engine = opts.dwellEngine ?? new GazeEngine(opts.tuning);

        const canvas = document.createElement("canvas");
        const leftEyeCanvas = document.createElement("canvas");
        leftEyeCanvas.width = 128;
        leftEyeCanvas.height = 128;
        const rightEyeCanvas = document.createElement("canvas");
        rightEyeCanvas.width = 128;
        rightEyeCanvas.height = 128;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const timeout = setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error("Peekr init timed out"));
            }
          }, INIT_TIMEOUT_MS);
          coreModule.initEyeTracking({
            video: opts.video,
            canvas,
            leftEyeCanvas,
            rightEyeCanvas,
            onReady: () => {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              resolve();
            },
            onGaze,
          });
        });

        setEnabledRemoteModalities(["gaze"]);
        coreModule.runEyeTracking();

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVisibility);
        }
        state = "calibrating";
        setStatus({
          state: "calibrating",
          message: "Look at each highlighted target until it advances.",
          calibration: { step: 0, corner: PEEKR_CALIBRATION_TARGETS[0].name, progress: 0 },
        });
        lastGazeAt = Date.now();
        startWatchdog();
      } catch (err) {
        releaseAll();
        stopWatchdog();
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
        }
        state = "error";
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission denied. Gaze Control needs the camera — allow access and try again."
            : `Could not start Gaze Control: ${String((err as Error)?.message ?? err).slice(0, 140)}`;
        setStatus({ state: "error", message });
      }
    },

    pause() {
      if (state !== "running" && state !== "calibrating") return;
      userPaused = true;
      core()?.stopEyeTracking();
      setStatus({ state: "paused", message: "Gaze Control paused" });
    },

    resume() {
      if (state !== "paused") return;
      userPaused = false;
      autoPaused = false;
      const resumingToCalibration = engine?.isCalibrating === true;
      core()?.runEyeTracking();
      state = resumingToCalibration ? "calibrating" : "running";
      setStatus({ state, target: lastTarget });
    },

    stop() {
      if (disposed && state === "off") return;
      disposed = true;
      stopWatchdog();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      try {
        core()?.stopEyeTracking();
      } catch {
        /* best-effort */
      }
      releaseAll();
      engine = null;
      fit = null;
      state = "off";
      setStatus({ state: "off", target: null });
    },

    recalibrate() {
      if (state !== "running" && state !== "calibrating") return;
      state = "calibrating";
      calibrationStep = 0;
      calibrationRawSamples = [];
      calibrationFitSamples = [];
      fit = null;
      setStatus({
        state: "calibrating",
        message: "Look at each highlighted target until it advances.",
        calibration: { step: 0, corner: PEEKR_CALIBRATION_TARGETS[0].name, progress: 0 },
      });
    },

    isRunning: () => (state === "running" || state === "calibrating") && !effectivePaused(),
  };

  function loadFaceMeshScript(): Promise<void> {
    if (typeof document === "undefined") return Promise.resolve();
    if (document.querySelector(`script[src="${FACE_MESH_SCRIPT_URL}"]`)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = FACE_MESH_SCRIPT_URL;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load the MediaPipe FaceMesh script"));
      document.head.appendChild(script);
    });
  }

  function loadPeekrModules(): Promise<PeekrCoreLike> {
    if (opts.peekrCore) return Promise.resolve(opts.peekrCore);
    return import("./peekr/core.js").then((m) => m as unknown as PeekrCoreLike);
  }
}

// Vendored Peekr calibration math (thin re-export used by the adapter above).
import * as peekrCalibrationMath from "./peekr/calibration.js";
