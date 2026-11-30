/*
 * Peekr gaze tracking (FaceMesh + eye-patch extraction + worker bridge) —
 * VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/eyetracking.js)
 *   MIT License © 2025 AryamanTaore
 *
 * The deviations from upstream (Phase 12/T5 — stop/restart hardening):
 *  1. FaceMesh asset resolution (original deviation). Upstream used Vite's
 *     `import.meta.env.BASE_URL` (Vite-only, crashes under Next.js/webpack)
 *     to locate the legacy face_mesh assets. PFVB loads them from the
 *     version-locked jsDelivr CDN mirror of the exact installed npm package.
 *  2. `createWorker` REBINDS onmessage (and replays model readiness) when a
 *     worker already exists. Upstream returned the cached worker without
 *     updating callbacks — the worker posts `modelLoaded` only once, so a
 *     second init's onReady never fired and every gaze RESTART hit the 30s
 *     init timeout.
 *  3. `startInference` uses a generation token so stop-in-flight (a `send()`
 *     awaiting while stop resets the loop) can never re-arm a second rAF
 *     chain alongside the new run — upstream could double the pump.
 *  4. The video `play` listener is replaced, not stacked, across restarts.
 *  5. The worker bridge is SERIALIZING and generation-fenced: at most one
 *     inference request is in flight (the newest queued payload wins), and a
 *     response is delivered only while its submission generation is still
 *     current. Upstream posted a worker message per FaceMesh result while the
 *     worker's async onmessage awaited `session.run` concurrently — ORT may
 *     complete those runs out of submission order and neither the worker nor
 *     the result object carries any frame identity, so an older frame's gaze
 *     could land after a newer one's; a response in flight across
 *     stop/pause/restart could also be delivered into the NEXT run's
 *     calibration or dwell. Serialization makes ordering structural; the
 *     generation tag (captured from the pump token at SUBMISSION time, i.e.
 *     tied to the send() that snapshotted the frame) fences cross-run
 *     delivery without fabricating frame identity the model can't provide.
 *  6. A rejected `faceMesh.send` is caught: upstream's un-awaited rejection
 *     was an unhandled promise rejection that silently killed the rAF pump
 *     after the first failure. PFVB retries up to 5 consecutive failures
 *     (each skips one frame) and then stops the pump — the adapter's
 *     stale-gaze watchdog reports the honest degraded state. The first
 *     failure is logged once; a success resets the budget.
 *  7. An OPTIONAL `onFace` callback (Phase 17) reports a lightweight face
 *     bounding box — normalized selfie-mode center + size, or `null` when
 *     no face is present — derived from the SAME FaceMesh landmarks this
 *     module already computes. It exists solely for PFVB's local
 *     face-positioning guidance; no landmarks, pixels, or images leave
 *     this function, and nothing is stored or transmitted. When `onFace`
 *     is not provided, upstream behavior is byte-for-byte preserved.
 */
// `@mediapipe/face_mesh` is loaded via a classic <script> tag (it's a frozen
// pre-2022 IIFE that attaches `FaceMesh` to the global; its package.json
// declares `"sideEffects": []`, which makes bundlers tree-shake any ES
// import). PFVB injects the version-locked CDN script before this module is
// imported.
const FaceMesh = globalThis.FaceMesh;
import ndarray from "ndarray";
import ops from "ndarray-ops";

const FACE_MESH_ASSETS_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/";

let rafId;
let continueProcessing = false;
let inferenceGeneration = 0;  // PFVB: invalidates in-flight pump chains (deviation 3)
let eyeTrackingWorker = null;  // ✅ Track current worker instance
let modelReady = false;  // PFVB: worker model readiness is one-shot per worker (deviation 2)
const pendingModelReady = [];  // PFVB: onReady callbacks waiting for modelLoaded
let onPlayHandler = null;  // PFVB: replaced across restarts, never stacked (deviation 4)
// PFVB (deviation 5): one in-flight worker request + newest-wins queue.
let workerBusy = false;
let inFlightGeneration = 0;
let pendingWorkerPost = null;
let currentOnGaze = null;
// PFVB (deviation 7): optional face-bbox callback for local positioning
// guidance — receives a normalized selfie-mode box or null (no face).
let currentOnFace = null;
let currentOnDiagnostic = null;
// PFVB (deviation 6): bounded recovery for rejected faceMesh.send() calls.
let sendFailures = 0;
const SEND_FAILURE_LIMIT = 5;
let inputVideo;
let faceMesh;
let leftEyeCanvas;
let rightEyeCanvas;
let leftEyectx;
let rightEyectx;

