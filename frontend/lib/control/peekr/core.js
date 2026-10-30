/*
 * Peekr gaze core — VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/core.js)
 *   MIT License © 2025 AryamanTaore — https://github.com/HugoFara/peekr
 *
 * The deviations from upstream:
 *  1. A `.catch()` on getUserMedia so camera failures surface to the PFVB
 *     adapter via an optional `onError` callback (upstream leaves the
 *     rejection unhandled).
 *  2. (Phase 12/T5) An optional `onStream` callback reporting the stream THIS
 *     init acquired — lets the adapter attribute streams per run and stop
 *     only its own camera in stop/restart races (a superseded init must
 *     never stop a newer run's in-flight stream).
 *  3. (Phase 17) An optional `onFace` callback forwarded to setupFaceMesh —
 *     reports a normalized selfie-mode face bounding box (or null when no
 *     face) for PFVB's LOCAL audio-first positioning guidance. No landmark
 *     data is stored or transmitted.
 * Attribution header required by the MIT license is in this header — no
 * other changes.
 */
import KalmanFilter from 'kalmanjs';
import { setupFaceMesh, startInference, stopInference } from "./eyetracking.js";

let isInitialized = false;
const kalmanFilters = {
  x: new KalmanFilter(),
  y: new KalmanFilter()
};

export function applyFilter(x, y) {
  return [ kalmanFilters.x.filter(x), kalmanFilters.y.filter(y) ];
}

export function initEyeTracking(
  {
    video = null,
    canvas = null,
    leftEyeCanvas = null,
    rightEyeCanvas = null,
    onReady = null, // optional callback
    onGaze = null, // 👈 add this
    onError = null, // PFVB: optional camera-failure callback (real gUM error)
    onStream = null, // PFVB: the stream THIS init acquired (stop/restart attribution)
    onFace = null, // PFVB: optional face-bbox callback (Phase 17 positioning)
    onDiagnostic = null, // PFVB: optional pipeline diagnostic callback
  } = {}
) {
  if (!video || !canvas) {
    console.error("Video and canvas elements must be provided");
    return;
  }
  
  console.log("initialising ...")
  navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user"  // Ensures front-facing camera
    }
  }).then(async (stream) => {
    video.srcObject = stream;
    try {
      const p = video.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      /* best-effort */
    }
    if (onStream) onStream(stream);
    setupFaceMesh(video,
      () => {
        isInitialized = true;
        console.log("initialised, ready to run eyetracking")
        if (onReady) onReady();
      },
      onGaze,
      leftEyeCanvas,
      rightEyeCanvas,
      onFace,
      onDiagnostic
    ); // 👈 forward to setupFaceMesh (onFace: Phase 17 positioning, onDiagnostic: pipeline)
  }).catch((err) => {
    // PFVB integration fix: surface camera failure instead of an unhandled
    // rejection — onError (when provided) reports the real DOMException so
    // permission denial is prompt; without it the adapter falls back to its
    // own timeout.
    console.error("[Peekr] getUserMedia failed:", err);
    if (onError) onError(err);
  });
}

export function runEyeTracking() {
  if (!isInitialized) {
    console.warn("Eye tracking has not been initialized. Call initEyeTracking() first.");
    return;
  }

  startInference();
}
  
export function stopEyeTracking() {
  stopInference();  
}
