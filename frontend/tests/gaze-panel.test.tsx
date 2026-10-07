import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GazeControlPanel gating + lifecycle tests (Phase 3, Peekr engine).
 *
 * The panel is wired to the PEEKR adapter (peekrGazeAdapter.ts) — mocked here
 * with a scripted controller so the panel's Start/Stop/toggle wiring is
 * verified in isolation. The REAL Peekr adapter lifecycle (camera request,
 * FaceMesh script, calibration fit, dwell, ownership conflicts) is covered by
 * tests/peekr-gaze.test.ts with proper seams. The legacy custom-gaze adapter
 * (createGazeController from lib/control/gazeAdapter.ts) remains in the tree
 * and keeps its own regression tests at the bottom of this file.
 *
 * Phase 1's controlEnabled is deliberately NOT part of the gate — its own
 * pipeline behavior stays covered by tests/phase-control.test.tsx.
 */

const landmarkerInstances: Array<{ close: ReturnType<typeof vi.fn> }> = [];

vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: {
    forVisionTasks: async () => ({ wasmBasePath: "test" }),
  },
  FaceLandmarker: {
    createFromOptions: async () => {
      const instance = {
        detectForVideo: () => ({ faceLandmarks: [] }),
        close: vi.fn(() => {}),
      };
      landmarkerInstances.push(instance);
      return instance;
    },
  },
}));

/** Scripted fake Peekr controller: records lifecycle calls, drives status. */
const peekrControllerInstances: Array<{
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  recalibrate: ReturnType<typeof vi.fn>;
  opts: any;
}> = [];

vi.mock("@/lib/control/peekrGazeAdapter", () => ({
  PEEKR_CALIBRATION_TARGETS: [
    { name: "top-left", x: 0.1, y: 0.1 },
  ],
  createPeekrGazeController: (opts: any) => {
    const controller = {
      opts,
      start: vi.fn(async () => {
        // mirror the real adapter's ownership refusal for conflict tests
        const owner = getCameraOwner();
        if (owner) {
          opts.onStatus({
            state: "error",
            message: `Camera is in use by ${owner.owner}. Stop it, then start Gaze Control.`,
          });
          return;
        }
        opts.onStatus({
          state: "calibrating",
          calibration: { step: 0, corner: "top-left", progress: 0 },
        });
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(() => {
        opts.onStatus({ state: "off", target: null });
      }),
      recalibrate: vi.fn(),
      isRunning: () => true,
    };
    peekrControllerInstances.push(controller);
    return controller;
  },
}));

import GazeControlPanel from "@/components/GazeControlPanel";
import {
  createGazeController,
  type GazeStatus,
} from "@/lib/control/gazeAdapter";
import {
  getEnabledRemoteModalities,
  resetControlDispatch,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
  resetCameraOwnershipForTests,
} from "@/lib/control/cameraOwnership";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function renderPanel() {
  container = document.body.appendChild(document.createElement("div"));
  act(() => {
    root = createRoot(container!);
    root!.render(<GazeControlPanel />);
  });
}

function setStoredSettings(patch: Record<string, unknown>) {
  const prev = JSON.parse(window.localStorage.getItem("pathfinder_settings") ?? "{}");
  window.localStorage.setItem("pathfinder_settings", JSON.stringify({ ...prev, ...patch }));
}

function installFakeMediaDevices() {
  const track = { kind: "video", stop: vi.fn(), enabled: true };
  const gUM = vi.fn(async (_constraints: MediaStreamConstraints) => {
    return { getTracks: () => [track] } as unknown as MediaStream;
  });
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: gUM },
  });
  return { gUM, track };
}

function statusLine(): string | null {
  return (
    Array.from(container?.querySelectorAll("p") ?? [])
      .map((p) => p.textContent)
      .find((t) => t?.includes("Gaze Control:")) ?? null
  );
}

function findButton(text: string) {
  return Array.from(container?.querySelectorAll("button") ?? []).find((b) => b.textContent === text);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {});
}

beforeEach(() => {
  window.localStorage.clear();
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  landmarkerInstances.length = 0;
  container = null;
  root = null;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  Object.defineProperty(window.navigator, "mediaDevices", { configurable: true, value: undefined });
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
});

describe("panel visibility is gated by gazeControl ALONE", () => {
  it("1. gazeControl=false → the status/controls area is hidden (only the toggle remains)", () => {
    setStoredSettings({ gazeControl: false, controlEnabled: true });
    renderPanel();
    const sw = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.getAttribute("role") === "switch"
    );
    expect(sw).toBeDefined(); // the enable affordance stays
    expect(statusLine()).toBeNull();
    expect(findButton("Start")).toBeUndefined();
    expect(container!.querySelector("video")).toBeNull();
  });

  it("2. gazeControl=true → panel visible even when Phase 1 controlEnabled stays false", () => {
    setStoredSettings({ gazeControl: true, controlEnabled: false });
    renderPanel();
    expect(container!.querySelector("#gaze-control-title")).not.toBeNull();
    expect(statusLine()).toBe("Gaze Control: OFF");
    expect(findButton("Start")).toBeDefined();
    expect(JSON.parse(window.localStorage.getItem("pathfinder_settings")!).controlEnabled).toBe(false);
  });
});

