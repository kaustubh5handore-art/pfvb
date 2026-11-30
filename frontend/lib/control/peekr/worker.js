/*
 * Peekr gaze worker — VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/worker.js)
 *   MIT License © 2025 AryamanTaore
 *
 * TWO documented deviations from upstream:
 *  1. The ONNX model URL: upstream resolved `/peekr.onnx` from its own Vite
 *     origin; PFVB is a Next.js app, so the version-locked model is loaded
 *     from local public assets first (/peekr.onnx) or the jsDelivr CDN mirror
 *     of the exact pinned commit (overridable via NEXT_PUBLIC_PEEKR_MODEL_URL
 *     or self.PEEKR_MODEL_URL).
 *  2. onnxruntime-web is loaded via local public asset (/ort.min.js via
 *     importScripts in classic workers) or runtime ESM import from jsDelivr
 *     (overridable via self.ORT_URL).
 *
 * FEED-NAME CONTRACT (Phase 16.1): session.run() feed keys MUST be the
 * model's declared input names — `input1`, `input2`, `kps` (upstream parity).
 * The main-thread payload key is `kpsTensor`; it is REMAPPED to `kps` here.
 * onnxruntime-web validates feeds against the model and throws
 * `input 'kps' is missing in 'feeds'.` on any mismatch, which would make
 * every inference reply {error} and starve calibration of all samples.
 */
const ORT_CDN_CLASSIC =
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.min.js";
const ORT_CDN_ESM =
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.min.mjs";
const MODEL_CDN_URL =
  "https://cdn.jsdelivr.net/gh/HugoFara/peekr@d3ea61e4a34ce9463d83979c286ba9a8712b514a/public/peekr.onnx";

let onnxSession = null;
let ort = null;

async function resolveOrt() {
  if (ort) return ort;
  if (typeof self !== "undefined" && self.ort) {
    ort = self.ort;
    return ort;
  }

  // Testing / override seam
  const overrideUrl = typeof self !== "undefined" && self.ORT_URL;
  if (overrideUrl) {
    try {
      const mod = await import(/* webpackIgnore: true */ overrideUrl);
      ort = mod.default || mod;
      return ort;
    } catch {
      if (typeof importScripts === "function") {
        importScripts(overrideUrl);
        if (typeof self !== "undefined" && self.ort) {
          ort = self.ort;
          return ort;
        }
      }
    }
  }

  // Strategy 1: In classic worker (standard Webpack in Next.js), use importScripts
  if (typeof importScripts === "function") {
    // Try local /ort.min.js first
    try {
      importScripts("/ort.min.js");
      if (typeof self !== "undefined" && self.ort) {
        ort = self.ort;
        return ort;
      }
    } catch {
      /* fallback to CDN */
    }
    // Try CDN ort.min.js
    try {
      importScripts(ORT_CDN_CLASSIC);
      if (typeof self !== "undefined" && self.ort) {
        ort = self.ort;
        return ort;
      }
    } catch (err) {
      console.warn("[Worker] importScripts CDN failed:", err);
    }
  }

  // Strategy 2: In module worker, dynamic import
  try {
    const mod = await import(/* webpackIgnore: true */ ORT_CDN_ESM);
    ort = mod.default || mod;
    return ort;
  } catch (err) {
    console.error("[Worker] dynamic import failed:", err);
  }

  throw new Error("Unable to load onnxruntime-web in worker");
}

async function loadModel() {
  if (onnxSession) return;
  const runtime = await resolveOrt();
  ort = runtime;

  // CRITICAL CONFIGURATION:
  // 1. Point wasmPaths to root / and CDN fallback so wasm binaries load reliably
  if (ort.env && ort.env.wasm) {
    ort.env.wasm.wasmPaths = "/";
    // 2. Set numThreads to 1 to run on standard browsers without SharedArrayBuffer / COOP headers
    ort.env.wasm.numThreads = 1;
  }

  const modelOverride = typeof self !== "undefined" && self.PEEKR_MODEL_URL;
  let session = null;

  if (modelOverride) {
    session = await ort.InferenceSession.create(modelOverride, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
  } else {
    // Try local /peekr.onnx first
    try {
      session = await ort.InferenceSession.create("/peekr.onnx", {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    } catch (localErr) {
      console.warn("[Worker] Local model load failed, falling back to CDN:", localErr);
      if (ort.env && ort.env.wasm) {
        ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
      }
      session = await ort.InferenceSession.create(MODEL_CDN_URL, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    }
  }

  onnxSession = session;
  console.log("Peekr ONNX model loaded successfully inside worker");
  postMessage({ type: "modelLoaded" });
}

loadModel().catch((err) => {
  postMessage({ type: "modelLoadFailed", error: err.message });
  console.error("Failed to load model:", err);
});

async function runInference(input1, input2, kps) {
  if (!onnxSession) {
    throw new Error("Model not initialized");
  }

  if (!input1 || !input1.data) {
    throw new Error("Invalid input1 data: expected input1.data Float32Array");
  }
  if (!input2 || !input2.data) {
    throw new Error("Invalid input2 data: expected input2.data Float32Array");
  }
  if (!kps || !kps.data) {
    throw new Error("Invalid kps data: expected kps.data Float32Array");
  }

  const inputTensor1 = new ort.Tensor("float32", input1.data, [1, 3, 128, 128]);
  const inputTensor2 = new ort.Tensor("float32", input2.data, [1, 3, 128, 128]);
  const kpsTensor = new ort.Tensor("float32", kps.data, [1, 8]);

  const feeds = {
    input1: inputTensor1,
    input2: inputTensor2,
    kps: kpsTensor,
  };

  // Explicitly ensure every declared model input is present in feeds
  if (onnxSession && Array.isArray(onnxSession.inputNames)) {
    for (const name of onnxSession.inputNames) {
      if (typeof feeds[name] === "undefined") {
        if (name === "kps") feeds.kps = kpsTensor;
        else if (name === "input1") feeds.input1 = inputTensor1;
        else if (name === "input2") feeds.input2 = inputTensor2;
        else {
          throw new Error(`input '${name}' is missing in 'feeds'.`);
        }
      }
    }
  }

  return onnxSession.run(feeds);
}

onmessage = async function (e) {
  if (!onnxSession) {
    postMessage({ error: "Model not initialized" });
    return;
  }

  try {
    if (!e || !e.data) {
      throw new Error("Message payload missing");
    }
    const input1 = e.data.input1;
    const input2 = e.data.input2;
    const kps = e.data.kps || e.data.kpsTensor;
    const result = await runInference(input1, input2, kps);
    postMessage(result);
  } catch (error) {
    console.error("[Worker]: Error processing message", error);
    postMessage({ error: error.message });
  }
};
