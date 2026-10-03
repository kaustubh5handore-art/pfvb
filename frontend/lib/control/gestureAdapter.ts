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
import { dispatchControlEvent } from "./dispatch";
import { getControlTarget } from "./targets";
import {
  makeControlEvent,
  type ControlEvent,
  type ControlEventType,
} from "./types";
import { setEnabledRemoteModalities } from "./dispatch";

const WASM_URL =
  process.env.NEXT_PUBLIC_MEDIAPIPE_WASM_URL ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.19/wasm";
const MODEL_URL =
  process.env.NEXT_PUBLIC_GESTURE_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

export type GestureControlState = "off" | "starting" | "running" | "paused" | "error";

export interface GestureStatus {
  state: GestureControlState;
  /** Honest human-readable state/error line for the status UI. */
  message?: string;
  /** Last detected gesture name (changes only — never per-frame). */
  detected?: string | null;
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

export interface GestureIntentDeps {
  /** A gesture-confirmable confirmation is currently pending. */
  gestureConfirmPending: boolean;
  consumePendingConfirmation: () => { onConfirm: () => void } | null;
  getFocusedControlTargetId: () => string | null;
  /** The single dispatch gateway (lib/control/dispatch.ts). */
  dispatch: (event: ControlEvent) => unknown;
}

export interface GestureIntentOutcome {
  type: ControlEventType | null;
  action: "dispatched" | "confirmed" | "ignored" | "no-target";
  reason: string;
}

/**
 * Maps one engine intent onto the existing control pipeline. Pure w.r.t. its
 * inputs (deps injected) so the gating is deterministically testable:
 *  - THUMB_UP without a pending gesture-confirmable confirmation → ignored
 *  - THUMB_UP with one → the flow's OWN onConfirm() runs (existing workflow)
 *  - PINCH without a focused registered target → honest no-target no-op
 *  - everything else → makeControlEvent + the dispatch gateway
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
  deps.dispatch(event);
  return { type: resolved.type, action: "dispatched", reason: "dispatched via gateway" };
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
  let lastDetected: string | null = null;
  let lastTimingLog = 0;

  const setStatus = (status: GestureStatus) => {
    if (status.detected !== undefined) lastDetected = status.detected;
    opts.onStatus(status);
  };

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
    });
    if (outcome.action === "dispatched" || outcome.action === "confirmed") {
      setStatus({ state: "running", detected: intent.gesture });
    } else if (outcome.action === "no-target") {
      setStatus({ state: "running", detected: null, message: outcome.reason });
    }
    // "ignored" (thumb-up outside confirmation) is silent by design.
  };

  const tick = () => {
    if (disposed || state !== "running" || effectivePaused() || !recognizer || !engine) return;
    const video = opts.video;
    if (video.readyState < 2) {
      scheduleNext();
      return;
    }
    const t = performance.now();
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    let frame: GestureFrameInput = { landmarks: null, score: 0, t };
    try {
      const result = recognizer.recognizeForVideo(video, t);
      const lm = result.landmarks?.[0] ?? null;
      const score = result.handedness?.[0]?.[0]?.score ?? 0;
      frame = { landmarks: lm, score, t };
    } catch {
      // A transient inference error is one skipped frame — never a crash.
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
    recognizer?.close?.();
    recognizer = null;
    engine = null;
    releaseCameraOwnership(GESTURE_OWNER);
    setEnabledRemoteModalities([]);
  };

  const onVisibility = () => {
    if (typeof document === "undefined" || disposed || state !== "running") return;
    if (document.hidden && !userPaused) {
      autoPaused = true;
      setStatus({ state: "paused", message: "Paused automatically (page hidden)" });
    } else if (!document.hidden && autoPaused && !userPaused) {
      autoPaused = false;
      setStatus({ state: "running", detected: lastDetected });
    }
  };

  return {
    async start() {
      if (state === "running" || state === "starting") return;
      disposed = false;
      userPaused = false;
      autoPaused = false;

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
        stream = await gUM({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        opts.video.srcObject = stream;
        await opts.video.play();

        setEnabledRemoteModalities(["gesture"]);

        const loader = opts.loadRecognizer ?? defaultLoadRecognizer;
        recognizer = await loader();
        engine = new GestureEngine(opts.tuning);

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVisibility);
        }
        state = "running";
        setStatus({ state: "running", message: "Gesture Control is on. Show one hand to the camera." });
        scheduleNext();
      } catch (err) {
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
      setStatus({ state: "paused", message: "Gesture Control paused" });
    },

    resume() {
      if (state !== "paused") return;
      userPaused = false;
      autoPaused = false;
      setStatus({ state: "running", detected: lastDetected });
    },

    stop() {
      if (disposed && state === "off") return;
      disposed = true;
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
