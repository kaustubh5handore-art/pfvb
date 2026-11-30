/**
 * Fake ONNX Runtime module for the REAL peekr worker protocol tests
 * (Phase 14/T3). The worker imports this file via its own documented
 * `self.ORT_URL` override seam — the worker.js CODE under test is the real
 * vendored module; only the runtime it imports is faked. No CDN, no model
 * download, no live inference.
 *
 * Behavior knobs live on `globalThis.__peekrFakeOrt` so they survive the
 * per-test `vi.resetModules()` used to re-evaluate worker.js fresh.
 */

function control() {
  globalThis.__peekrFakeOrt ??= {
    sessionsCreated: 0,
    lastCreate: null,
    failNextCreate: false,
    createGate: false,
    releaseCreate: null,
    runs: [],
    runGates: [],
    failNextRun: false,
    defaultOutput: null,
  };
  return globalThis.__peekrFakeOrt;
}

export class Tensor {
  constructor(type, data, dims) {
    // Roughly mirror onnxruntime-web's constructor validation so protocol
    // tests notice malformed feeds the same way a real session would.
    if (type !== "float32") throw new TypeError(`unsupported tensor type: ${type}`);
    if (!(data instanceof Float32Array)) {
      throw new TypeError("Tensor data must be a Float32Array");
    }
    const expected = dims.reduce((a, b) => a * b, 1);
    if (data.length !== expected) {
      throw new TypeError(`Tensor data length ${data.length} != dims product ${expected}`);
    }
    this.type = type;
    this.data = data;
    this.dims = dims;
  }
}

export const InferenceSession = {
  async create(url, options) {
    const ctl = control();
    ctl.sessionsCreated += 1;
    ctl.lastCreate = { url, options };
    if (ctl.createGate) {
      await new Promise((resolve) => {
        ctl.releaseCreate = resolve;
      });
    }
    if (ctl.failNextCreate) {
      ctl.failNextCreate = false;
      throw new Error("fake CDN unreachable");
    }
    return {
      // The real peekr.onnx model's declared inputs (upstream feeds exactly
      // these names). Phase 16.1: the fake now VALIDATES feed names the same
      // way onnxruntime-web 1.30 does — `run()` throws
      // `input '<name>' is missing in 'feeds'.` when a required input is
      // absent — so a worker that feeds the wrong name (the kpsTensor/kps
      // typo that froze calibration at 1/9) fails the protocol tests exactly
      // as it fails in a real browser.
      inputNames: ["input1", "input2", "kps"],
      async run(feeds) {
        if (typeof feeds !== "object" || feeds === null) {
          throw new TypeError(
            "'feeds' must be an object that use input names as keys and OnnxValue as corresponding values."
          );
        }
        for (const name of this.inputNames) {
          if (typeof feeds[name] === "undefined") {
            throw new Error(`input '${name}' is missing in 'feeds'.`);
          }
        }
        ctl.runs.push(feeds);
        const gate = ctl.runGates.shift();
        if (gate) {
          // Deferred completion: the test resolves this run LATER and in any
          // order — exposes the worker's out-of-order completion contract.
          return new Promise((resolve, reject) => {
            gate.resolve = resolve;
            gate.reject = reject;
            gate.feeds = feeds;
          });
        }
        if (ctl.failNextRun) {
          ctl.failNextRun = false;
          throw new Error("fake session run failed");
        }
        return (
          ctl.defaultOutput ?? { output: new Tensor("float32", new Float32Array([0.5, 0.25]), [1, 2]) }
        );
      },
    };
  },
};
