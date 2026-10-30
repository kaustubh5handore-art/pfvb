import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * REAL worker.js protocol tests (Phase 14/T3).
 *
 * These tests import and EXECUTE the vendored `lib/control/peekr/worker.js`
 * module itself — not a re-implementation. The only faked layer is the ONNX
 * runtime, swapped in through the worker's OWN documented seam
 * (`self.ORT_URL` / `self.PEEKR_MODEL_URL` overrides) via the local fixture
 * `tests/fixtures/fake-ort.mjs`. No CDN request, no model download, no live
 * inference, no new dependency.
 *
 * The browser dispatches `onmessage` handlers with `this` = the worker
 * global, so the harness invokes the captured handler with
 * `.call(globalThis, …)` — the same contract the real worker scope provides
 * (this is what makes the `this.postMessage({error:"Model not initialized"})`
 * path testable).
 *
 * Protocol facts pinned here (traced from the actual source, not comments):
 *   - loadModel() runs at import; success → exactly one {type:"modelLoaded"}
 *   - failure → {type:"modelLoadFailed", error} (truthful message)
 *   - request PAYLOAD: {input1, input2, kpsTensor} → float32 Tensors
 *     [1,3,128,128]×2, [1,8] (the main-thread payload key is `kpsTensor`)
 *   - session.run() FEEDS: {input1, input2, kps} — the model's declared
 *     input names (Phase 16.1: the worker must REMAP payload `kpsTensor`
 *     → feed `kps`; the fake runtime validates names like ORT 1.30)
 *   - response: RAW passthrough of session.run() — no envelope, no echo
 *   - errors → {error: message}; pre-ready requests → "Model not initialized"
 *   - the worker itself is unordered-capable (async handler) — production
 *     ordering is the MAIN thread's serialization (eyetracking.js deviation 5,
 *     regression-tested by E5 in peekr-eyetracking.test.ts)
 *   - no in-protocol termination exists; the production worker is cached for
 *     the page lifetime (terminate() is host-side and never called)
 */

type WorkerModule = typeof import("@/lib/control/peekr/worker");
type Handler = (e: { data: unknown }) => Promise<void>;

const FAKE_ORT_URL = "/tests/fixtures/fake-ort.mjs";
const MODEL_URL = "fake://peekr.onnx";

let posted: any[];
let fakeLog: ReturnType<typeof vi.spyOn>;
let fakeErr: ReturnType<typeof vi.spyOn>;

function ctl() {
  return globalThis.__peekrFakeOrt as {
    sessionsCreated: number;
    lastCreate: { url: string; options: unknown } | null;
    failNextCreate: boolean;
    createGate: boolean;
    releaseCreate: (() => void) | null;
    runs: any[];
    runGates: Array<{ resolve?: (v: unknown) => void; reject?: (e: Error) => void; feeds?: unknown }>;
    failNextRun: boolean;
    defaultOutput: unknown;
  };
}

/** Valid inference payload — exactly the shape eyetracking.js posts. */
function makePayload() {
  return {
    input1: { data: new Float32Array(1 * 3 * 128 * 128) },
    input2: { data: new Float32Array(1 * 3 * 128 * 128) },
    kpsTensor: { data: new Float32Array(8) },
  };
}

async function waitForPost(predicate: (m: any) => boolean) {
  await vi.waitFor(() => {
    expect(posted.some(predicate)).toBe(true);
  });
}

/** Import the REAL worker.js fresh (module-level loadModel + onmessage). */
async function loadWorker(): Promise<{ mod: WorkerModule; handler: Handler }> {
  vi.resetModules(); // re-evaluate worker.js: fresh session, fresh onmessage
  const mod = await import("@/lib/control/peekr/worker");
  const handler = (globalThis as unknown as { onmessage: Handler }).onmessage;
  if (typeof handler !== "function") throw new Error("worker.js did not install onmessage");
  return { mod, handler };
}

