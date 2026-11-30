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

describe("Phase 16 — gaze panel is a real dwell target for itself", () => {
  it("action buttons carry data-pfvb-control ids + the honest default last-action line", () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    // gaze hit-testing resolves [data-pfvb-control] under the dwell point —
    // these attributes are the root-cause fix for "looked, no reaction"
    expect(findButton("Start")?.getAttribute("data-pfvb-control")).toBe("gaze-start");
    expect(findButton("Pause")?.getAttribute("data-pfvb-control")).toBe("gaze-pause");
    expect(findButton("Stop")?.getAttribute("data-pfvb-control")).toBe("gaze-stop");
    expect(findButton("Recalibrate")?.getAttribute("data-pfvb-control")).toBe("gaze-recalibrate");
    const lastEvent = container!.querySelector('[data-testid="gaze-last-event"]');
    expect(lastEvent?.textContent).toContain("Last action: —");
  });
});

describe("Phase 16.1 — pipeline stage diagnostics surface in the panel", () => {
  it("collectDiagnostics is passed to the adapter; the counters line renders only when a status carries them", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    const controller = peekrControllerInstances[peekrControllerInstances.length - 1];
    // the panel OPTS IN to the throttled stage-counter emissions
    expect(controller.opts.collectDiagnostics).toBe(true);

    // the mocked start's calibrating status has no diagnostics → no line yet
    expect(container!.querySelector('[data-testid="gaze-diagnostics"]')).toBeNull();

    // a throttled diagnostics status arrives (as the adapter's watchdog emits)
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 0, corner: "top-left", progress: 0 },
        diagnostics: {
          framesReceived: 12,
          samplesAccepted: 4,
          droppedStaleFrame: 6,
          droppedInvalidCoord: 2,
          droppedSettle: 3, // Phase 16.2: transition frames rejected
        },
      });
    });
    const line = container!.querySelector('[data-testid="gaze-diagnostics"]');
    expect(line?.textContent).toContain("12 gaze frames");
    expect(line?.textContent).toContain("4 calibration samples");
    expect(line?.textContent).toContain("6 stale dropped");
    expect(line?.textContent).toContain("2 invalid dropped");
    expect(line?.textContent).toContain("3 settling dropped");
    // counts only — never coordinates, landmarks, or video content
    expect(line?.textContent).not.toMatch(/\d+\.\d+/);
  });

  it("renders export diagnostics JSON button and copies structured diagnostics payload", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    const controller = peekrControllerInstances[peekrControllerInstances.length - 1];

    let writtenText = "";
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn(async (text: string) => {
          writtenText = text;
        }),
      },
    });

    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 2, fitGridTotal: 9, corner: "top-center", progress: 0.22 },
        diagnostics: {
          framesReceived: 50,
          samplesAccepted: 30,
          droppedStaleFrame: 2,
          droppedInvalidCoord: 1,
          droppedSettle: 4,
        },
        pipeline: {
          cameraActive: true,
          cameraFramesReceived: 60,
          faceMeshFrames: 58,
          faceDetectedFrames: 55,
          faceCondition: "face-ready",
          faceStabilityMs: 1200,
          confidence: 100,
          inferenceRequests: 50,
          inferenceSuccesses: 49,
          inferenceErrors: 1,
          validGazeOutputs: 48,
          invalidGazeOutputs: 1,
          gazeCallbacksEmitted: 48,
          cursorUpdatesCount: 15,
          blinkEventsCount: 3,
          blinkClicksCount: 1,
          rejectedNaturalBlinksCount: 2,
        },
      });
    });

    const exportBtn = container!.querySelector('[data-testid="gaze-export-diagnostics-btn"]') as HTMLButtonElement;
    expect(exportBtn).not.toBeNull();
    expect(exportBtn.textContent).toContain("Copy Diagnostic JSON");

    await act(async () => {
      exportBtn.click();
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalled();
    const parsed = JSON.parse(writtenText);
    expect(parsed.state).toBe("calibrating");
    expect(parsed.camera.framesReceived).toBe(60);
    expect(parsed.inference.requests).toBe(50);
    expect(parsed.inference.successes).toBe(49);
    expect(parsed.inference.errors).toBe(1);
    expect(parsed.gaze.validOutputs).toBe(48);
    expect(parsed.cursor.updatesCount).toBe(15);
    expect(parsed.blinkSelection.intentionalClicksCount).toBe(1);
    expect(parsed.blinkSelection.rejectedNaturalBlinksCount).toBe(2);
  });
});