function postToWorker(payload, generation) {
  workerBusy = true;
  inFlightGeneration = generation;
  if (currentOnDiagnostic) currentOnDiagnostic({ kind: "inference-request" });
  try {
    const d1 = payload.input1?.data?.buffer;
    const d2 = payload.input2?.data?.buffer;
    const dk = payload.kps?.data?.buffer;
    if (d1 && d2 && dk && typeof eyeTrackingWorker.postMessage === "function") {
      eyeTrackingWorker.postMessage(payload, [d1, d2, dk]);
    } else {
      eyeTrackingWorker.postMessage(payload);
    }
  } catch {
    eyeTrackingWorker.postMessage(payload);
  }
}

function flushPendingWorkerPost() {
  if (workerBusy || !pendingWorkerPost) return;
  const next = pendingWorkerPost;
  pendingWorkerPost = null;
  // A queued payload from a dead generation is stale by definition — drop it
  // instead of resurrecting the old run's frame in the new one.
  if (next.generation !== inferenceGeneration) return;
  postToWorker(next.payload, next.generation);
}

let mainThreadSession = null;
let mainThreadOrt = null;
let mainThreadBusy = false;

async function initMainThreadFallback() {
  if (mainThreadSession) return mainThreadSession;
  try {
    let ort = (typeof window !== "undefined" && window.ort) || (typeof globalThis !== "undefined" && globalThis.ort);
    if (!ort && typeof document !== "undefined") {
      await new Promise((res) => {
        const s = document.createElement("script");
        s.src = "/ort.min.js";
        s.onload = () => res();
        s.onerror = () => {
          const s2 = document.createElement("script");
          s2.src = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.min.js";
          s2.onload = () => res();
          s2.onerror = () => res();
          document.head.appendChild(s2);
        };
        document.head.appendChild(s);
      });
      ort = (typeof window !== "undefined" && window.ort) || (typeof globalThis !== "undefined" && globalThis.ort);
    }
    if (!ort) return null;
    mainThreadOrt = ort;
    if (ort.env && ort.env.wasm) {
      ort.env.wasm.wasmPaths = "/";
      ort.env.wasm.numThreads = 1;
    }
    try {
      mainThreadSession = await ort.InferenceSession.create("/peekr.onnx", {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    } catch {
      mainThreadSession = await ort.InferenceSession.create(
        "https://cdn.jsdelivr.net/gh/HugoFara/peekr@d3ea61e4a34ce9463d83979c286ba9a8712b514a/public/peekr.onnx",
        { executionProviders: ["wasm"] }
      );
    }
    console.log("Main-thread fallback ONNX gaze session initialized successfully");
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "fallback-loaded" });
    return mainThreadSession;
  } catch (err) {
    console.error("Main-thread fallback session initialization failed:", err);
    return null;
  }
}

async function runMainThreadInference(leftEye, rightEye, kps) {
  if (!mainThreadSession || !mainThreadOrt || mainThreadBusy) return;
  mainThreadBusy = true;
  try {
    const inputTensor1 = new mainThreadOrt.Tensor("float32", leftEye, [1, 3, 128, 128]);
    const inputTensor2 = new mainThreadOrt.Tensor("float32", rightEye, [1, 3, 128, 128]);
    const kpsTensor = new mainThreadOrt.Tensor("float32", kps, [1, 8]);
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "inference-request" });
    const rawOut = await mainThreadSession.run({
      input1: inputTensor1,
      input2: inputTensor2,
      kps: kpsTensor,
    });
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "inference-success" });
    const outTensor = rawOut.output;
    const outData = outTensor ? (outTensor.cpuData || outTensor.data) : null;
    if (outData && outData.length >= 2 && Number.isFinite(outData[0]) && Number.isFinite(outData[1])) {
      const coords = [outData[0], outData[1]];
      const data = {
        output: {
          cpuData: coords,
          data: coords,
        },
      };
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "valid-gaze-output" });
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "gaze-frame" });
      if (currentOnGaze) {
        if (currentOnDiagnostic) currentOnDiagnostic({ kind: "gaze-callback-emitted" });
        currentOnGaze(data);
      }
    } else {
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "invalid-gaze-output" });
    }
  } catch (err) {
    console.error("Main-thread inference error:", err);
    if (currentOnDiagnostic) {
      currentOnDiagnostic({ kind: "inference-error", error: err?.message || "Main-thread inference error" });
      currentOnDiagnostic({ kind: "worker-error", error: err?.message || "Main-thread inference error" });
    }
  } finally {
    mainThreadBusy = false;
  }
}

