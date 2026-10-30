import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GestureControlPanel gating tests (Phase 2 reachability fix).
 *
 * Only the @mediapipe/tasks-vision package is mocked (the network/wasm
 * boundary) — the REAL gesture adapter, real controller lifecycle and real
 * getUserMedia seam run end-to-end in jsdom:
 *   gestureControl=false  → panel hidden, no camera, no model
 *   gestureControl=true   → panel visible; camera requested ONLY on Start;
 *                           stop releases the camera.
 *   persistent inference failure → explicit DEGRADED state line (never a
 *                           healthy ON) with a one-shot role="alert" message
 *                           (Phase 10); the camera is never restarted.
 * Phase 1's controlEnabled is deliberately NOT part of the gate (it has no
 * user-facing toggle) — its own pipeline behavior stays covered by the
 * Phase 1 suite (tests/phase-control.test.tsx).
 */

// (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const fakeRecognizerInstances: Array<{ calls: number; close: ReturnType<typeof vi.fn> }> = [];

vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: {
    forVisionTasks: async () => ({ wasmBasePath: "test" }),
  },
  GestureRecognizer: {
    createFromOptions: async () => {
      const instance = {
        calls: 0,
        recognizeForVideo: () => ({ landmarks: [], handedness: [], gestures: [] }),
        close: vi.fn(() => {}),
      };
      fakeRecognizerInstances.push(instance);
      return instance;
    },
  },
}));

import GestureControlPanel from "@/components/GestureControlPanel";
import {
  getEnabledRemoteModalities,
  resetControlDispatch,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  resetCameraOwnershipForTests,
  getCameraOwner,
} from "@/lib/control/cameraOwnership";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function renderPanel() {
  container = document.body.appendChild(document.createElement("div"));
  act(() => {
    root = createRoot(container!);
    root!.render(<GestureControlPanel />);
  });
}

function setStoredSettings(patch: Record<string, unknown>) {
  const prev = JSON.parse(window.localStorage.getItem("pathfinder_settings") ?? "{}");
  window.localStorage.setItem("pathfinder_settings", JSON.stringify({ ...prev, ...patch }));
}

/** Installs a recording fake mediaDevices on jsdom's navigator. */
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
      .find((t) => t?.includes("Gesture Control:")) ?? null
  );
}

