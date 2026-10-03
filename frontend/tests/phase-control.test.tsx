import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

import {
  fuseEvents,
  modalityPrecedence,
} from "@/lib/control/fusion";
import { clearActiveTask, setActiveTask } from "@/lib/dora/activeTask";
import {
  CONTROL_TARGETS,
  buildRegistry,
  controlRegistryStats,
  getControlTarget,
} from "@/lib/control/targets";
import {
  classifySafety,
  shouldExecute,
} from "@/lib/control/safety";
import {
  dispatchControlEvent,
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  makeControlEvent,
  normalizeControlEvent,
} from "@/lib/control/types";
import { attachKeyboardAdapter } from "@/lib/control/adapters/keyboard";
import { attachPointerAdapter } from "@/lib/control/adapters/pointer";
import type { ControlEvent } from "@/lib/control/types";
import type { ControlTarget } from "@/lib/control/targets";
import type { ActiveTask } from "@/lib/dora/activeTask";

/**
 * Phase 1 — multimodal control foundation tests (keyboard/pointer only;
 * no camera, no MediaPipe, no new AI).
 */

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function selectEvent(targetId: string, modality: ControlEvent["modality"] = "mouse"): ControlEvent {
  return makeControlEvent(modality, "select", { target: { id: targetId } });
}

const CLEANUP_FNS: Array<() => void> = [];

afterEach(() => {
  resetControlDispatch();
  clearActiveTask();
  while (CLEANUP_FNS.length) CLEANUP_FNS.pop()!();
});

// ---------------------------------------------------------------------------
// 1-2. ControlEvent validation
// ---------------------------------------------------------------------------

