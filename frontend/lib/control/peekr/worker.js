/*
 * Peekr gaze worker — VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/worker.js)
 *   MIT License © 2025 AryamanTaore
 *
 * TWO documented deviations from upstream:
 *  1. The ONNX model URL: upstream resolved `/peekr.onnx` from its own Vite
 *     origin; PFVB is a Next.js app, so the version-locked model is loaded
 *     from the jsDelivr CDN mirror of the exact pinned commit (overridable
 *     via NEXT_PUBLIC_PEEKR_MODEL_URL).
 *  2. onnxruntime-web is imported at RUNTIME from the version-locked jsDelivr
 *     ESM bundle via `/* webpackIgnore: true *` — a static import pulls the
 *     package's Node entry (`createRequire`-based) into the webpack worker
 *     chunk, which webpack cannot parse as a browser module.
 *
 * FEED-NAME CONTRACT (Phase 16.1): session.run() feed keys MUST be the
 * model's declared input names — `input1`, `input2`, `kps` (upstream parity).
 * The main-thread payload key is `kpsTensor`; it is REMAPPED to `kps` here.
 * onnxruntime-web validates feeds against the model and throws
 * `input 'kps' is missing in 'feeds'.` on any mismatch, which would make
 * every inference reply {error} and starve calibration of all samples.
 */
const ORT_URL =
  (typeof self !== "undefined" && self.ORT_URL) ||
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.min.mjs";
const MODEL_URL =
  (typeof self !== "undefined" && self.PEEKR_MODEL_URL) ||
  "https://cdn.jsdelivr.net/gh/HugoFara/peekr@d3ea61e4a34ce9463d83979c286ba9a8712b514a/public/peekr.onnx";

let onnxSession = null;
let ort = null;

async function loadModel() {
  if (onnxSession) return;
  ort = await import(/* webpackIgnore: true */ ORT_URL);
  onnxSession = await ort.InferenceSession.create(MODEL_URL, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  console.log("Model loaded successfully");
  postMessage({ type: "modelLoaded" });
}

loadModel().catch((err) => {
  postMessage({ type: "modelLoadFailed", error: err.message });
  console.error("Failed to load model:", err);
});

async function runInference(input1, input2, kps) {
  const inputTensor1 = new ort.Tensor("float32", input1.data, [1, 3, 128, 128]);
  const inputTensor2 = new ort.Tensor("float32", input2.data, [1, 3, 128, 128]);
  const kpsTensor = new ort.Tensor("float32", kps.data, [1, 8]);

  return onnxSession.run({
    input1: inputTensor1,
    input2: inputTensor2,
    // Phase 16.1 root-cause fix: the model's third input is named `kps`
    // (upstream feeds `kps:`). Feeding `kpsTensor` made ORT throw
    // "input 'kps' is missing in 'feeds'." on EVERY frame — the worker
    // replied {error}, onGaze never fired, calibration never advanced.
    kps: kpsTensor,
  });
}

onmessage = async function (e) {
  if (!onnxSession) {
    console.error("[Worker]: Error processing, model not initialized");
    this.postMessage({ error: "Model not initialized" });
    return;
  }

  try {
    const result = await runInference(e.data.input1, e.data.input2, e.data.kpsTensor);

    postMessage(result);
  } catch (error) {
    console.error("[Worker]: Error processing message", error);
    postMessage({ error: error.message });
  }
};
