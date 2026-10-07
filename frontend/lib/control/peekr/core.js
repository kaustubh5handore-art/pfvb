/*
 * Peekr gaze core — VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/core.js)
 *   MIT License © 2025 AryamanTaore — https://github.com/HugoFara/peekr
 *
 * The ONLY deviation from upstream: a `.catch()` on getUserMedia so camera
 * failures surface to the PFVB adapter (upstream leaves the rejection
 * unhandled). Attribution header required by the MIT license is in this
 * header — no other changes.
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
  }).then((stream) => {
    video.srcObject = stream;
    setupFaceMesh(video,
      () => {
        isInitialized = true;
        console.log("initialised, ready to run eyetracking")
        if (onReady) onReady();
      },
      onGaze,
      leftEyeCanvas,
      rightEyeCanvas
    ); // 👈 forward to setupFaceMesh
  }).catch((err) => {
    // PFVB integration fix: surface camera failure instead of an unhandled
    // rejection — the adapter detects the missing onReady via its own timeout.
    console.error("[Peekr] getUserMedia failed:", err);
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