beforeEach(() => {
  window.localStorage.clear();
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  resetCameraOwnershipForTests();
  fakeRecognizerInstances.length = 0;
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

describe("panel visibility is gated by gestureControl ALONE", () => {
  it("1. gestureControl=false → the status/controls area is hidden (only the toggle switch remains)", () => {
    setStoredSettings({ gestureControl: false, controlEnabled: true });
    renderPanel();
    // the switch itself stays visible (it is the enable affordance)…
    const sw = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.getAttribute("role") === "switch"
    );
    expect(sw).toBeDefined();
    // …but the gated control area (status line, Start/Pause/Stop) does not exist
    expect(statusLine()).toBeNull();
    const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start");
    expect(start).toBeUndefined();
    expect(container!.querySelector("video")).toBeNull();
  });

  it("2. gestureControl=true → control area visible even when Phase 1 controlEnabled stays false", () => {
    setStoredSettings({ gestureControl: true, controlEnabled: false });
    renderPanel();
    expect(container!.querySelector("#gesture-control-title")).not.toBeNull();
    expect(statusLine()).toBe("Gesture Control: OFF");
    const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start");
    expect(start).toBeDefined();
    // the whole panel works with the Phase 1 master flag untouched
    expect(JSON.parse(window.localStorage.getItem("pathfinder_settings")!).controlEnabled).toBe(false);
  });
});

describe("camera lifecycle from the panel (real adapter, fake model boundary)", () => {
  it("3. gestureControl=true → camera is NOT requested until Start is pressed", async () => {
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    expect(gUM).not.toHaveBeenCalled(); // render alone never touches the camera
    expect(getEnabledRemoteModalities()).toEqual([]); // no gesture modality yet
    expect(getCameraOwner()).toBeNull(); // no ownership claimed
  });

  it("4. Start → gesture pipeline starts: front camera requested, modality enabled, status ON", async () => {
    const { gUM } = installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
    await act(async () => {
      start.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(gUM).toHaveBeenCalledTimes(1);
    expect(gUM.mock.calls[0][0]).toMatchObject({ video: { facingMode: "user" }, audio: false });
    expect(statusLine()).toBe("Gesture Control: ON");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getCameraOwner()?.facing).toBe("front");
    // the model boundary was actually crossed through the mocked package
    expect(fakeRecognizerInstances.length).toBe(1);
  });

  it("5. Stop → pipeline stops and the camera is released", async () => {
    const { gUM, track } = installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
    await act(async () => {
      start.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    const stop = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Stop")!;
    await act(async () => {
      stop.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(track.stop).toHaveBeenCalledTimes(1); // camera released
    expect(gUM).toHaveBeenCalledTimes(1); // no duplicate acquisition on stop
    expect(statusLine()).toBe("Gesture Control: OFF");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(getCameraOwner()).toBeNull();
  });

  it("6. persistent inference failure renders DEGRADED (never a healthy ON) with a one-shot alert (Phase 10)", async () => {
    const { gUM, track } = installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    // Fake rAF BEFORE start so the adapter's entire frame loop is driven
    // deterministically (a real-rAF callback queued pre-fake would starve).
    vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
    try {
      const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
      await act(async () => {
        start.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {});
      expect(statusLine()).toBe("Gesture Control: ON");

      // jsdom's video never reaches a usable readyState — force it so the
      // real adapter's frame loop actually calls the (now-throwing) recognizer.
      const video = container!.querySelector("video")!;
      Object.defineProperty(video, "readyState", { configurable: true, get: () => 4 });
      const instance = fakeRecognizerInstances[0] as unknown as {
        recognizeForVideo: () => never;
      };
      instance.recognizeForVideo = () => {
        throw new Error("GPU device lost");
      };

      for (let i = 0; i < 55; i++) {
        await act(async () => {
          vi.advanceTimersByTime(16);
        });
      }
      expect(statusLine()).toBe("Gesture Control: DEGRADED"); // never a healthy ON
      const alert = Array.from(container!.querySelectorAll("p")).find(
        (p) => p.getAttribute("role") === "alert"
      );
      expect(alert?.textContent).toContain("keeps failing"); // announced assertively, once
      // the camera stays open — failures never restart the pipeline
      expect(gUM).toHaveBeenCalledTimes(1);
      expect(track.stop).not.toHaveBeenCalled();
      expect(Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!.disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("7. unmount clears the frame-freeze watchdog interval (Phase 11 cleanup)", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    try {
      renderPanel();
      const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
      await act(async () => {
        start.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {});

      // the single 500ms frame-freeze watchdog exists while running…
      const idx = setIntervalSpy.mock.calls.findIndex(([, delay]) => delay === 500);
      expect(idx).toBeGreaterThanOrEqual(0);
      const handle = setIntervalSpy.mock.results[idx].value;
      expect(handle).toBeDefined();

      // …and the panel's unmount effect (controller.stop → releaseAll)
      // cancels it: no timer may outlive the component.
      act(() => {
        root!.unmount();
      });
      root = null;
      expect(clearIntervalSpy).toHaveBeenCalledWith(handle);
      expect(statusLine()).toBeNull();
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });

  it("8. unmount cancels the pending rVFC frame callback (Phase 12 cleanup)", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    // give the panel's video element rVFC so the adapter runs in
    // presented-frame mode (jsdom's element has none)
    const video = container!.querySelector("video")!;
    const callbacks = new Map<number, () => void>();
    let nextHandle = 1;
    const cancelSpy = vi.fn();
    Object.assign(video, {
      requestVideoFrameCallback: (cb: () => void) => {
        const handle = nextHandle++;
        callbacks.set(handle, cb);
        return handle;
      },
      cancelVideoFrameCallback: (handle: number) => {
        cancelSpy(handle);
        callbacks.delete(handle);
      },
    });
    try {
      const start = Array.from(container!.querySelectorAll("button")).find(
        (b) => b.textContent === "Start"
      )!;
      await act(async () => {
        start.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {});
      expect(callbacks.size).toBe(1); // the frame loop armed exactly one callback

      // unmount → controller.stop → releaseAll cancels the handle
      act(() => {
        root!.unmount();
      });
      root = null;
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(callbacks.size).toBe(0); // no live frame callback outlives the component
    } finally {
      // (rVFC methods live on this container's video only — removed with it)
    }
  });

  it("toggling the setting OFF while running stops everything immediately", async () => {
    const { track } = installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    const start = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
    await act(async () => {
      start.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {});
    expect(statusLine()).toBe("Gesture Control: ON");
    // the user flips the panel's own switch → useSettings state updates →
    // the enabled-effect stops the pipeline and the panel hides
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
    expect(track.stop).toHaveBeenCalledTimes(1); // camera released by the enabled-effect
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(statusLine()).toBeNull(); // gated control area hidden again
    expect(container!.querySelector("button[data-start-button]")).toBeNull();
  });

  it("9. Phase 16: action buttons carry data-pfvb-control targets + honest default diagnostics lines", async () => {
    installFakeMediaDevices();
    setStoredSettings({ gestureControl: true });
    renderPanel();
    const byText = (t: string) =>
      Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === t);
    // gaze dwell / pinch can resolve these — the root-cause fix for /settings
    expect(byText("Start")?.getAttribute("data-pfvb-control")).toBe("gesture-start");
    expect(byText("Pause")?.getAttribute("data-pfvb-control")).toBe("gesture-pause");
    expect(byText("Stop")?.getAttribute("data-pfvb-control")).toBe("gesture-stop");
    // diagnostics lines exist and default honestly ("—" until an intent happens)
    const lastEvent = container!.querySelector('[data-testid="gesture-last-event"]');
    expect(lastEvent?.textContent).toContain("Last event: —");
    expect(container!.querySelector('[data-testid="gesture-counts"]')).toBeNull(); // no intents yet
  });
});