describe("Phase 16.2 — honest calibration failure state + local gaze cursor", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  it("an unusable calibration shows CALIBRATION FAILED (alert) with Recalibrate reachable", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        message:
          "Calibration could not produce a usable mapping. Improve lighting, sit steady facing the camera, then press Recalibrate to try again.",
      });
    });
    expect(statusLine()).toBe("Gaze Control: CALIBRATION FAILED");
    expect(container!.textContent).toContain("press Recalibrate");
    // the recovery instruction is announced as an alert (never silent)
    const alert = container!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Calibration could not");
    // recovery affordances are reachable from the invalid state
    expect(findButton("Recalibrate")!.hasAttribute("disabled")).toBe(false);
    expect(findButton("Start")!.hasAttribute("disabled")).toBe(false);
    // pause/stop semantics unchanged: nothing active to pause; Stop works
    expect(findButton("Pause")!.hasAttribute("disabled")).toBe(true);
    expect(findButton("Stop")!.hasAttribute("disabled")).toBe(false);
  });

  it("the gaze cursor renders only when the local diagnostic checkbox is on, with honest vocabulary", async () => {
    const controller = await startPanel();
    // a running status with a mapped point arrives
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        gazePoint: { x: 0.25, y: 0.75, outOfViewport: false },
      });
    });
    // cursor is active automatically upon entering running (no opt-in restriction)
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="gaze-position"]')?.textContent).toContain(
      "inside this window"
    );

    // opt out
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cursor-toggle"]') as HTMLInputElement).click();
    });
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();
    expect(container!.querySelector('[data-testid="gaze-position"]')).toBeNull();

    // opt back in
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cursor-toggle"]') as HTMLInputElement).click();
    });
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="gaze-position"]')?.textContent).toContain(
      "inside this window"
    );
    // the cursor is placed at the REAL mapped viewport fractions
    const cursor = container!.querySelector('[data-testid="gaze-cursor"]') as HTMLElement;
    expect(cursor.style.left).toBe("25%");
    expect(cursor.style.top).toBe("75%");

    // out-of-viewport vocabulary (reported honestly, not clamped away)
    // Phase 17.2: the dot is VISIBLELY UNAVAILABLE for a point mapped
    // outside this window — the honest text line carries the fact instead
    // of parking a dot at an off-screen coordinate.
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        gazePoint: { x: -0.2, y: 0.5, outOfViewport: true },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-position"]')?.textContent).toContain(
      "outside this window"
    );
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();

    // cleared point → waiting-for-output vocabulary (never a lingering dot)
    await act(async () => {
      controller.opts.onStatus({ state: "running", target: null, gazePoint: null });
    });
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();
    expect(container!.querySelector('[data-testid="gaze-position"]')?.textContent).toContain(
      "waiting for gaze output"
    );
  });

  it("Phase 17.2: while calibrating an off-viewport mapped point hides the dot and says so honestly", async () => {
    const controller = await startPanel();
    // in-viewport mapped point during collection → the dot renders (T4)
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        target: null,
        calibration: { step: 2, corner: "top-right", progress: 0.22, phase: "collecting" },
        gazePoint: { x: 0.4, y: 0.4, outOfViewport: false, provisional: true },
      });
    });
    const cursor = container!.querySelector('[data-testid="gaze-cursor"]');
    expect(cursor).not.toBeNull();
    expect((cursor as HTMLElement).getAttribute("data-provisional")).toBe("true");
    expect(container!.querySelector('[data-testid="gaze-position"]')).toBeNull();

    // off-viewport mapped point → no dot (never parked at an off-screen
    // coordinate) + the honest outside-the-window line
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        target: null,
        calibration: { step: 2, corner: "top-right", progress: 0.22, phase: "collecting" },
        gazePoint: { x: -0.15, y: 0.3, outOfViewport: true, provisional: true },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();
    expect(container!.querySelector('[data-testid="gaze-position"]')?.textContent).toContain(
      "outside this window"
    );
  });

  it("Phase 17.2: the fit line separates acceptance from verification (accepted ≠ verified)", async () => {
    const controller = await startPanel();
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const basePoints = [
      {
        index: 0,
        name: "top-left",
        target: { x: 0.1, y: 0.1 },
        targetViewportPx: { x: 102, y: 77 },
        acceptedSamples: 30,
        meanRaw: { x: 0.25, y: -0.2 },
        medianRaw: { x: 0.25, y: -0.2 },
        madRaw: { x: 0, y: 0 },
        mappedViewportPx: { x: 120, y: 90 },
        residualPx: 22,
      },
    ];
    const fit = { distToScreen: 90, xIntercept: -0.15, yIntercept: 0.45, meanResidualPx: 24 };

    // accepted fit, verification still pending → no verification claim
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        target: null,
        calibration: { step: 0, corner: "top-left", progress: 0.1, phase: "validating" },
        calibrationDiagnostics: {
          points: basePoints,
          fit,
          rejected: false,
          validated: null,
          rejectedDuringCalibration: { settling: 0, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    let fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("accepted");
    expect(fitLine?.textContent).not.toContain("verified");

    // verification FAILED → "accepted · NOT verified" (the field-evidence
    // wording: a fit can be accepted and still never verified)
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: {
          points: basePoints,
          fit,
          rejected: false,
          validated: false,
          rejectedDuringCalibration: { settling: 0, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("accepted · NOT verified");

    // verification PASSED → "accepted · verified"
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        calibrationDiagnostics: {
          points: basePoints,
          fit,
          rejected: false,
          validated: true,
          rejectedDuringCalibration: { settling: 0, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("accepted · verified");
  });

  it("Phase 17.3: the fit line shows the held-out mean when the fit recorded one", async () => {
    const controller = await startPanel();
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const point = {
      index: 0,
      name: "top-left",
      target: { x: 0.1, y: 0.1 },
      targetViewportPx: { x: 102, y: 77 },
      acceptedSamples: 30,
      meanRaw: { x: 0.25, y: -0.2 },
      medianRaw: { x: 0.25, y: -0.2 },
      madRaw: { x: 0, y: 0 },
      mappedViewportPx: { x: 120, y: 90 },
      residualPx: 22,
    };
    // without a held-out summary the fit line is the legacy wording
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: {
          points: [point],
          fit: { distToScreen: 63, xIntercept: 0.32, yIntercept: -0.1, meanResidualPx: 207 },
          rejected: true,
          validated: null,
          rejectedDuringCalibration: { settling: 4120, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    let fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).not.toContain("held-out");

    // with one, the independent-validation number is on the record
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: {
          points: [point],
          fit: {
            distToScreen: 63,
            xIntercept: 0.32,
            yIntercept: -0.1,
            meanResidualPx: 207,
            heldOut: { meanPx: 268, maxPx: 773 },
          },
          rejected: true,
          validated: null,
          rejectedDuringCalibration: { settling: 4120, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("REJECTED (mapping not used)");
    expect(fitLine?.textContent).toContain("held-out mean 268px");
  });

  it("Phase 17.4: the verified fit line is labeled with its scope — the calibration positions", async () => {
    const controller = await startPanel();
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const point = {
      index: 0,
      name: "top-left",
      target: { x: 0.1, y: 0.1 },
      targetViewportPx: { x: 102, y: 77 },
      acceptedSamples: 30,
      meanRaw: { x: 0.25, y: -0.2 },
      medianRaw: { x: 0.25, y: -0.2 },
      madRaw: { x: 0, y: 0 },
      mappedViewportPx: { x: 120, y: 90 },
      residualPx: 22,
    };
    // verified=true labels the SCOPE: the verification re-checks the same
    // nine calibration positions (Phase 17.4/T5 — no independent pass yet).
    // The 17.2 substring assertions ("accepted · verified") stay satisfied.
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        calibrationDiagnostics: {
          points: [point],
          fit: { distToScreen: 63, xIntercept: 0.32, yIntercept: -0.1, meanResidualPx: 207 },
          rejected: false,
          validated: true,
          rejectedDuringCalibration: { settling: 4120, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    const fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("accepted · verified (calibration positions)");
    // NOT-verified wording is unchanged (no scope claim on a failed check)
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: {
          points: [point],
          fit: { distToScreen: 63, xIntercept: 0.32, yIntercept: -0.1, meanResidualPx: 207 },
          rejected: false,
          validated: false,
          rejectedDuringCalibration: { settling: 4120, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    expect(
      container!.querySelector('[data-testid="cal-fit-summary"]')?.textContent
    ).toContain("accepted · NOT verified");
  });

  it("the panel passes emitGazePoint to the adapter (the diagnostic is wired, not decorative)", async () => {
    const controller = await startPanel();
    expect(controller.opts.emitGazePoint).toBe(true);
  });
});

describe("Phase 16.3 — per-target calibration evidence UI + honest progress phases", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  it("the calibration line distinguishes settling from collecting with real progress", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 2, corner: "top-right", progress: 0, phase: "settling" },
      });
    });
    expect(container!.textContent).toContain("Calibration 3 of 9");
    expect(container!.textContent).toContain("settling");

    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 2, corner: "top-right", progress: 0.4, phase: "collecting" },
      });
    });
    expect(container!.textContent).toContain("collecting 40%");
    // progress comes from the adapter's accepted-sample counts — the panel
    // only renders what the status carries (never fabricates its own)
    expect(container!.textContent).not.toContain("settling — hold still");
  });

  it("per-target evidence is opt-in off by default, honest when absent, and renders per-point rows + fit verdict", async () => {
    const controller = await startPanel();
    expect(controller.opts.collectCalibrationDiagnostics).toBe(true);

    // a running status carrying the evidence bundle arrives
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        calibrationDiagnostics: {
          points: [
            {
              index: 0,
              name: "top-left",
              target: { x: 0.1, y: 0.1 },
              targetViewportPx: { x: 102, y: 77 },
              acceptedSamples: 30,
              meanRaw: { x: 0.25, y: -0.2 },
              medianRaw: { x: 0.25, y: -0.2 },
              madRaw: { x: 0.004, y: 0.003 },
              mappedViewportPx: { x: 120, y: 90 },
              residualPx: 22,
            },
            {
              index: 1,
              name: "top-center",
              target: { x: 0.5, y: 0.1 },
              targetViewportPx: { x: 512, y: 77 },
              acceptedSamples: 30,
              meanRaw: { x: 0, y: -0.2 },
              medianRaw: { x: 0, y: -0.2 },
              madRaw: { x: 0, y: 0 },
              mappedViewportPx: null,
              residualPx: null,
            },
          ],
          fit: { distToScreen: 90, xIntercept: -0.15, yIntercept: 0.45, meanResidualPx: 336 },
          rejected: true,
          validated: null, // fit rejected → verification never ran
          rejectedDuringCalibration: { settling: 4, staleFrame: 1, invalidCoord: 0 },
        },
      });
    });

    // checkbox off (default) → the table is not rendered (uncluttered)
    expect(container!.querySelector('[data-testid="gaze-cal-diag"]')).toBeNull();

    // opt in → per-point rows with the REAL numbers, absent values stay absent
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const table = container!.querySelector('[data-testid="gaze-cal-diag"]');
    expect(table).not.toBeNull();
    const rows = container!.querySelectorAll('[data-testid="cal-point-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("top left");
    expect(rows[0].textContent).toContain("n=30");
    expect(rows[0].textContent).toContain("0.250"); // median raw x
    expect(rows[0].textContent).toContain("0.004"); // MAD x
    expect(rows[0].textContent).toContain("residual 22px");
    // an absent mapping stays "unavailable" — never rendered as zero
    expect(rows[1].textContent).toContain("mapped (unavailable)");
    expect(rows[1].textContent).toContain("residual unavailable");
    const fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("distance 90cm");
    expect(fitLine?.textContent).toContain("336px");
    expect(fitLine?.textContent).toContain("REJECTED (mapping not used)");
    // a REJECTED fit shows no verification claim at all (validated: null)
    expect(fitLine?.textContent).not.toContain("verified");
    expect(table?.textContent).toContain("4 settling · 1 stale · 0 invalid");
  });

  it("before any calibration point completes the bundle is absent → honest 'no data' message", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({ state: "calibrating", calibration: { step: 0, corner: "top-left", progress: 0.1, phase: "collecting" } });
    });
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    expect(container!.querySelector('[data-testid="gaze-cal-diag"]')?.textContent).toContain(
      "No calibration data yet."
    );
  });
});

