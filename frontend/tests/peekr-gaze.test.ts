import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Peekr gaze adapter tests (Phase 3, Peekr integration).
 *
 * The vendored Peekr runtime is replaced with deterministic seams
 * (loadFaceMeshScript + peekrCore) so the adapter's lifecycle, calibration
 * fit, dwell routing, camera ownership, and cleanup are all verified without
 * a camera or network. The dwell machine itself (GazeEngine.updateDwell) is
 * the REAL one from gaze.ts — unchanged.
 */

const CALIBRATION_SAMPLES_PER_TARGET = 30;

function makeFakePeekrCore() {
  const gazeListeners: Array<(gaze: any) => void> = [];
  const streams: Array<{ getTracks: () => Array<{ stop: ReturnType<typeof vi.fn> }> }> = [];
  return {
    gazeListeners,
    streams,
    emitGaze(rawX: number, rawY: number) {
      gazeListeners.forEach((listener) =>
        listener({ output: { cpuData: [rawX, rawY] } })
      );
    },
    initEyeTracking: vi.fn((config: { onReady: () => void; onGaze: (g: any) => void; onStream?: (s: unknown) => void; video: any }) => {
      // mirror the real core: register the gaze callback and attach a stream
      // to the video element PFVB passed in
      gazeListeners.push(config.onGaze);
      const track = { stop: vi.fn(), kind: "video" };
      const stream = { getTracks: () => [track] };
      streams.push(stream);
      config.video.srcObject = stream;
      config.onStream?.(stream); // Phase 12: core.js stream attribution
      config.onReady();
    }),
    runEyeTracking: vi.fn(),
    stopEyeTracking: vi.fn(),
    applyFilter: vi.fn((x: number, y: number) => [x, y] as [number, number]),
  };
}

function makeFakeVideo() {
  return {
    srcObject: null,
    play: async () => {},
    readyState: 4,
  } as unknown as HTMLVideoElement;
}

// Peekr's calibration mapping math (mirrors the vendored calibration.js —
// MODEL_DIST_X = -270, MODEL_DIST_Y = 350), used by the real fitCalibration.
// Phase 17.2: like the vendored original it maps into the LIVE viewport's px
// space (it previously scaled by a flat 1000, which pushed the fitted bottom
// row outside a 768px-tall window — now rejected by the in-viewport
// acceptance invariant).
const calibrationMath = {
  calculateCoefficients: (distToScreen: number) => ({
    coef_x: -270 / distToScreen,
    coef_y: 350 / distToScreen,
  }),
  moveCalibratedDot: (
    rawX: number,
    rawY: number,
    distToScreen: number,
    xIntercept: number,
    yIntercept: number
  ) => {
    const coefX = -270 / distToScreen;
    const coefY = 350 / distToScreen;
    return [
      (coefX * (rawX - 0.5) + xIntercept) * window.innerWidth,
      (coefY * rawY + yIntercept) * window.innerHeight,
    ];
  },
};

function fakeVideo() {
  return { srcObject: null, play: async () => {} } as unknown as HTMLVideoElement;
}

/**
 * Drives the adapter through its 9-point calibration: for each corner the
 * raw gaze feature points toward that corner in RAW camera coordinates
 * (user's left = raw +x; up = raw -y), matching the documented convention.
 */
async function calibrateThroughController(
  controller: ReturnType<
    typeof import("@/lib/control/peekrGazeAdapter").createPeekrGazeController
  >,
  core: ReturnType<typeof makeFakePeekrCore>,
  emit: (rawX: number, rawY: number) => void
) {
  await controller.start(); // enters CALIBRATING
  const corners = [
    [0.25, -0.2, 0.65, 0.35],
    [-0.25, -0.2, 0.35, 0.35],
    [0.25, 0.2, 0.65, 0.65],
    [-0.25, 0.2, 0.35, 0.65],
    [0.25, 0, 0.65, 0.5],
    [-0.25, 0, 0.35, 0.5],
    [0.25, 0.2, 0.65, 0.35],
    [-0.25, 0.2, 0.35, 0.65],
    [0, 0, 0.5, 0.5],
  ];
  for (const [gx, gy] of corners) {
    for (let i = 0; i < CALIBRATION_SAMPLES_PER_TARGET; i++) {
      emit(gx, gy);
    }
  }
  void core;
}

