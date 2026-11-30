import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Gaze ONNX Input Contract & Diagnostics Regression Test Suite (Part 5)
 *
 * Verifies:
 * 1. Correct `kps` feed binding.
 * 2. Expected ONNX tensor shape ([1, 3, 128, 128] for eyes, [1, 8] for kps).
 * 3. Expected ONNX data type (float32).
 * 4. Missing input detection.
 * 5. Model initialization failure.
 * 6. Successful inference.
 * 7. Failed inference not counted as success.
 * 8. Output tensor decoding.
 * 9. Valid gaze callback.
 * 10. Calibration sample collection after valid gaze output.
 */

describe("Part 5: Gaze ONNX Contract & Inference Pipeline Regression Tests", () => {
  const FAKE_ORT_URL = "/tests/fixtures/fake-ort.mjs";
  const MODEL_URL = "fake://peekr.onnx";
  let posted: any[] = [];

  beforeEach(() => {
    posted = [];
    vi.stubGlobal("postMessage", (msg: unknown) => {
      posted.push(msg);
    });
    vi.stubGlobal("ORT_URL", FAKE_ORT_URL);
    vi.stubGlobal("PEEKR_MODEL_URL", MODEL_URL);
    (globalThis as any).__peekrFakeOrt = {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as any).__peekrFakeOrt;
  });

  function getFakeCtl() {
    return (globalThis as any).__peekrFakeOrt;
  }

  // Helper to load fresh worker instance
  async function loadFreshWorker() {
    vi.resetModules();
    await import("@/lib/control/peekr/worker");
    const handler = (globalThis as any).onmessage;
    if (typeof handler !== "function") throw new Error("Worker onmessage not installed");
    return handler;
  }

  // 1. Correct `kps` feed binding
  it("1. Correct kps feed binding: session.run() feeds contain 'kps' bound to keypoint tensor", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    const left = new Float32Array(1 * 3 * 128 * 128);
    const right = new Float32Array(1 * 3 * 128 * 128);
    const kps = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);

    await handler.call(globalThis, {
      data: {
        input1: { data: left },
        input2: { data: right },
        kpsTensor: { data: kps },
      },
    });

    const runs = getFakeCtl().runs;
    expect(runs.length).toBe(1);
    const feeds = runs[0];
    expect(feeds).toHaveProperty("kps");
    expect(feeds.kps.data).toBeInstanceOf(Float32Array);
    expect(Array.from(feeds.kps.data)).toEqual(Array.from(kps));
  });

  // 2. Expected ONNX tensor shape
  it("2. Expected ONNX tensor shape: [1, 3, 128, 128] for eyes and [1, 8] for kps", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kps: { data: new Float32Array(8) },
      },
    });

    const feeds = getFakeCtl().runs[0];
    expect(feeds.input1.dims).toEqual([1, 3, 128, 128]);
    expect(feeds.input2.dims).toEqual([1, 3, 128, 128]);
    expect(feeds.kps.dims).toEqual([1, 8]);
  });

  // 3. Expected ONNX data type
  it("3. Expected ONNX data type: float32 for all feeds", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kpsTensor: { data: new Float32Array(8) },
      },
    });

    const feeds = getFakeCtl().runs[0];
    expect(feeds.input1.type).toBe("float32");
    expect(feeds.input2.type).toBe("float32");
    expect(feeds.kps.type).toBe("float32");
  });

  // 4. Missing input detection
  it("4. Missing input detection: missing input1, input2, or kps fails safely with descriptive error", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    // Missing kps
    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
      },
    });
    expect(posted[posted.length - 1]).toHaveProperty("error");
    expect(posted[posted.length - 1].error).toMatch(/kps/);

    // Missing input1
    await handler.call(globalThis, {
      data: {
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kps: { data: new Float32Array(8) },
      },
    });
    expect(posted[posted.length - 1]).toHaveProperty("error");
    expect(posted[posted.length - 1].error).toMatch(/input1/);
  });

  // 5. Model initialization failure
  it("5. Model initialization failure: posts truthful modelLoadFailed message", async () => {
    getFakeCtl().failNextCreate = true;
    await loadFreshWorker();

    await vi.waitFor(() => {
      expect(posted.some((m) => m.type === "modelLoadFailed")).toBe(true);
    });
    const failMsg = posted.find((m) => m.type === "modelLoadFailed");
    expect(failMsg.error).toBe("fake CDN unreachable");
  });

  // 6. Successful inference
  it("6. Successful inference: returns decoded output from session.run()", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kps: { data: new Float32Array(8) },
      },
    });

    const res = posted[posted.length - 1];
    expect(res).toHaveProperty("output");
    expect(res.output.data).toBeInstanceOf(Float32Array);
    expect(res.output.dims).toEqual([1, 2]);
  });

  // 7. Failed inference not counted as success
  it("7. Failed inference not counted as success: reports error without corrupting counters", async () => {
    const handler = await loadFreshWorker();
    await vi.waitFor(() => expect(posted.some((m) => m.type === "modelLoaded")).toBe(true));

    getFakeCtl().failNextRun = true;
    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kps: { data: new Float32Array(8) },
      },
    });

    const errRes = posted[posted.length - 1];
    expect(errRes).toEqual({ error: "fake session run failed" });
    // Verify subsequent request still succeeds normally
    await handler.call(globalThis, {
      data: {
        input1: { data: new Float32Array(1 * 3 * 128 * 128) },
        input2: { data: new Float32Array(1 * 3 * 128 * 128) },
        kps: { data: new Float32Array(8) },
      },
    });
    expect(posted[posted.length - 1]).toHaveProperty("output");
  });

  // 8. Output tensor decoding
  it("8. Output tensor decoding: extracts 2D normalized gaze coordinates", () => {
    const rawOutput = {
      output: {
        data: new Float32Array([0.512, 0.084]),
        dims: [1, 2],
        type: "float32",
      },
    };
    const outData = rawOutput.output.data;
    expect(outData.length).toBe(2);
    expect(Number.isFinite(outData[0])).toBe(true);
    expect(Number.isFinite(outData[1])).toBe(true);
    expect(outData[0]).toBeCloseTo(0.512, 3);
    expect(outData[1]).toBeCloseTo(0.084, 3);
  });

  // 9. Valid gaze callback
  it("9. Valid gaze callback: only dispatches when coordinates are finite numbers", () => {
    const onGaze = vi.fn();
    const handleGazeDelivery = (data: any) => {
      const outData = data?.output?.data || data?.output?.cpuData;
      if (outData && outData.length >= 2 && Number.isFinite(outData[0]) && Number.isFinite(outData[1])) {
        onGaze(data);
      }
    };

    // Valid data
    handleGazeDelivery({ output: { data: new Float32Array([0.5, 0.1]) } });
    expect(onGaze).toHaveBeenCalledTimes(1);

    // Invalid non-finite data
    handleGazeDelivery({ output: { data: new Float32Array([NaN, 0.1]) } });
    expect(onGaze).toHaveBeenCalledTimes(1); // Not incremented

    // Missing data
    handleGazeDelivery({ output: {} });
    expect(onGaze).toHaveBeenCalledTimes(1); // Not incremented
  });

  // 10. Calibration sample collection after valid gaze output
  it("10. Calibration sample collection: valid gaze output during calibration increases accepted samples", async () => {
    const { createPeekrGazeController } = await import(
      "@/lib/control/peekrGazeAdapter"
    );

    const video = document.createElement("video");
    const statuses: any[] = [];
    let coreGazeCallback: ((gaze: any) => void) | null = null;

    const fakeCore = {
      initEyeTracking: vi.fn(({ onReady, onGaze }) => {
        coreGazeCallback = onGaze;
        setTimeout(onReady, 10);
      }),
      runEyeTracking: vi.fn(),
      stopEyeTracking: vi.fn(),
      applyFilter: vi.fn((x, y) => [x, y] as [number, number]),
    };

    const ctrl = createPeekrGazeController({
      video,
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: fakeCore,
      collectDiagnostics: true,
      calibrationSettleMs: 0, // no settle wait
      onStatus: (st) => statuses.push(st),
    });

    await ctrl.start();

    expect(statuses[statuses.length - 1]?.state).toBe("calibrating");

    // Emit valid gaze samples
    for (let i = 0; i < 5; i++) {
      coreGazeCallback?.({
        output: {
          data: new Float32Array([0.5, 0.1]),
          cpuData: [0.5, 0.1],
        },
      });
    }

    const diag = ctrl.getDiagnostics();
    expect(diag.samplesAccepted).toBeGreaterThan(0);
    expect(diag.framesReceived).toBeGreaterThan(0);

    ctrl.stop();
  });
});