describe("Phase 16.4 — calibration rows show the fit input (mean) for reconciliation", () => {
  it("R2. each row displays the mean raw (the exact fit input) alongside the median — a user can reconcile mapped/residual from displayed values", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    const controller = peekrControllerInstances[peekrControllerInstances.length - 1];

    // one outlier-contaminated point: mean ≠ median (the M6 signature)
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        calibrationDiagnostics: {
          points: [
            {
              index: 0,
              name: "center",
              target: { x: 0.5, y: 0.5 },
              targetViewportPx: { x: 512, y: 384 },
              acceptedSamples: 30,
              meanRaw: { x: 0.527, y: 0.08 },
              medianRaw: { x: 0.2, y: 0.08 },
              madRaw: { x: 0.001, y: 0 },
              mappedViewportPx: { x: 700, y: 400 },
              residualPx: 188,
            },
          ],
          fit: { distToScreen: 52, xIntercept: -0.1, yIntercept: 0.3, meanResidualPx: 188 },
          rejected: true,
          validated: null, // fit rejected → verification never ran
          rejectedDuringCalibration: { settling: 2, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const row = container!.querySelector('[data-testid="cal-point-row"]');
    // the FIT INPUT (mean) is shown — mapped/residual derive from it, so the
    // row is self-consistent even when the median disagrees (outliers)
    expect(row?.textContent).toContain("raw mean (0.527, 0.080)");
    expect(row?.textContent).toContain("med (0.200, 0.080)");
    expect(row?.textContent).toContain("mapped (700, 400)px");
    expect(row?.textContent).toContain("target (512, 384)px");
    expect(row?.textContent).toContain("residual 188px");
    // and the user can verify: hypot(700-512, 400-384) ≈ 188.7 → 188px shown
  });
});

describe("Phase 17: audio-first voice guidance wiring", () => {
  function voiceSwitch() {
    return Array.from(container!.querySelectorAll("button")).find(
      (b) =>
        b.getAttribute("role") === "switch" &&
        b.getAttribute("aria-labelledby") === "gaze-voice-label"
    );
  }

  function liveRegionFor(prefix: string) {
    return Array.from(container!.querySelectorAll("p")).find((p) =>
      p.textContent?.includes(prefix)
    );
  }

  async function startPanel() {
    await act(async () => {
      findButton("Start")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
  }

  it("voice guidance defaults ON; guidance-adjacent live regions are demoted (item 16)", async () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    expect(voiceSwitch()?.getAttribute("aria-checked")).toBe("true");
    await startPanel();
    // with voice ON, the screen reader must NOT double-announce what the
    // TTS pipeline speaks → aria-live="off" on the guidance-adjacent lines
    expect(liveRegionFor("Gaze Control:")?.getAttribute("aria-live")).toBe("off");
    expect(liveRegionFor("Calibration 1 of 9")?.getAttribute("aria-live")).toBe(
      "off"
    );
    // accessible repeat of the CURRENT instruction is offered
    expect(findButton("Repeat instruction")).toBeDefined();
  });

  it("gazeVoice=false keeps the ORIGINAL polite live regions and hides Repeat (item 16)", async () => {
    setStoredSettings({ gazeControl: true, gazeVoice: false });
    renderPanel();
    expect(voiceSwitch()?.getAttribute("aria-checked")).toBe("false");
    await startPanel();
    expect(liveRegionFor("Gaze Control:")?.getAttribute("aria-live")).toBe(
      "polite"
    );
    expect(liveRegionFor("Calibration 1 of 9")?.getAttribute("aria-live")).toBe(
      "polite"
    );
    expect(findButton("Repeat instruction")).toBeUndefined();
  });

  it("the voice toggle persists via the settings store", async () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      voiceSwitch()!.click();
    });
    expect(voiceSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(
      JSON.parse(window.localStorage.getItem("pathfinder_settings")!).gazeVoice
    ).toBe(false);
  });

  it("voice service ABSENT (no speechSynthesis) never breaks visual/keyboard controls (item 15)", async () => {
    // jsdom has no speechSynthesis — the exact "TTS unavailable" environment
    const original = (window as any).speechSynthesis;
    delete (window as any).speechSynthesis;
    try {
      setStoredSettings({ gazeControl: true });
      renderPanel();
      await startPanel();
      expect(statusLine()).toBe("Gaze Control: CALIBRATING"); // visual path intact
      expect(findButton("Stop")).toBeDefined(); // keyboard path intact
      await act(async () => {
        findButton("Stop")!.click();
      });
      expect(statusLine()).toBe("Gaze Control: OFF");
    } finally {
      if (original !== undefined) (window as any).speechSynthesis = original;
    }
  });

  it("the adapter's onGuidance seam is wired and safe to drive", async () => {
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await startPanel();
    const opts = peekrControllerInstances[0].opts;
    expect(typeof opts.onGuidance).toBe("function");
    // driving guidance events must never crash the panel (speech is a no-op
    // here — no speechSynthesis — which is itself the resilience path)
    await act(async () => {
      opts.onGuidance({ kind: "camera-started" });
      opts.onGuidance({ kind: "face", condition: "no-face" });
      opts.onGuidance({ kind: "calibration-failed" });
    });
    expect(statusLine()).toBe("Gaze Control: CALIBRATING");
  });
});