function settleWorkerResponse(data) {
  const wasBusy = workerBusy;
  const genInFlight = inFlightGeneration;
  workerBusy = false;
  // Deliver only results whose submission generation is STILL current — a
  // response in flight across stop/pause/restart must not reach the rebound
  // onGaze of the newer run (it would feed the new calibration/dwell with
  // the old run's coordinates). Spurious messages with nothing in flight are
  // unattributable and dropped.
  if (wasBusy && data && genInFlight === inferenceGeneration) {
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "inference-success" });
    const outData = data?.output?.cpuData || data?.output?.data;
    if (outData && outData.length >= 2 && Number.isFinite(outData[0]) && Number.isFinite(outData[1])) {
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "valid-gaze-output" });
    } else if (outData) {
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "invalid-gaze-output" });
    }
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "gaze-frame" });
    if (currentOnGaze) {
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "gaze-callback-emitted" });
      currentOnGaze(data);
    }
  }
  flushPendingWorkerPost();
}

function bindWorkerHandlers(onGazeCallback) {
  // PFVB (deviation 5): the settle path needs the LATEST rebound callback.
  currentOnGaze = onGazeCallback;
  eyeTrackingWorker.onmessage = (e) => {
    const { type, error, ...data } = e.data || {};

    if (error) {
      console.error("Worker error:", error);
      if (currentOnDiagnostic) {
        currentOnDiagnostic({ kind: "inference-error", error });
        currentOnDiagnostic({ kind: "worker-error", error });
      }
      // Trigger main-thread fallback if worker encountered an error
      if (!mainThreadSession) {
        initMainThreadFallback().then((sess) => {
          if (sess) {
            modelReady = true;
            while (pendingModelReady.length > 0) pendingModelReady.shift()();
          }
        });
      }
      workerBusy = false;
      flushPendingWorkerPost(); // an error frees the in-flight slot without counting as success
      return;
    }

    // Handle model lifecycle messages
    if (type === "modelLoaded") {
      console.log(`ℹ️ Received "modelLoaded" from worker`);
      modelReady = true;
      // PFVB: flush every init that is (or was) waiting on readiness —
      // restarts bind after the single modelLoaded has already fired.
      while (pendingModelReady.length > 0) pendingModelReady.shift()();
      return;
    }

    if (type === "modelLoadFailed") {
      console.error("⚠️ Model failed to load inside worker:", error);
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "worker-error", error: error || "Model failed to load" });
      // Initialize main-thread fallback so inference proceeds seamlessly
      initMainThreadFallback().then((sess) => {
        if (sess) {
          modelReady = true;
          while (pendingModelReady.length > 0) pendingModelReady.shift()();
        }
      });
      return;
    }

    // All other messages are gaze updates
    settleWorkerResponse(data);
  };
}

export function createWorker(onGazeCallback, onModelReady = null) {
  if (eyeTrackingWorker) {
    // PFVB (deviation 2): rebind for a RESTART — same worker, new callbacks.
    if (onModelReady) {
      if (modelReady) onModelReady();  // model already loaded: ready NOW
      else pendingModelReady.push(onModelReady);
    }
    bindWorkerHandlers(onGazeCallback);
    return eyeTrackingWorker;
  }

  eyeTrackingWorker = new Worker(
    new URL('./worker.js', import.meta.url),
    { type: 'module' }
  );

  bindWorkerHandlers(onGazeCallback);
  if (onModelReady) pendingModelReady.push(onModelReady);

  return eyeTrackingWorker;
}