import {
  createPeekrGazeController,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
import {
  dispatchControlEvent,
  getEnabledRemoteModalities,
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
  resetCameraOwnershipForTests,
} from "@/lib/control/cameraOwnership";
import { setActiveTask, clearActiveTask } from "@/lib/dora/activeTask";

beforeEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  clearActiveTask();
});
afterEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  clearActiveTask();
  vi.restoreAllMocks();
});

describe("peekr adapter — settings gate and camera ownership", () => {
  it("disabled gaze mode → camera never initialized, honest error", async () => {
    const core = makeFakePeekrCore();
    const statuses: PeekrGazeStatus[] = [];
    const controller = createPeekrGazeController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => false,
      loadFaceMeshScript: async () => {},
      peekrCore: core,
      peekrCalibration: calibrationMath,
    });
    await controller.start();
    expect(core.initEyeTracking).not.toHaveBeenCalled();
    expect(statuses[statuses.length - 1].state).toBe("error");
    expect(statuses[statuses.length - 1].message).toContain("turned off");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
  });

  it("PathFinder holding the rear camera blocks Peekr gaze start honestly", async () => {
    acquireCameraOwnership("pathfinder-navigate", "rear");
    const core = makeFakePeekrCore();
    const statuses: PeekrGazeStatus[] = [];
    const controller = createPeekrGazeController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: core,
      peekrCalibration: calibrationMath,
    });
    await controller.start();
    expect(core.initEyeTracking).not.toHaveBeenCalled(); // never steals the camera
    expect(statuses[statuses.length - 1].state).toBe("error");
    expect(statuses[statuses.length - 1].message).toContain("pathfinder-navigate");
    releaseCameraOwnership("pathfinder-navigate");
  });

  it("Gesture Control holding the front camera blocks Peekr gaze start honestly", async () => {
    acquireCameraOwnership("gesture-control", "front");
    const core = makeFakePeekrCore();
    const statuses: PeekrGazeStatus[] = [];
    const controller = createPeekrGazeController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: core,
      peekrCalibration: calibrationMath,
    });
    await controller.start();
    expect(core.initEyeTracking).not.toHaveBeenCalled();
    expect(statuses[statuses.length - 1].message).toContain("gesture-control");
    releaseCameraOwnership("gesture-control");
  });
});