describe("camera lifecycle from the panel (peekr adapter mocked)", () => {
  it("3. gazeControl=true → camera is NOT requested and no controller is created until Start", async () => {
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    expect(gUM).not.toHaveBeenCalled();
    expect(peekrControllerInstances).toHaveLength(0);
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
  });

  it("4. Start → Peekr controller started once, panel shows CALIBRATING with 9-point calibration UI", async () => {
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    const start = findButton("Start")!;
    await act(async () => {
      start.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(peekrControllerInstances).toHaveLength(1);
    expect(peekrControllerInstances[0].start).toHaveBeenCalledTimes(1);
    expect(statusLine()).toBe("Gaze Control: CALIBRATING");
    // calibration UI is present: 9-point progress text + Recalibrate button
    expect(container!.textContent).toContain("Calibration 1 of 9");
    expect(findButton("Recalibrate")).toBeDefined();
  });

  it("5. Stop → controller stopped, status OFF", async () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    await act(async () => {
      findButton("Stop")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(statusLine()).toBe("Gaze Control: OFF");
    expect(peekrControllerInstances[0].stop).toHaveBeenCalledTimes(1);
  });

  it("runtime toggle OFF while running stops the controller and hides the panel", async () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(statusLine()).toBe("Gaze Control: CALIBRATING");
    const sw = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.getAttribute("role") === "switch"
    )!;
    await act(async () => {
      sw.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    const instance = peekrControllerInstances[0];
    expect(instance.stop).toHaveBeenCalled();
    expect(statusLine()).toBeNull();
  });

  it("F-setup. PathFinder holding the rear camera blocks Gaze start honestly", async () => {
    acquireCameraOwnership("pathfinder-navigate", "rear");
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(gUM).not.toHaveBeenCalled(); // never steals the camera
    expect(statusLine()).toBe("Gaze Control: ERROR");
    expect(container!.textContent).toContain("pathfinder-navigate");
    releaseCameraOwnership("pathfinder-navigate");
  });

  it("Gesture Control holding the front camera blocks Gaze start honestly", async () => {
    acquireCameraOwnership("gesture-control", "front");
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(gUM).not.toHaveBeenCalled();
    expect(statusLine()).toBe("Gaze Control: ERROR");
    expect(container!.textContent).toContain("gesture-control");
    releaseCameraOwnership("gesture-control");
  });
});

describe("legacy custom-gaze adapter regression (module kept, unused by the panel)", () => {
  it("sustained GPU inference failures recover on the CPU delegate (no silent stall)", async () => {
    // Adapter-level test with a deterministic frame driver (no rAF timing).
    const gpuLandmarker = {
      detectForVideo: () => {
        throw new Error("WebGPU inference failed on this GPU");
      },
      close: vi.fn(),
    };
    const cpuLandmarker = {
      detectForVideo: () => ({ faceLandmarks: [] }),
      close: vi.fn(),
    };
    const loader = vi.fn((delegate: "GPU" | "CPU") =>
      delegate === "GPU" ? Promise.resolve(gpuLandmarker) : Promise.resolve(cpuLandmarker)
    );
    const statuses: GazeStatus[] = [];
    // fake video whose requestVideoFrameCallback we drive manually
    const frameCallbacks: Array<() => void> = [];
    const video = {
      srcObject: null,
      play: async () => {},
      readyState: 4,
      requestVideoFrameCallback: (cb: () => void) => {
        frameCallbacks.push(cb);
        return frameCallbacks.length;
      },
    } as unknown as HTMLVideoElement;

    const controller = createGazeController({
      video,
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadLandmarker: loader,
      getUserMedia: (async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream),
    });
    await controller.start();
    expect(loader.mock.calls[0][0]).toBe("GPU");

    // drive ≥5 inference failures through the frame loop
    for (let i = 0; i < 14 && loader.mock.calls.length < 2; i++) {
      const cbs = frameCallbacks.splice(0);
      await act(async () => {
        cbs.forEach((cb) => cb());
        await Promise.resolve();
      });
    }
    expect(loader.mock.calls.some((c) => c[0] === "CPU")).toBe(true);
    expect(gpuLandmarker.close).toHaveBeenCalled();
    const last = statuses[statuses.length - 1];
    expect(last.state).not.toBe("error"); // recovered, not silently stalled
    controller.stop();
  });

  it("sustained failures on GPU AND CPU surface an honest error (no endless retry)", async () => {
    // loader SUCCEEDS on both delegates but inference throws on both —
    // exercises the inference-time recovery path, then the honest error.
    const loader = vi.fn((delegate: "GPU" | "CPU") =>
      Promise.resolve({
        detectForVideo: () => {
          throw new Error(delegate + " inference failed");
        },
        close: vi.fn(),
      })
    );
    const frameCallbacks: Array<() => void> = [];
    const video = {
      srcObject: null,
      play: async () => {},
      readyState: 4,
      requestVideoFrameCallback: (cb: () => void) => {
        frameCallbacks.push(cb);
        return frameCallbacks.length;
      },
    } as unknown as HTMLVideoElement;
    const statuses: GazeStatus[] = [];
    const { createGazeController: create } = await import("@/lib/control/gazeAdapter");    const controller = create({
      video,
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadLandmarker: loader,
      getUserMedia: (async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream),
    });
    await controller.start();
    for (let i = 0; i < 30 && statuses[statuses.length - 1].state !== "error"; i++) {
      const cbs = frameCallbacks.splice(0);
      await act(async () => {
        cbs.forEach((cb) => cb());
        await Promise.resolve();
      });
    }
    const last = statuses[statuses.length - 1];
    expect(last.state).toBe("error");
    expect(last.message).toContain("GPU and CPU failed");
    expect(loader.mock.calls.some((c) => c[0] === "CPU")).toBe(true);
    expect(loader.mock.calls.length).toBe(2); // one recovery attempt, no endless retry
    controller.stop();
  });
});