describe("Phase 17.1 — slow calibration visuals (white target, black cursor, stage UI)", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  it("the production slow-calibration options are wired into the adapter (item: wiring)", async () => {
    const controller = await startPanel();
    const slow = controller.opts.slowCalibration;
    expect(slow).toBeDefined();
    expect(slow.faceStage).toBe(true);
    expect(slow.faceStableMs).toBeGreaterThan(0);
    expect(slow.speechTimeoutMs).toBeGreaterThan(0);
    expect(slow.minDisplayMs).toBeGreaterThan(0);
    expect(slow.validation).toEqual({
      enabled: true,
      radiusRatio: 0.08,
      hitsRequired: 8,
      minHoldMs: 800,
      pointTimeoutMs: 12000,
      maxRetriesPerPoint: 1,
    });
    // the speech-paced seam accepts the onSpoken completion callback
    expect(typeof controller.opts.onGuidance).toBe("function");
  });

  it("no calibration target is shown during the face-positioning stage", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 0, corner: "top-left", progress: 0, stage: "positioning" },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-cal-target"]')).toBeNull();
    expect(container!.textContent).toContain("Positioning face");
    expect(container!.textContent).toContain("Center your face");
  });

  it("the calibration target is a WHITE dot with a dark outline + halo while collecting", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 0,
          corner: "top-left",
          progress: 0.2,
          phase: "collecting",
          stage: "collecting",
        },
      });
    });
    const target = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(target).not.toBeNull();
    // jsdom serializes hex colors as rgb()
    expect(target.style.background).toBe("rgb(255, 255, 255)"); // white
    expect(target.style.border).toContain("4px solid");
    expect(target.style.border).toContain("26, 26, 26"); // #1a1a1a dark outline
    expect(target.style.width).toBe("64px");
    expect(target.style.boxShadow.length).toBeGreaterThan(0); // halo
    // the collecting progress line keeps its EXACT pre-17.1 wording
    expect(container!.textContent).toContain("Calibration 1 of 9");
    expect(container!.textContent).toContain("collecting 20%");
  });

  it("the validation stage shows its own honest text with a visible target", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 3,
          corner: "center",
          progress: 0.5,
          stage: "validating",
          validationHits: 4,
          validationHitsRequired: 8,
        },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-cal-target"]')).not.toBeNull();
    expect(container!.textContent).toContain("Verifying calibration");
    expect(container!.textContent).toContain("4/8 on-target");
    expect(container!.textContent).not.toContain("Calibration 4 of 9");
  });

  it("the provisional cursor renders during calibration WITHOUT the checkbox — black, flagged", async () => {
    const controller = await startPanel();
    // checkbox still off (default)
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 4, corner: "center-left", progress: 0.3, stage: "collecting" },
        gazePoint: { x: 0.3, y: 0.6, outOfViewport: false, provisional: true },
      });
    });
    const cursor = container!.querySelector(
      '[data-testid="gaze-cursor"]'
    ) as HTMLElement;
    expect(cursor).not.toBeNull();
    expect(cursor.getAttribute("data-provisional")).toBe("true");
    expect(cursor.style.background).toBe("rgb(0, 0, 0)"); // black cursor
    expect(cursor.style.border).toContain("255, 255, 255"); // white outline
    expect(cursor.style.left).toBe("30%");
    expect(cursor.style.top).toBe("60%");
    // the accepted-mapping cursor during validation is NOT provisional
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 1, corner: "top-center", progress: 0, stage: "validating" },
        gazePoint: { x: 0.5, y: 0.1, outOfViewport: false },
      });
    });
    const real = container!.querySelector(
      '[data-testid="gaze-cursor"]'
    ) as HTMLElement;
    expect(real.getAttribute("data-provisional")).toBe("false");
    expect(real.style.background).toBe("rgb(0, 0, 0)");
  });

  it("running shows cursor automatically upon entering running (no opt-in restriction)", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        gazePoint: { x: 0.2, y: 0.2, outOfViewport: false },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).not.toBeNull();
  });
});