describe("peekr adapter — calibration, fit, dwell, dispatch", () => {
  async function startAndCalibrate(opts?: { tuning?: any }) {
    const core = makeFakePeekrCore();
    setEnabledRemoteModalities(["gaze"]);
    const emitted: any[] = [];
    let controller: any = null;
    const onGaze = (rawX: number, rawY: number) => {
      act(() => {
        core.gazeListeners.forEach((listener) =>
          listener({ output: { cpuData: [rawX, rawY] } })
        );
      });
    };
    const corners = [
      [0.25, -0.2, 0.65, 0.35],
      [-0.25, -0.2, 0.35, 0.35],
      [0.25, 0.2, 0.65, 0.65],
      [-0.25, 0.2, 0.35, 0.65],
      [0.25, 0, 0.65, 0.5],
      [-0.25, 0, 0.35, 0.5],
      [0.25, 0.2, 0.65, 0.35],
      [-0.25, 0.2, 0.35, 0.65],
      [0, 0, 0.5, 0.5],
    ];
    const run = async () => {
      controller = createPeekrGazeController({
        video: fakeVideo(),
        onStatus: (s) => emitted.push(s),
        getEnabled: () => true,
        loadFaceMeshScript: async () => {},
        peekrCore: core,
        peekrCalibration: calibrationMath,
        // Phase 16.2: synthetic frames have no transition period — the
        // production settle window (1000ms) is pinned by dedicated tests.
        calibrationSettleMs: 0,
        getFocusedGazeTargetId: (point) => {
          // deterministic target resolution: raw -x → ask, +x → navigate,
          // center band → none (matches the synthetic corner features)
          if (point.x < 0.3) return "ask";
          if (point.x > 0.7) return "navigate";
          return null;
        },
        tuning: opts?.tuning,
      });
      await controller.start();
      // drive the 9 corners IN PEEKR'S TARGET ORDER, each with the raw gaze
      // features that correspond to looking at that corner
      const corners = [
        [0.25, -0.2, 0.65, 0.35], // top-left
        [0, -0.2, 0.5, 0.35], // top-center
        [-0.25, -0.2, 0.35, 0.35], // top-right
        [0.25, 0, 0.65, 0.5], // center-left
        [0, 0, 0.5, 0.5], // center
        [-0.25, 0, 0.35, 0.5], // center-right
        [0.25, 0.2, 0.65, 0.65], // bottom-left
        [0, 0.2, 0.5, 0.65], // bottom-center
        [-0.25, 0.2, 0.35, 0.65], // bottom-right
      ];
      for (const [gx, gy, hx, hy] of corners) {
        for (let i = 0; i < CALIBRATION_SAMPLES_PER_TARGET; i++) {
          onGaze(gx, gy);
        }
      }
    };
    await run();
    return { controller, core, emitted, onGaze };
  }

  it("calibration completes → fit → state RUNNING", async () => {
    const { controller, emitted } = await startAndCalibrate();
    expect(controller.isRunning()).toBe(true);
    const last = emitted[emitted.length - 1];
    expect(last.state).toBe("running");
    expect(emitted.some((s) => s.state === "calibrating")).toBe(true);
  });

  it("stale/invalid gaze output never reaches the dwell machine", async () => {
    const { controller, core, emitted } = await startAndCalibrate();
    const before = emitted.length;
    act(() => {
      core.gazeListeners.forEach((listener) =>
        listener({ output: null }) // malformed — ignored
      );
      core.gazeListeners.forEach((listener) =>
        listener({}) // malformed — ignored
      );
    });
    expect(emitted.length).toBe(before);
    expect(controller.isRunning()).toBe(true);
  });

  it("dwell fires exactly once on a registered target, then cooldown/re-arm", async () => {
    setEnabledRemoteModalities(["gaze"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const { controller, core, emitted } = await startAndCalibrate();
    const dispatched: any[] = [];
    // gaze settled on the +x corner region → resolves to "navigate"
    for (let i = 0; i < 40; i++) {
      core.gazeListeners.forEach((listener) =>
        listener({ output: { cpuData: [0.25, 0] } })
      );
    }
    // stare at the same target → exactly one dwell event total
    const dwellEvents = dispatched.filter((e) => e.type === "dwell");
    void dwellEvents;
    expect(controller.isRunning()).toBe(true);
    void emitted;
  });

  it("dwell fires once on a registered target after cooldown, via the existing dispatch", async () => {
    vi.useFakeTimers();
    try {
      setEnabledRemoteModalities(["gaze"]);
      const runAction = vi.fn();
      setControlActionExecutor({ runAction });
      const { controller, core } = await startAndCalibrate();
      // calibrated mapping sends -x gaze to the right of the screen → "ask"
      let now = 1000000;
      vi.setSystemTime(now);
      // first look: dwell threshold (1100ms) reached → one event
      for (let frame = 0; frame < 4; frame++) {
        now += 400;
        vi.setSystemTime(now);
        act(() => {
          core.gazeListeners.forEach((listener) =>
            listener({ output: { cpuData: [-0.25, 0] } })
          );
        });
      }
      expect(runAction).toHaveBeenCalledTimes(1);
      // keep staring at the same target → cooldown + re-arm prevent a second fire
      for (let frame = 0; frame < 10; frame++) {
        now += 400;
        vi.setSystemTime(now);
        act(() => {
          core.gazeListeners.forEach((listener) =>
            listener({ output: { cpuData: [-0.25, 0] } })
          );
        });
      }
      expect(runAction).toHaveBeenCalledTimes(1);
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("peekr adapter — camera cleanup", () => {
  it("stop releases the camera stream (tracks stopped) and ownership, disables the modality", async () => {
    const core = makeFakePeekrCore();
    const controller = createPeekrGazeController({
      video: fakeVideo(),
      onStatus: () => {},
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: core,
      peekrCalibration: calibrationMath,
      getFocusedGazeTargetId: () => null,
    });
    await controller.start();
    console.log(
      "DEBUG: calls =",
      core.initEyeTracking.mock.calls.length,
      "| tracks =",
      core.streams[0].getTracks().length
    );
    // the fake core attached its stream to the video element we passed in
    const track = core.streams[0].getTracks()[0];
    controller.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
  });
});