export function setupFaceMesh(video, onReady, onGaze, leftCanvas = null, rightCanvas = null, onFace = null, onDiagnostic = null) {
  inputVideo = video;
  // PFVB (deviation 7): rebind across restarts like onGaze — a dead run's
  // callback must never receive the new run's face boxes.
  currentOnFace = onFace;
  currentOnDiagnostic = onDiagnostic;

  // PFVB (deviations 5/6): a re-init starts from a clean transport — the
  // generation bump makes any request still in flight from the previous init
  // undeliverable, the wedged slot is released, and the send-failure budget
  // resets. Everything pending from the old init is stale by definition.
  inferenceGeneration++;
  workerBusy = false;
  pendingWorkerPost = null;
  sendFailures = 0;
  
  // Initialize canvas elements if provided, or create fallbacks
  if (leftCanvas && rightCanvas) {
    leftEyeCanvas = leftCanvas;
    rightEyeCanvas = rightCanvas;
  }
  try {
    if (leftEyeCanvas && typeof leftEyeCanvas.getContext === "function") {
      leftEyectx = leftEyeCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (rightEyeCanvas && typeof rightEyeCanvas.getContext === "function") {
      rightEyectx = rightEyeCanvas.getContext("2d", { willReadFrequently: true });
    }
  } catch {
    /* jsdom without canvas package */
  }
  
  eyeTrackingWorker = createWorker(onGaze, () => {
    console.log("👁️ Model loaded inside worker, calling onReady");
    if (onReady) onReady();
  });
  
  const FaceMeshClass = (typeof globalThis !== "undefined" && globalThis.FaceMesh) || FaceMesh;
  if (!FaceMeshClass) {
    throw new Error("MediaPipe FaceMesh constructor is not available on globalThis");
  }
  faceMesh = new FaceMeshClass({
    locateFile: (file) => `${FACE_MESH_ASSETS_URL}${file}`,
  });
  
  faceMesh.setOptions({
    selfieMode: true,
    refineLandmarks: true,
    maxNumFaces: 1,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  
  faceMesh.onResults(onResultsFaceMesh);
  
  // PFVB (deviation 4): replace, never stack — each restart re-runs
  // setupFaceMesh on the SAME element.
  if (onPlayHandler) inputVideo.removeEventListener("play", onPlayHandler);
  onPlayHandler = () => {
    continueProcessing = true;
  };
  inputVideo.addEventListener("play", onPlayHandler);
}

export function startInference() {
  continueProcessing = true;
  // PFVB (deviation 3): a stop() during an awaited send() must not let the
  // old chain re-arm alongside this new one — one pump per generation.
  const generation = ++inferenceGeneration;
    
  async function run() {
    if (!continueProcessing || generation !== inferenceGeneration) return;
    
    // Gate: ensure real video element is ready before sending to FaceMesh
    if (
      inputVideo &&
      typeof inputVideo.readyState === "number" &&
      inputVideo.readyState < 2
    ) {
      if (inputVideo.paused) {
        try {
          const playPromise = inputVideo.play();
          if (playPromise && typeof playPromise.catch === "function") {
            playPromise.catch(() => {});
          }
        } catch {
          /* best-effort */
        }
      }
      if (!continueProcessing || generation !== inferenceGeneration) return;
      rafId = requestAnimationFrame(run);
      return;
    }

    try {
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "camera-frame" });
      await faceMesh.send({ image: inputVideo });
      sendFailures = 0; // PFVB (deviation 6): a good frame clears the budget
      if (currentOnDiagnostic) currentOnDiagnostic({ kind: "mesh-frame" });
    } catch (err) {
      // PFVB (deviation 6): a rejected send must neither become an unhandled
      // rejection nor kill the pump without a trace. Transient failures skip
      // the frame; a hard failure stops the pump so the adapter's stale-gaze
      // watchdog reports the honest degraded state.
      sendFailures += 1;
      if (sendFailures === 1) console.error("FaceMesh.send failed:", err);
      if (sendFailures >= SEND_FAILURE_LIMIT) {
        continueProcessing = false;
        return;
      }
    }
    
    // Re-check AFTER the await: stop()/restart may have invalidated this
    // chain while send() was in flight — never re-arm a dead generation.
    if (!continueProcessing || generation !== inferenceGeneration) return;
    rafId = requestAnimationFrame(run);
  }
    
  run();
}
      
export function stopInference() {
  continueProcessing = false;
  inferenceGeneration++;  // PFVB: invalidate any chain awaiting send()
  
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}
      

function onResultsFaceMesh(results) {
  if (!results.multiFaceLandmarks || results.multiFaceLandmarks.length === 0) {
    // PFVB (deviation 7): absence is evidence too — local positioning
    // guidance needs the no-face signal (only when onFace was provided).
    if (currentOnFace) currentOnFace(null);
    if (currentOnDiagnostic) currentOnDiagnostic({ kind: "face-detected", count: 0 });
    return;
  }
  if (currentOnDiagnostic) currentOnDiagnostic({ kind: "face-detected", count: results.multiFaceLandmarks.length });

  const landmarks = results.multiFaceLandmarks[0];
  if (currentOnDiagnostic && landmarks && landmarks.length >= 468) {
    currentOnDiagnostic({ kind: "eye-landmarks", count: landmarks.length });
  }

  // PFVB (deviation 7): one cheap pass over the landmarks this module
  // already holds → a normalized selfie-mode bbox (center + size) and
  // bilateral Eye Aspect Ratio (EAR) for blink detection.
  if (currentOnFace) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < landmarks.length; i++) {
      const p = landmarks[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    let eyeOpenness = undefined;
    let earLeftVal = undefined;
    let earRightVal = undefined;
    if (landmarks.length >= 468) {
      // MediaPipe FaceMesh eyelid indices:
      // Left eye: top (159), bottom (145), top2 (160), bottom2 (144), outer (33), inner (133)
      // Right eye: top (386), bottom (374), top2 (385), bottom2 (373), outer (263), inner (362)
      const p159 = landmarks[159], p145 = landmarks[145], p160 = landmarks[160], p144 = landmarks[144], p33 = landmarks[33], p133 = landmarks[133];
      const p386 = landmarks[386], p374 = landmarks[374], p385 = landmarks[385], p373 = landmarks[373], p263 = landmarks[263], p362 = landmarks[362];
      if (p159 && p145 && p160 && p144 && p33 && p133 && p386 && p374 && p385 && p373 && p263 && p362) {
        const vL1 = Math.hypot(p159.x - p145.x, p159.y - p145.y);
        const vL2 = Math.hypot(p160.x - p144.x, p160.y - p144.y);
        const hL = Math.hypot(p33.x - p133.x, p33.y - p133.y);
        const earL = hL > 1e-6 ? (vL1 + vL2) / (2.0 * hL) : 0;

        const vR1 = Math.hypot(p386.x - p374.x, p386.y - p374.y);
        const vR2 = Math.hypot(p385.x - p373.x, p385.y - p373.y);
        const hR = Math.hypot(p263.x - p362.x, p263.y - p362.y);
        const earR = hR > 1e-6 ? (vR1 + vR2) / (2.0 * hR) : 0;

        earLeftVal = earL;
        earRightVal = earR;
        eyeOpenness = (earL + earR) / 2.0;
      }
    }

    currentOnFace({
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      width: maxX - minX,
      height: maxY - minY,
      confidence: 1.0,
      eyeOpenness,
      earLeft: earLeftVal,
      earRight: earRightVal,
    });
  }
  const w = inputVideo.videoWidth || 640;
  const h = inputVideo.videoHeight || 480;
  if (!w || !h || w <= 0 || h <= 0) return;

  const leftEyeCoor = [];
  const rightEyeCoor = [];

  collectCoordinates(landmarks, [130, 27, 243, 23], leftEyeCoor);
  collectCoordinates(landmarks, [463, 257, 359, 253], rightEyeCoor);

  if (leftEyeCoor.length === 0 || rightEyeCoor.length === 0) return;

  // LEFT EYE
  let [ulx, uly, width, height] = convertToYolo(leftEyeCoor, w, h);
  const kps = [
    ulx / w,
    uly / h,
    width / w,
    height / h,
  ];

  if (leftEyectx && width > 0 && height > 0) {
    const srcLX = Math.max(0, Math.min(w - 1, w - ulx - width));
    const srcLY = Math.max(0, Math.min(h - 1, uly));
    const srcLW = Math.max(1, Math.min(width, w - srcLX));
    const srcLH = Math.max(1, Math.min(height, h - srcLY));
    leftEyectx.drawImage(inputVideo, srcLX, srcLY, srcLW, srcLH, 0, 0, 128, 128);
  }

  // RIGHT EYE
  [ulx, uly, width, height] = convertToYolo(rightEyeCoor, w, h);
  kps.push(
    ulx / w,
    uly / h,
    width / w,
    height / h
  );

  if (rightEyectx && width > 0 && height > 0) {
    const srcRX = Math.max(0, Math.min(w - 1, w - ulx - width));
    const srcRY = Math.max(0, Math.min(h - 1, uly));
    const srcRW = Math.max(1, Math.min(width, w - srcRX));
    const srcRH = Math.max(1, Math.min(height, h - srcRY));
    rightEyectx.drawImage(inputVideo, srcRX, srcRY, srcRW, srcRH, 0, 0, 128, 128);
  }

  const imageDataL = leftEyectx.getImageData(0, 0, 128, 128);
  let leftEye = preprocess(imageDataL.data, 128, 128);

  const imageDataR = rightEyectx.getImageData(0, 0, 128, 128);
  let rightEye = preprocess(imageDataR.data, 128, 128);

  let kpsTensor = preprocess_kps(kps);

  if (mainThreadSession) {
    runMainThreadInference(leftEye, rightEye, kpsTensor);
    return;
  }

  const generationAtSubmit = inferenceGeneration;
  const payload = {
    input1: { data: leftEye },
    input2: { data: rightEye },
    kps: { data: kpsTensor },
    kpsTensor: { data: kpsTensor },
  };
  // PFVB (deviation 5): serialize — at most one request in flight; while the
  // worker is busy only the NEWEST payload is kept, so a drained backlog
  // skips intermediate stale frames and results can never invert.
  if (workerBusy) {
    pendingWorkerPost = { generation: generationAtSubmit, payload };
    return;
  }
  postToWorker(payload, generationAtSubmit);
}


function preprocess(data, width, height) {
  const dataFromImage = ndarray(new Float32Array(data), [width, height, 4]);
  const dataProcessed = ndarray(new Float32Array(width * height * 3), [
    1,
    3,
    height,
    width,
  ]);
  
  // Normalize 0-255 to 0 - 1
  ops.divseq(dataFromImage, 255.0);
  // Realign imageData from [224*224*4] to the correct dimension [1*3*224*224].
  ops.assign(
    dataProcessed.pick(0, 0, null, null),
    dataFromImage.pick(null, null, 2),
  );
  ops.assign(
    dataProcessed.pick(0, 1, null, null),
    dataFromImage.pick(null, null, 1),
  );
  ops.assign(
    dataProcessed.pick(0, 2, null, null),
    dataFromImage.pick(null, null, 0),
  );
  return new Float32Array(dataProcessed.data);
}

function preprocess_kps(data) {
  const dataFromImage = ndarray(new Float32Array(data), [data.length]);
  const dataProcessed = ndarray(new Float32Array(data.length), [
    1,
    data.length,
  ]);
  ops.assign(dataProcessed.pick(0, null), dataFromImage);
  
  return new Float32Array(dataProcessed.data);
}

function convertToYolo(feature, w, h) {
  let centerx = (feature[0][0] + feature[2][0]) / 2.0;
  let centery = (feature[1][1] + feature[3][1]) / 2.0;
  let width = Math.abs(feature[2][0] - feature[0][0]);
  let height = Math.abs(feature[3][1] - feature[1][1]);
  let box = [centerx, centery, width, height];
  let upper_left_x = (box[0] - box[2] / 2) * w;
  let upper_left_y = (box[1] - box[3] / 2) * h;
  width = box[2] * w;
  height = box[3] * h;
  return [upper_left_x, upper_left_y, width, height];
}

function collectCoordinates(landmarks, indices, coordinates) {
  indices.forEach((index) => {
    const point = landmarks[index];
    coordinates.push([point.x, point.y]);
  });
}
