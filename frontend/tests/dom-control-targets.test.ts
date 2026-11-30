import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 16 — gesture/gaze end-to-end interaction repair.
 *
 * User-validated root causes this suite pins (evidence: real browser test at
 * http://localhost:3010/settings — camera ON, zero interaction):
 *  - GD1: THUMB_UP without a pending confirmation was silently dropped (no
 *         status emit at all).
 *  - GD2/GD3: PINCH needed a focused [data-pfvb-control] element and
 *         cancel/next/previous needed an active task — on /settings NEITHER
 *         existed, so every gesture dead-ended in the gateway.
 *  - ZD1/ZD2: gaze hit-testing resolves [data-pfvb-control] under the dwell
 *         point — /settings had ZERO such elements, so dwell could never
 *         accumulate ("Looking at: —" forever) and even a completed dwell
 *         would miss the closed target registry.
 *  - ZD3: each adapter REPLACED the enabled-remote-modality list on start,
 *         so running gaze+gesture silently disabled one of them at the
 *         safety gate.
 *
 * The fixes under test: opt-in DOM-native activation of the panels' own
 * semantic buttons (same path as a mouse click), an honest open-palm →
 * session-pause fallback when no task is active, surfaced gateway
 * status/reason in every outcome, and an additive modality lifecycle.
 */

import {
  activateDomControlTarget,
  domControlTargetIds,
  getDomControlTarget,
  DOM_CONTROL_TARGETS,
} from "@/lib/control/domTargets";
import {
  disableRemoteModality,
  enableRemoteModality,
  getEnabledRemoteModalities,
  resetControlDispatch,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { handleGestureIntent } from "@/lib/control/gestureAdapter";
import { handlePeekrDwellIntent } from "@/lib/control/peekrGazeAdapter";
import { handleGazeIntent } from "@/lib/control/gazeAdapter";
import type { GestureIntent } from "@/lib/control/gestures";

const cancelIntent: GestureIntent = { kind: "cancel", gesture: "OPEN_PALM", confidence: 0.9 };
const pinchIntent: GestureIntent = { kind: "select", gesture: "PINCH", confidence: 0.9 };

function mountButton(id: string, opts: { disabled?: boolean; tag?: string } = {}): HTMLButtonElement {
  const el = document.createElement(opts.tag ?? "button");
  el.setAttribute("data-pfvb-control", id);
  if (opts.disabled) el.setAttribute("disabled", "");
  document.body.appendChild(el);
  return el as HTMLButtonElement;
}

beforeEach(() => {
  resetControlDispatch();
  setEnabledRemoteModalities([]);
});

afterEach(() => {
  document.body.innerHTML = "";
  resetControlDispatch();
  setEnabledRemoteModalities([]);
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// domTargets — the whitelisted native-activation seam
// ---------------------------------------------------------------------------

describe("domTargets — whitelisted DOM-native activation (Phase 16)", () => {
  it("D1. the whitelist covers exactly the two panels' session-lifecycle controls", () => {
    expect(domControlTargetIds()).toEqual([
      "gesture-start",
      "gesture-pause",
      "gesture-resume",
      "gesture-stop",
      "gaze-start",
      "gaze-pause",
      "gaze-resume",
      "gaze-stop",
      "gaze-recalibrate",
      "gaze-voice",
      "gaze-repeat-instruction",
    ]);
    expect(getDomControlTarget("gaze-start")?.label).toBe("Start gaze control");
    expect(getDomControlTarget("sos")).toBeNull(); // destructive targets never whitelisted
  });

  it("D2. a whitelisted, enabled, interactive element is natively clicked", () => {
    const btn = mountButton("gaze-start");
    const click = vi.fn();
    btn.addEventListener("click", click);
    const result = activateDomControlTarget("gaze-start");
    expect(result).toEqual({ activated: true, label: "Start gaze control" });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("D3. an id outside the whitelist is refused — never guessed", () => {
    mountButton("sos"); // even a real element with the attribute is not enough
    const result = activateDomControlTarget("sos");
    expect(result.activated).toBe(false);
    if (!result.activated) expect(result.reason).toContain("not in the DOM control whitelist");
  });

  it("D4. a whitelisted id with no element on the page is an honest miss", () => {
    const result = activateDomControlTarget("gesture-stop");
    expect(result.activated).toBe(false);
    if (!result.activated) expect(result.reason).toContain("no element marked");
  });

  it("D5. a non-interactive element with the attribute is refused", () => {
    const div = mountButton("gaze-pause", { tag: "div" });
    const result = activateDomControlTarget("gaze-pause");
    expect(result.activated).toBe(false);
    if (!result.activated) expect(result.reason).toContain("not an interactive control");
    div.remove();
  });

  it("D6. a disabled control is refused — the control's own disabled state wins", () => {
    const btn = mountButton("gaze-recalibrate", { disabled: true });
    const click = vi.fn();
    btn.addEventListener("click", click);
    const result = activateDomControlTarget("gaze-recalibrate");
    expect(result.activated).toBe(false);
    if (!result.activated) expect(result.reason).toContain("disabled");
    expect(click).not.toHaveBeenCalled();
    btn.remove();
  });

  it("D7. aria-disabled=true is treated as disabled too", () => {
    const btn = mountButton("gesture-pause");
    btn.setAttribute("aria-disabled", "true");
    const result = activateDomControlTarget("gesture-pause");
    expect(result.activated).toBe(false);
    btn.remove();
  });

  it("D8. a link with the whitelisted attribute is activatable (native semantics)", () => {
    const a = document.createElement("a");
    a.setAttribute("data-pfvb-control", "gaze-stop");
    a.setAttribute("href", "#");
    const click = vi.fn((e: Event) => e.preventDefault());
    a.addEventListener("click", click);
    document.body.appendChild(a);
    const result = activateDomControlTarget("gaze-stop");
    expect(result).toEqual({ activated: true, label: "Stop gaze control" });
    expect(click).toHaveBeenCalledTimes(1);
    a.remove();
  });
});

// ---------------------------------------------------------------------------
// additive modality lifecycle (ZD3)
// ---------------------------------------------------------------------------

describe("remote-modality lifecycle — additive, never clobbering (Phase 16)", () => {
  it("M1. enabling gesture while gaze is enabled keeps BOTH enabled", () => {
    enableRemoteModality("gaze");
    enableRemoteModality("gesture");
    expect(getEnabledRemoteModalities()).toEqual(["gaze", "gesture"]);
  });

  it("M2. disabling one modality never clears the other", () => {
    enableRemoteModality("gaze");
    enableRemoteModality("gesture");
    disableRemoteModality("gesture");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
  });

  it("M3. enable is idempotent; disable of an absent modality is a no-op", () => {
    enableRemoteModality("gaze");
    enableRemoteModality("gaze");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
    disableRemoteModality("voice");
    expect(getEnabledRemoteModalities()).toEqual(["gaze"]);
  });

  it("M4. the replace-style setter still works (tests/reset contract)", () => {
    enableRemoteModality("gaze");
    setEnabledRemoteModalities(["voice"]);
    expect(getEnabledRemoteModalities()).toEqual(["voice"]);
  });
});

// ---------------------------------------------------------------------------
// gesture intent → DOM-native fallback + surfaced gateway result (GD2/GD3)
// ---------------------------------------------------------------------------

describe("handleGestureIntent — Phase 16 DOM fallback and honest outcomes", () => {
  const baseDeps = {
    gestureConfirmPending: false,
    consumePendingConfirmation: () => null,
    getFocusedControlTargetId: () => null as string | null,
    dispatch: () => null as null | { status?: string; reason?: string },
  };

  it("G1. PINCH with a focused whitelisted control natively activates it", () => {
    const btn = mountButton("gesture-pause");
    const click = vi.fn();
    btn.addEventListener("click", click);
    const outcome = handleGestureIntent(pinchIntent, {
      ...baseDeps,
      getFocusedControlTargetId: () => "gesture-pause",
      activateDomTarget: activateDomControlTarget,
    });
    expect(outcome.action).toBe("dispatched");
    expect(outcome.reason).toContain("native control (Pause gesture control)");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("G2. PINCH with a focused id that is neither registry nor whitelist stays an honest no-target", () => {
    const outcome = handleGestureIntent(pinchIntent, {
      ...baseDeps,
      getFocusedControlTargetId: () => "mystery-control",
      activateDomTarget: activateDomControlTarget,
    });
    expect(outcome.action).toBe("no-target");
    expect(outcome.reason).toContain("mystery-control");
    expect(outcome.reason).toContain("not in the DOM control whitelist");
  });

  it("G3. without the optional dep the pre-Phase-16 behaviour is kept", () => {
    const outcome = handleGestureIntent(pinchIntent, {
      ...baseDeps,
      getFocusedControlTargetId: () => "gesture-pause",
    });
    expect(outcome.action).toBe("no-target");
    expect(outcome.reason).toBe("PINCH with no focused registered target — no action (never guessed)");
  });

  it("G4. the gateway's own status/reason is surfaced in the outcome", () => {
    const outcome = handleGestureIntent(cancelIntent, {
      ...baseDeps,
      dispatch: () => ({ status: "no-op", reason: "no active task for task command" }),
    });
    expect(outcome.action).toBe("dispatched");
    expect(outcome.dispatchStatus).toBe("no-op");
    expect(outcome.dispatchReason).toContain("no active task");
  });

  it("G5. a registry-targeted select still goes through the gateway unchanged", () => {
    const dispatch = vi.fn(() => ({ status: "deferred", reason: "no Dora instance mounted" }));
    const outcome = handleGestureIntent(pinchIntent, {
      ...baseDeps,
      getFocusedControlTargetId: () => "navigate", // registry id (pre-registered)
      dispatch,
    });
    // "navigate" is a REGISTRY target → gateway path (no DOM fallback needed)
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(outcome.action).toBe("dispatched");
    expect(outcome.dispatchStatus).toBe("deferred");
  });
});

// ---------------------------------------------------------------------------
// gaze dwell intent → DOM-native fallback (ZD1/ZD2)
// ---------------------------------------------------------------------------

describe("gaze dwell intents — Phase 16 DOM-native fallback", () => {
  const gazeDeps = {
    getFocusedGazeTargetId: () => null as string | null,
    dispatch: () => null as null | { status?: string; reason?: string },
  };
  const dwell = { targetId: "gaze-start", confidence: 0.9 } as Parameters<
    typeof handlePeekrDwellIntent
  >[0];

  it("Z1. peekr: a dwell on a whitelisted DOM control natively activates it", () => {
    const btn = mountButton("gaze-start");
    const click = vi.fn();
    btn.addEventListener("click", click);
    const outcome = handlePeekrDwellIntent(dwell, {
      ...gazeDeps,
      activateDomTarget: activateDomControlTarget,
    });
    expect(outcome.action).toBe("dispatched");
    expect(outcome.reason).toContain("native control (Start gaze control)");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("Z2. peekr: a dwell on an id with no element stays an honest no-target with the reason", () => {
    const outcome = handlePeekrDwellIntent(dwell, {
      ...gazeDeps,
      activateDomTarget: activateDomControlTarget,
    });
    expect(outcome.action).toBe("no-target");
    expect(outcome.reason).toContain("no element marked");
  });

  it("Z3. peekr: without the optional dep the pre-Phase-16 behaviour is kept", () => {
    const outcome = handlePeekrDwellIntent(dwell, gazeDeps);
    expect(outcome.action).toBe("no-target");
    expect(outcome.reason).toBe("dwell on unregistered/absent target — no action (never guessed)");
  });

  it("Z4. legacy gaze adapter: same DOM-native fallback contract", () => {
    const btn = mountButton("gaze-recalibrate");
    const click = vi.fn();
    btn.addEventListener("click", click);
    const outcome = handleGazeIntent(
      { targetId: "gaze-recalibrate", confidence: 0.9 } as typeof dwell,
      { ...gazeDeps, activateDomTarget: activateDomControlTarget }
    );
    expect(outcome.action).toBe("dispatched");
    expect(click).toHaveBeenCalledTimes(1);
    btn.remove();
  });

  it("Z5. a registry target (navigate) still goes through the gateway, with status surfaced", () => {
    const dispatch = vi.fn(() => ({ status: "blocked", reason: "modality disabled: gaze" }));
    const outcome = handlePeekrDwellIntent(
      { targetId: "navigate", confidence: 0.9 } as typeof dwell,
      { ...gazeDeps, dispatch }
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(outcome.action).toBe("dispatched");
    expect(outcome.dispatchStatus).toBe("blocked");
    expect(outcome.dispatchReason).toContain("modality disabled");
  });

  it("Z6. null targetId never activates anything", () => {
    const outcome = handlePeekrDwellIntent(
      { targetId: null, confidence: 0.9 } as unknown as typeof dwell,
      { ...gazeDeps, activateDomTarget: activateDomControlTarget }
    );
    expect(outcome.action).toBe("no-target");
    expect(DOM_CONTROL_TARGETS.some((t) => t.id === "")).toBe(false);
  });
});