describe("Phase 17.5 — independent held-out validation visuals (T6)", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  const basePoint = {
    index: 0,
    name: "top-left",
    target: { x: 0.1, y: 0.1 },
    targetViewportPx: { x: 102, y: 77 },
    acceptedSamples: 30,
    meanRaw: { x: 0.25, y: -0.2 },
    medianRaw: { x: 0.25, y: -0.2 },
    madRaw: { x: 0, y: 0 },
    mappedViewportPx: { x: 120, y: 90 },
    residualPx: 22,
  };
  const fit = {
    distToScreen: 90,
    xIntercept: -0.15,
    yIntercept: 0.45,
    meanResidualPx: 24,
  };

  it("held-out targets render as white dots at the 30%/70% viewport fractions with honest progress text", async () => {
    const controller = await startPanel();
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 0,
          corner: "independent-top-left",
          progress: 0,
          stage: "independent-validating",
          validationHits: 3,
          validationHitsRequired: 8,
        },
      });
    });
    const target = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(target).not.toBeNull();
    // the exact held-out viewport fractions (upstream validationPoints)
    expect(target.style.top).toBe("30%");
    expect(target.style.left).toBe("30%");
    // progress + hint text name the held-out stage and its gate honestly
    expect(container!.textContent).toContain("Independent held-out check");
    expect(container!.textContent).toContain("point 1 of 4");
    expect(container!.textContent).toContain("3/8 on-target");
    expect(container!.textContent).toContain("Gaze stays off until all four pass");
    expect(container!.textContent).toContain(
      "never used to fit the mapping"
    );
    // the bottom-right held-out position is the mirrored 70%/70%
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 3,
          corner: "independent-bottom-right",
          progress: 0,
          stage: "independent-validating",
          validationHits: 0,
          validationHitsRequired: 8,
        },
      });
    });
    const br = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(br.style.top).toBe("70%");
    expect(br.style.left).toBe("70%");
  });

  it("the fit line gains the independent-validation suffix only when the held-out outcome is known", async () => {
    const controller = await startPanel();
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    const bundle = (extra: Record<string, unknown>) => ({
      points: [basePoint],
      fit,
      rejected: false,
      validated: true,
      rejectedDuringCalibration: { settling: 0, staleFrame: 0, invalidCoord: 0 },
      ...extra,
    });

    // held-out pass never ran (legacy/17.4 flow) → no independent suffix
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        calibrationDiagnostics: bundle({ independentValidated: null }),
      });
    });
    let fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("verified (calibration positions)");
    expect(fitLine?.textContent).not.toContain("independent validation");

    // held-out pass passed → both facts on the record
    await act(async () => {
      controller.opts.onStatus({
        state: "running",
        target: null,
        calibrationDiagnostics: bundle({ independentValidated: true }),
      });
    });
    fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain(
      "verified (calibration positions) · independent validation passed"
    );

    // held-out pass failed → honest failure suffix (state is invalid)
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: bundle({ independentValidated: false }),
      });
    });
    fitLine = container!.querySelector('[data-testid="cal-fit-summary"]');
    expect(fitLine?.textContent).toContain("independent validation failed");
  });

  it("held-out per-point rows show honest target/measured/residual facts — never fabricated", async () => {
    const controller = await startPanel();
    await act(async () => {
      (container!.querySelector('[data-testid="gaze-cal-diag-toggle"]') as HTMLInputElement).click();
    });
    await act(async () => {
      controller.opts.onStatus({
        state: "invalid",
        target: null,
        calibrationDiagnostics: {
          points: [basePoint],
          fit,
          rejected: false,
          validated: true,
          independentValidated: false,
          independentValidation: {
            points: [
              {
                index: 0,
                name: "independent-top-left",
                target: { x: 0.3, y: 0.3 },
                targetViewportPx: { x: 307.2, y: 230.4 },
                measuredViewportPx: { x: 922, y: 691 },
                residualPx: 755,
                passed: false,
              },
              {
                index: 1,
                name: "independent-top-right",
                target: { x: 0.7, y: 0.3 },
                targetViewportPx: { x: 716.8, y: 230.4 },
                measuredViewportPx: null,
                residualPx: null,
                passed: false,
              },
            ],
          },
          rejectedDuringCalibration: { settling: 0, staleFrame: 0, invalidCoord: 0 },
        },
      });
    });
    const rows = container!.querySelectorAll(
      '[data-testid="independent-validation-point-row"]'
    );
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain("independent top left");
    expect(rows[0].textContent).toContain("target (307, 230)px");
    expect(rows[0].textContent).toContain("measured (922, 691)px");
    expect(rows[0].textContent).toContain("residual 755px");
    expect(rows[0].textContent).toContain("failed");
    // a point with no fresh in-viewport data keeps honest nulls
    expect(rows[1].textContent).toContain("measured (no fresh in-viewport data)");
    expect(rows[1].textContent).toContain("residual unavailable");
  });
});