describe("ControlEvent validation", () => {
  it("1. accepts a valid event and clamps confidence", () => {
    const e = normalizeControlEvent({
      id: "e1",
      modality: "keyboard",
      type: "select",
      confidence: 5,
      ts: 123,
      target: { id: "navigate" },
    });
    expect(e).not.toBeNull();
    expect(e!.confidence).toBe(1);
    expect(e!.target!.id).toBe("navigate");
  });

  it("rejects junk: bad modality, bad type, missing id, missing target id, non-finite ts", () => {
    expect(normalizeControlEvent(null)).toBeNull();
    expect(normalizeControlEvent({ id: "x", modality: "telepathy", type: "select", confidence: 1, ts: 1 })).toBeNull();
    expect(normalizeControlEvent({ id: "x", modality: "mouse", type: "detonate", confidence: 1, ts: 1 })).toBeNull();
    expect(normalizeControlEvent({ modality: "mouse", type: "select", confidence: 1, ts: 1 })).toBeNull();
    expect(normalizeControlEvent({ id: "x", modality: "mouse", type: "select", confidence: 1, ts: 1, target: {} })).toBeNull();
    expect(normalizeControlEvent({ id: "x", modality: "mouse", type: "select", confidence: "high", ts: 1 })).toBeNull();
    expect(normalizeControlEvent({ id: "x", modality: "mouse", type: "select", confidence: 1, ts: "now" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 3-5. Target registry
// ---------------------------------------------------------------------------

describe("target registry", () => {
  it("2-4. registers the priority PFVB controls and resolves them", () => {
    const stats = controlRegistryStats();
    expect(stats.duplicateIds).toEqual([]);
    for (const id of ["navigate", "ask", "grievance", "sos", "back", "cancel"]) {
      expect(getControlTarget(id)?.id).toBe(id);
    }
    expect(getControlTarget("navigate")?.risk).toBe("low");
    expect(getControlTarget("sos")?.risk).toBe("confirm");
    expect(getControlTarget("grievance")?.risk).toBe("confirm");
  });

  it("3. duplicate target ids are reported, first wins (never silent)", () => {
    const registry = buildRegistry([
      { id: "navigate", label: "first", risk: "low", action: { kind: "route", href: "/navigate" } },
      { id: "navigate", label: "second", risk: "low", action: { kind: "route", href: "/elsewhere" } },
    ]);
    expect(registry.duplicateIds).toEqual(["navigate"]);
    expect(registry.byId["navigate"].action).toEqual({ kind: "route", href: "/navigate" });
  });

  it("5. unregistered target is not in the registry (dispatch blocks it)", () => {
    expect(getControlTarget("death-star")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6-8. Safety gate
// ---------------------------------------------------------------------------

describe("safety gate", () => {
  it("6. LOW actions classify as low (navigate/back/cancel)", () => {
    for (const id of ["navigate", "back", "cancel"]) {
      const d = classifySafety(selectEvent(id), { enabledModalities: ["mouse"] });
      expect(d.safety).toBe("low");
      expect(shouldExecute(d.safety, { nativeHandled: false })).toBe(true);
    }
  });

  it("7. CONFIRM actions (sos/grievance) route toward the existing workflow, never execute writes", () => {
    for (const id of ["sos", "grievance"]) {
      const d = classifySafety(selectEvent(id), { enabledModalities: ["mouse"] });
      expect(d.safety).toBe("confirm");
      expect(d.target?.action.kind).toBe("route"); // SPA route to the flow page
    }
  });

  it("BLOCKED: unregistered target", () => {
    const d = classifySafety(selectEvent("death-star"), { enabledModalities: ["mouse"] });
    expect(d.safety).toBe("blocked");
    expect(shouldExecute(d.safety, { nativeHandled: false })).toBe(false);
  });

  it("BLOCKED: disabled modality", () => {
    const d = classifySafety(selectEvent("navigate", "gaze"), { enabledModalities: ["keyboard"] });
    expect(d.safety).toBe("blocked");
  });
});

// ---------------------------------------------------------------------------
// 9-10. Fusion precedence + conflicts
// ---------------------------------------------------------------------------

describe("fusion (deterministic)", () => {
  const T0 = 1_000_000;

  it("9. direct mouse outranks gaze within the window", () => {
    const mouse = selectEvent("navigate", "mouse");
    const gaze = makeControlEvent("gaze", "dwell", { target: { id: "ask" } });
    gaze.ts = T0;
    mouse.ts = T0 + 50;
    const r = fuseEvents([gaze, mouse], T0 + 100);
    expect(r.winner?.modality).toBe("mouse");
    expect(r.rejected.some((e) => e.modality === "gaze")).toBe(true);
  });

  it("9b. precedence order: direct < voice < gesture < gaze/head", () => {
    expect(modalityPrecedence("mouse")).toBeLessThan(modalityPrecedence("voice"));
    expect(modalityPrecedence("keyboard")).toBeLessThan(modalityPrecedence("voice"));
    expect(modalityPrecedence("voice")).toBeLessThan(modalityPrecedence("gesture"));
    expect(modalityPrecedence("gesture")).toBeLessThan(modalityPrecedence("gaze"));
  });

  it("10. conflicting same-priority events with different targets → no winner", () => {
    const mouseNav = selectEvent("navigate", "mouse");
    mouseNav.ts = T0;
    const mouseAsk = makeControlEvent("mouse", "select", { target: { id: "ask" } });
    mouseAsk.ts = T0 + 100;
    const r = fuseEvents([mouseNav, mouseAsk], T0 + 200);
    expect(r.winner).toBeNull();
    expect(r.conflict).toBe(true);
  });

  it("same priority, same target → earliest wins (no conflict)", () => {
    const a = selectEvent("navigate", "touch");
    a.ts = T0;
    const b = selectEvent("navigate", "mouse");
    b.ts = T0 + 100;
    const r = fuseEvents([a, b], T0 + 300);
    expect(r.winner?.modality).toBe("touch");
    expect(r.conflict).toBe(false);
  });

  it("events outside the fusion window are not competitors", () => {
    const old = selectEvent("navigate", "gaze");
    old.ts = T0 - 10_000;
    const fresh = selectEvent("ask", "mouse");
    fresh.ts = T0;
    const r = fuseEvents([old, fresh], T0 + 100);
    expect(r.winner?.target?.id).toBe("ask");
  });
});

// ---------------------------------------------------------------------------
// 11-14. Keyboard + pointer adapters
// ---------------------------------------------------------------------------

describe("keyboard adapter (integration with the real dispatch gateway)", () => {
  let keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  let runAction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(document, "addEventListener").mockImplementation(((type: string, handler: (e: KeyboardEvent) => void) => {
      if (type === "keydown") keydownHandler = handler;
    }) as never);
    runAction = vi.fn();
    setControlActionExecutor({ runAction }); // DoraChat does this when mounted
  });

  afterEach(() => {
    keydownHandler = null;
    vi.restoreAllMocks();
    resetControlDispatch();
  });

  function press(key: string, target: HTMLElement | null = null) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target ?? document.body });
    keydownHandler?.(event);
    return event;
  }

  function markControl(el: HTMLElement) {
    el.setAttribute("data-pfvb-control", "navigate");
    document.body.appendChild(el);
    return el;
  }

  function wireAdapterToDispatch(onEvent: (e: ControlEvent, exec: boolean) => void) {
    CLEANUP_FNS.push(
      attachKeyboardAdapter({
        enabled: true,
        onEvent: (e, exec) => {
          onEvent(e, exec); // test observation
          dispatchControlEvent(e, { execute: exec }); // real gateway
        },
        getFocusedTargetId: () => null,
      })
    );
  }

  it("11. Enter/Space on a focused registered target → observed (native activates; gateway never double-fires)", () => {
    const onEvent = vi.fn();
    wireAdapterToDispatch(onEvent);
    const control = markControl(document.createElement("button"));
    control.focus();
    console.log("DEBUG active:", document.activeElement?.tagName, "| heard:", JSON.stringify(onEvent.mock.calls));
    press("Enter", control);
    console.log("DEBUG after press:", JSON.stringify(onEvent.mock.calls));
    expect(onEvent).toHaveBeenCalledTimes(1);
    const [event, execute] = onEvent.mock.calls[0];
    expect(event.target.id).toBe("navigate");
    expect(execute).toBe(false);
    expect(runAction).not.toHaveBeenCalled(); // native handles it — no double dispatch

    press(" ", control);
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  it("12. Escape cancels the ACTIVE TASK through the gateway (feature-owned handler)", () => {
    const onEvent = vi.fn();
    wireAdapterToDispatch(onEvent);
    const stopSpy = vi.fn();
    setActiveTask({
      type: "journey",
      route: "/journey",
      label: "Guided Journey",
      handlers: [{ id: "stopNavigation", keywords: [], description: "stop", run: stopSpy }],
    });
    press("Escape");
    expect(stopSpy).toHaveBeenCalledTimes(1); // dispatched via gateway → active-task handler
  });

  it("13. keyboard never fires while typing into text inputs", () => {
    const onEvent = vi.fn();
    wireAdapterToDispatch(onEvent);
    const input = document.createElement("input");
    document.body.appendChild(input);

    press("Escape", input);
    press("ArrowRight", input);
    press("Enter", input);
    expect(onEvent).not.toHaveBeenCalled();

    input.remove();
  });

  it("ArrowRight dispatches the active task's next handler; ArrowLeft unmapped", () => {
    const onEvent = vi.fn();
    wireAdapterToDispatch(onEvent);
    const nextSpy = vi.fn();
    setActiveTask({
      type: "journey",
      route: "/journey",
      label: "Guided Journey",
      handlers: [{ id: "nextInstruction", keywords: [], description: "next", run: nextSpy }],
    });
    press("ArrowRight");
    expect(nextSpy).toHaveBeenCalledTimes(1);

    const before = onEvent.mock.calls.length;
    press("ArrowLeft");
    expect(onEvent.mock.calls.length).toBe(before); // unmapped in Phase 1
  });

  it("disabled adapter attaches nothing", () => {
    const onEvent = vi.fn();
    const detach = attachKeyboardAdapter({ enabled: false, onEvent, getFocusedTargetId: () => null });
    expect(typeof detach).toBe("function");
    press("Escape");
    expect(onEvent).not.toHaveBeenCalled();
    detach();
  });
});

describe("pointer adapter", () => {
  let clickHandler: ((e: MouseEvent) => void) | null = null;

  beforeEach(() => {
    vi.spyOn(document, "addEventListener").mockImplementation(((type: string, handler: (e: MouseEvent) => void) => {
      if (type === "click") clickHandler = handler;
    }) as never);
  });

  afterEach(() => {
    clickHandler = null;
    vi.restoreAllMocks();
  });

  function click(target: Element) {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    clickHandler?.(event);
  }

  it("14. one click → exactly one observed event; no synthetic re-click", () => {
    const onEvent = vi.fn();
    CLEANUP_FNS.push(attachPointerAdapter({ enabled: true, onEvent }));
    const card = document.createElement("a");
    card.setAttribute("data-pfvb-control", "navigate");
    document.body.appendChild(card);

    click(card);
    expect(onEvent).toHaveBeenCalledTimes(1);
    const [event, execute] = onEvent.mock.calls[0];
    expect(event.target.id).toBe("navigate");
    expect(event.type).toBe("select");
    expect(execute).toBe(false); // native navigation continues; never double-fired
  });

  it("unregistered clicks are ignored entirely", () => {
    const onEvent = vi.fn();
    CLEANUP_FNS.push(attachPointerAdapter({ enabled: true, onEvent }));
    const plain = document.createElement("button");
    document.body.appendChild(plain);
    click(plain);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("disabled pointer adapter ignores clicks", () => {
    const onEvent = vi.fn();
    CLEANUP_FNS.push(attachPointerAdapter({ enabled: false, onEvent }));
    const card = document.createElement("a");
    card.setAttribute("data-pfvb-control", "navigate");
    document.body.appendChild(card);
    click(card);
    expect(onEvent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 15-17. Dispatch gateway → existing Dora action seam
// ---------------------------------------------------------------------------

describe("dispatch gateway → Dora seam", () => {
  beforeEach(() => {
    resetControlDispatch();
  });

  it("16. dispatch reaches the registered existing Dora action seam", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });

    const result = dispatchControlEvent(selectEvent("navigate", "keyboard"), { execute: true });
    expect(result.status).toBe("executed");
    expect(runAction).toHaveBeenCalledTimes(1);
    const action = runAction.mock.calls[0][0];
    expect(action.type).toBe("open_feature");
    expect(action.route).toBe("/navigate");
  });

  it("17. the same event id never executes twice (exactly-once)", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const event = selectEvent("navigate", "keyboard");
    const r1 = dispatchControlEvent(event, { execute: true });
    const r2 = dispatchControlEvent(event, { execute: true });
    expect(r1.status).toBe("executed");
    expect(r2.status).toBe("duplicate");
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("CONFIRM target dispatch routes to the safe workflow page (no secure write)", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    setEnabledRemoteModalities(["voice"]); // future phase: user enabled voice control
    const result = dispatchControlEvent(selectEvent("sos", "voice"), { execute: true });
    expect(result.status).toBe("executed");
    const action = runAction.mock.calls[0][0];
    expect(action.type).toBe("open_feature");
    expect(action.route).toBe("/sos"); // the flow page performs its own confirmation
  });

  it("voice without enabled modalities → BLOCKED (ships disabled by default)", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const result = dispatchControlEvent(selectEvent("sos", "voice"), { execute: true });
    expect(result.status).toBe("blocked");
    expect(runAction).not.toHaveBeenCalled();
  });

  it("BLOCKED dispatch never reaches the executor", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const result = dispatchControlEvent(selectEvent("death-star", "keyboard"), { execute: true });
    expect(result.status).toBe("blocked");
    expect(runAction).not.toHaveBeenCalled();
  });

  it("disabled modality is blocked at the gate", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const gaze = makeControlEvent("gaze", "dwell", { target: { id: "navigate" } });
    const result = dispatchControlEvent(gaze, { execute: true });
    expect(result.status).toBe("blocked"); // gaze not in enabled modalities
    expect(runAction).not.toHaveBeenCalled();
  });

  it("no executor mounted → deferred honestly (never lost silently as success)", () => {
    const result = dispatchControlEvent(selectEvent("navigate", "keyboard"), { execute: true });
    expect(result.status).toBe("deferred");
  });

  it("fusion: gaze target elsewhere + direct mouse → mouse WINS (Phase 0 rule), gaze rejected", () => {
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const mouse = selectEvent("navigate", "mouse");
    mouse.ts = 1000;
    const gaze = makeControlEvent("gaze", "dwell", { target: { id: "ask" } });
    gaze.ts = 1100;
    const r = fuseEvents([mouse, gaze], 1300);
    // Phase 0 rule: a lower-priority event (gaze) never overrides a
    // higher-priority direct input (mouse).
    expect(r.winner?.target?.id).toBe("navigate");
    expect(r.rejected.some((e) => e.modality === "gaze")).toBe(true);
    void runAction;
  });
});