beforeEach(() => {
  posted = [];
  vi.stubGlobal("postMessage", (msg: unknown) => {
    posted.push(msg);
  });
  vi.stubGlobal("ORT_URL", FAKE_ORT_URL); // the worker's own override seam
  vi.stubGlobal("PEEKR_MODEL_URL", MODEL_URL);
  globalThis.__peekrFakeOrt = {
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
  fakeLog = vi.spyOn(console, "log").mockImplementation(() => {});
  fakeErr = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (globalThis as unknown as { __peekrFakeOrt?: unknown }).__peekrFakeOrt;
});

describe("peekr worker protocol — real worker.js under a fake ONNX runtime (Phase 14/T3)", () => {
  it("W1 (A). import-time initialization posts modelLoaded ONCE, with the override URLs and real session options", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");

    expect(posted.filter((m) => m.type === "modelLoaded")).toHaveLength(1); // one-shot readiness
    expect(ctl().sessionsCreated).toBe(1);
    // the worker's OWN seam was used: no CDN URL ever reached the runtime
    expect(ctl().lastCreate?.url).toBe(MODEL_URL);
    expect(ctl().lastCreate?.options).toEqual({
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    // a second request cannot create a second session (loadModel's guard)
    await handler.call(globalThis, { data: makePayload() });
    expect(ctl().sessionsCreated).toBe(1);
  });

  it("W2 (A). a request arriving BEFORE readiness fails truthfully; the SAME handler works after readiness", async () => {
    // Gate the session creation so the pre-ready window is deterministic.
    ctl().createGate = true;
    const { handler } = await loadWorker();
    // model load is pending (gated) — fire a request NOW
    await handler.call(globalThis, { data: makePayload() });
    expect(posted).toContainEqual({ error: "Model not initialized" });

    // release the gate → readiness arrives → the same handler now serves
    await vi.waitFor(() => expect(ctl().releaseCreate).toBeTruthy()); // creation reached the gate
    ctl().releaseCreate!();
    await waitForPost((m) => m.type === "modelLoaded");
    await handler.call(globalThis, { data: makePayload() });
    expect(posted[posted.length - 1]).toEqual({
      output: { type: "float32", data: expect.any(Float32Array), dims: [1, 2] },
    });
  });

  it("W3 (B). a failed model load posts a truthful modelLoadFailed with the real error message", async () => {
    ctl().failNextCreate = true;
    await loadWorker();
    await waitForPost((m) => m.type === "modelLoadFailed");

    expect(posted).toContainEqual({ type: "modelLoadFailed", error: "fake CDN unreachable" });
    expect(fakeErr).toHaveBeenCalledWith("Failed to load model:", expect.any(Error));
    expect(posted.filter((m) => m.type === "modelLoaded")).toHaveLength(0); // never ready
    expect(ctl().sessionsCreated).toBe(1); // the failed attempt counted honestly
  });

  it("W4 (C). one inference request produces the RAW session result and correctly-shaped feeds", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");
    const before = posted.length;

    await handler.call(globalThis, { data: makePayload() });
    expect(posted).toHaveLength(before + 1);
    // response = passthrough of session.run()'s object — no envelope, no echo
    expect(posted[posted.length - 1]).toEqual({
      output: { type: "float32", data: expect.any(Float32Array), dims: [1, 2] },
    });
    // feeds: the MODEL's declared input names (ORT validates against them) —
    // the payload key `kpsTensor` is remapped to feed `kps` (Phase 16.1).
    const feeds = ctl().runs[0];
    expect(Object.keys(feeds).sort()).toEqual(["input1", "input2", "kps"]);
    expect(feeds.input1.data).toBeInstanceOf(Float32Array);
    expect(feeds.input1.data.length).toBe(1 * 3 * 128 * 128);
    expect(feeds.input2.data.length).toBe(1 * 3 * 128 * 128);
    expect(feeds.kps.data.length).toBe(8);
  });

  it("W5 (D). the worker is unordered-capable: a later run may COMPLETE first — ordering is the main thread's job", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");

    // two in-flight runs, completion order fully under the test's control:
    // the fake session parks each run on a gate object WE hold.
    const gateA: { resolve?: (v: unknown) => void } = {};
    const gateB: { resolve?: (v: unknown) => void } = {};
    ctl().runGates.push(gateA, gateB);
    const p1 = handler.call(globalThis, { data: makePayload() });
    const p2 = handler.call(globalThis, { data: makePayload() });
    await Promise.resolve(); // both runs reach their parked gate

    // resolve the SECOND request first — inversion is possible at this layer
    gateB.resolve?.({ output: "second" });
    await p2;
    gateA.resolve?.({ output: "first" });
    await p1;

    const results = posted
      .filter((m) => m && (m.output === "second" || m.output === "first"))
      .map((m) => m.output);
    expect(results).toEqual(["second", "first"]); // submission order NOT preserved
    // …which is exactly why the MAIN thread serializes requests
    // (eyetracking.js deviation 5; regression-tested by E5 in
    // peekr-eyetracking.test.ts) — production never has two in flight.
  });

  it("W6 (E). an inference failure returns {error} and does not corrupt subsequent valid requests", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");

    ctl().failNextRun = true;
    await handler.call(globalThis, { data: makePayload() });
    expect(posted[posted.length - 1]).toEqual({ error: "fake session run failed" });

    // the session object is untouched — the next request succeeds normally
    await handler.call(globalThis, { data: makePayload() });
    expect(posted[posted.length - 1]).toEqual({
      output: { type: "float32", data: expect.any(Float32Array), dims: [1, 2] },
    });
    expect(ctl().sessionsCreated).toBe(1); // never re-created on failure
    expect(ctl().runs).toHaveLength(2);
  });

  it("W7 (H). payloads lacking required fields fail safely as {error} — never a crash, never a corrupted session", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");

    // null message envelope → e.data.input1 throws inside the try block
    await handler.call(globalThis, { data: null });
    expect(posted[posted.length - 1]).toHaveProperty("error");

    // missing all three tensors → undefined data rejected by Tensor validation
    await handler.call(globalThis, { data: {} });
    expect(posted[posted.length - 1]).toHaveProperty("error");

    // present but wrong-shaped: short kps array fails the dims product check
    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kpsTensor: { data: new Float32Array(3) },
      },
    });
    expect(posted[posted.length - 1]).toHaveProperty("error");

    // every failure stayed contained: one session, and a valid request still works
    expect(ctl().sessionsCreated).toBe(1);
    await handler.call(globalThis, { data: makePayload() });
    expect(posted[posted.length - 1]).toEqual({
      output: { type: "float32", data: expect.any(Float32Array), dims: [1, 2] },
    });
  });

  it("W8 (I). repeated requests never duplicate handlers or model sessions", async () => {
    const { mod, handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");
    const installed = (globalThis as unknown as { onmessage: Handler }).onmessage;

    for (let i = 0; i < 5; i++) {
      await handler.call(globalThis, { data: makePayload() });
    }

    expect(ctl().sessionsCreated).toBe(1); // ONE model session for the worker's life
    expect(ctl().runs).toHaveLength(5); // one run per request
    expect((globalThis as unknown as { onmessage: Handler }).onmessage).toBe(installed); // never re-bound
    expect(posted.filter((m) => m.type === "modelLoaded")).toHaveLength(1); // readiness stays one-shot
    expect(posted.filter((m) => m && m.output)).toHaveLength(5); // one response per request
    expect(mod).toBeDefined();
  });

  it("W9 (Phase 16.1 root cause). feeds use the MODEL's declared input names — payload `kpsTensor` is remapped to feed `kps`", async () => {
    const { handler } = await loadWorker();
    await waitForPost((m) => m.type === "modelLoaded");
    // The fake runtime validates feed names exactly like onnxruntime-web 1.30
    // (throws `input 'kps' is missing in 'feeds'.` on any missing required
    // input). A successful reply therefore PROVES the worker fed the model's
    // real input names — the kpsTensor-as-feed typo that froze calibration
    // at "1 of 9, 0%" (every inference answered {error}, onGaze never fired)
    // fails HERE with the same error a real browser throws.
    await handler.call(globalThis, { data: makePayload() });
    expect(posted[posted.length - 1]).toEqual({
      output: { type: "float32", data: expect.any(Float32Array), dims: [1, 2] },
    });
    const feeds = ctl().runs[0];
    expect(feeds).toHaveProperty("kps"); // the model's third input name
    expect(feeds).not.toHaveProperty("kpsTensor"); // never fed under the payload key
    expect(feeds.kps.data.length).toBe(8);
  });
});