describe("Phase 18 - dense grid honest totals + pre-fit cursor vocabulary (T3/T5)", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  it("the collecting and verifying lines speak the ACTIVE grid total - 16 dense, nine by default", async () => {
    const controller = await startPanel();

    // experimental dense flow: collecting point 5 of 16
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 4,
          corner: "dense-upper-mid-left",
          progress: 0.25,
          fitGridTotal: 16,
        },
      });
    });
    expect(container!.textContent).toContain("Calibration 5 of 16");
    // the dense sector name renders with dashes as spaces (true direction)
    expect(container!.textContent).toContain("dense upper mid left");
    expect(container!.textContent).not.toContain("of 9");

    // dense flow: verifying point 7 of 16
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 6,
          corner: "dense-lower-mid-right",
          progress: 0,
          stage: "validating",
          validationHits: 1,
          validationHitsRequired: 8,
          fitGridTotal: 16,
        },
      });
    });
    expect(container!.textContent).toContain("Verifying calibration");
    expect(container!.textContent).toContain("point 7 of 16");

    // production default (no fitGridTotal): byte-identical nine wording
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 2, corner: "top-right", progress: 0.3 },
      });
    });
    expect(container!.textContent).toContain("Calibration 3 of 9");
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: {
          step: 1,
          corner: "center",
          progress: 0,
          stage: "validating",
          validationHits: 0,
          validationHitsRequired: 8,
        },
      });
    });
    expect(container!.textContent).toContain("point 2 of 9");
  });

  it("calibrating with no mapped point states the absence honestly - never a fake cursor", async () => {
    const controller = await startPanel();
    // pre-fit collecting stage, no gazePoint yet
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 0, corner: "top-left", progress: 0 },
      });
    });
    const line = container!.querySelector('[data-testid="gaze-position"]');
    expect(line?.textContent).toContain("no mapped point yet");
    expect(line?.getAttribute("role")).toBe("status");
    // and NO cursor is rendered without a mapped point
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).toBeNull();

    // a mapped in-viewport point replaces the absence line with the cursor
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 3, corner: "top-right", progress: 0.4 },
        gazePoint: { x: 0.4, y: 0.4, outOfViewport: false, provisional: true },
      });
    });
    expect(container!.querySelector('[data-testid="gaze-position"]')).toBeNull();
    expect(container!.querySelector('[data-testid="gaze-cursor"]')).not.toBeNull();
  });
});

describe("Phase 18.1 - experimental 16-point calibration UI control (T2)", () => {
  async function startPanel() {
    installFakeMediaDevices();
    setStoredSettings({ gazeControl: true });
    renderPanel();
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    return peekrControllerInstances[peekrControllerInstances.length - 1];
  }

  function denseToggle(): HTMLInputElement {
    return container!.querySelector(
      '[data-testid="gaze-dense-grid-toggle"]'
    ) as HTMLInputElement;
  }

  it("the control exists, is clearly labelled experimental/testing, and defaults OFF (nine-point byte-identical)", async () => {
    const controller = await startPanel();
    const toggle = denseToggle();
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);
    // the label states experimental + testing-only + next-Start semantics
    const label = toggle.closest("label")!;
    expect(label.textContent).toContain("Experimental 16-point calibration");
    expect(label.textContent).toContain("testing only");
    expect(label.textContent).toContain("next Start");
    // the default session receives experimentalDenseGrid: false
    expect(controller.opts.slowCalibration.experimentalDenseGrid).toBe(false);
    // and the nine-point flow is what ran (mock emits the nine-grid corner)
    expect(container!.textContent).toContain("Calibration 1 of 9");
  });

  it("the control is disabled while a session is calibrating/running/paused (no mid-session grid change)", async () => {
    const controller = await startPanel();
    // startPanel drives the controller into "calibrating" — the control is
    // frozen for the whole session (no nine-point/sixteen-point mixing).
    expect(denseToggle().disabled).toBe(true); // calibrating
    await act(async () => {
      controller.opts.onStatus({ state: "running", target: null });
    });
    expect(denseToggle().disabled).toBe(true);
    // paused also freezes the control (no mid-session grid change)
    await act(async () => {
      controller.opts.onStatus({
        state: "paused",
        calibration: { step: 0, corner: "top-left", progress: 0 },
      });
    });
    expect(denseToggle().disabled).toBe(true);
    await act(async () => {
      controller.opts.onStatus({ state: "off", target: null });
    });
    expect(denseToggle().disabled).toBe(false);
  });

  it("opting in rebuilds the NEXT session's controller with experimentalDenseGrid: true (sessions never mix grids)", async () => {
    const first = await startPanel();
    expect(first.opts.slowCalibration.experimentalDenseGrid).toBe(false);
    // stop the nine-point session
    await act(async () => {
      findButton("Stop")!.click();
    });
    await flush();
    // opt in, then Start again — a NEW controller is built with the flag
    await act(async () => {
      denseToggle().click();
    });
    expect(denseToggle().checked).toBe(true);
    const before = peekrControllerInstances.length;
    await act(async () => {
      findButton("Start")!.click();
    });
    await flush();
    expect(peekrControllerInstances.length).toBe(before + 1);
    const second = peekrControllerInstances[peekrControllerInstances.length - 1];
    expect(second).not.toBe(first);
    expect(second.opts.slowCalibration.experimentalDenseGrid).toBe(true);
  });

  it("the sixteen dense targets render at their real 4×4 viewport positions (12/38/62/88%)", async () => {
    const controller = await startPanel();
    // top-left of the dense grid
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 0, corner: "dense-top-far-left", progress: 0 },
      });
    });
    let target = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(target.style.top).toBe("12%");
    expect(target.style.left).toBe("12%");
    // bottom-right of the dense grid
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 15, corner: "dense-bottom-far-right", progress: 0 },
      });
    });
    target = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(target.style.top).toBe("88%");
    expect(target.style.left).toBe("88%");
    // an interior point
    await act(async () => {
      controller.opts.onStatus({
        state: "calibrating",
        calibration: { step: 6, corner: "dense-lower-mid-right", progress: 0 },
      });
    });
    target = container!.querySelector(
      '[data-testid="gaze-cal-target"]'
    ) as HTMLElement;
    expect(target.style.top).toBe("62%");
    expect(target.style.left).toBe("62%");
  });
});
