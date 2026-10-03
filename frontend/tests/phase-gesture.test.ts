import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GestureEngine,
  classifyPose,
  pinchDistance,
  resolveIntentAction,
  type GestureFrameInput,
  type GestureIntent,
  type GestureLandmarks,
} from "@/lib/control/gestures";
import {
  createGestureController,
  handleGestureIntent,
  type GestureStatus,
} from "@/lib/control/gestureAdapter";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
  resetCameraOwnershipForTests,
} from "@/lib/control/cameraOwnership";
import {
  getPendingConfirmation,
  consumePendingConfirmation,
  resetPendingConfirmationForTests,
  setPendingConfirmation,
} from "@/lib/control/confirmation";
import {
  dispatchControlEvent,
  getEnabledRemoteModalities,
  resetControlDispatch,
  setControlActionExecutor,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import { makeControlEvent } from "@/lib/control/types";
import { setActiveTask, clearActiveTask } from "@/lib/dora/activeTask";

/**
 * Phase 2 — deterministic hand-gesture tests. No camera, no MediaPipe, no
 * network: synthetic normalized landmarks + a pure temporal engine, plus the
 * adapter's intent mapping into the EXISTING Phase 1 dispatch gateway.
 */

// ---------------------------------------------------------------------------
// Synthetic hands (geometry pinned to the classification heuristics)
// ---------------------------------------------------------------------------

function baseHand(): GestureLandmarks {
  // wrist (0.5, 0.9), middle MCP (0.5, 0.6) → hand size = 0.3
  const lm: GestureLandmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.9 }));
  lm[0] = { x: 0.5, y: 0.9 };
  lm[9] = { x: 0.5, y: 0.6 };
  return lm;
}

/** Open palm: four fingers extended, thumb spread out to the side. */
function openPalm(wristX = 0.5): GestureLandmarks {
  const lm = baseHand();
  const dx = wristX - 0.5;
  lm[0] = { x: wristX, y: 0.9 };
  lm[4] = { x: 0.16 + dx, y: 0.6 };
  lm[5] = { x: 0.42 + dx, y: 0.62 };
  lm[6] = { x: 0.42 + dx, y: 0.52 };
  lm[8] = { x: 0.42 + dx, y: 0.4 };
  lm[10] = { x: 0.5 + dx, y: 0.48 };
  lm[12] = { x: 0.5 + dx, y: 0.36 };
  lm[14] = { x: 0.58 + dx, y: 0.48 };
  lm[16] = { x: 0.58 + dx, y: 0.4 };
  lm[18] = { x: 0.65 + dx, y: 0.52 };
  lm[20] = { x: 0.65 + dx, y: 0.46 };
  return lm;
}

/** Thumbs up: thumb raised, four fingertips curled near the palm. */
function thumbUp(): GestureLandmarks {
  const lm = baseHand();
  lm[2] = { x: 0.47, y: 0.62 };
  lm[3] = { x: 0.45, y: 0.53 };
  lm[4] = { x: 0.45, y: 0.45 };
  lm[5] = { x: 0.44, y: 0.66 };
  lm[6] = { x: 0.45, y: 0.63 };
  lm[8] = { x: 0.46, y: 0.68 };
  lm[10] = { x: 0.5, y: 0.66 };
  lm[12] = { x: 0.5, y: 0.68 };
  lm[14] = { x: 0.54, y: 0.66 };
  lm[16] = { x: 0.54, y: 0.7 };
  lm[18] = { x: 0.56, y: 0.7 };
  lm[20] = { x: 0.57, y: 0.73 };
  return lm;
}

/** Pinch: thumb tip ↔ index tip separated by dNorm × hand size, others curled. */
function pinch(dNorm: number, wristX = 0.5): GestureLandmarks {
  const lm = baseHand();
  const dx = wristX - 0.5;
  lm[0] = { x: wristX, y: 0.9 };
  lm[2] = { x: 0.47 + dx, y: 0.7 };
  lm[3] = { x: 0.45 + dx, y: 0.62 };
  lm[4] = { x: 0.44 + dx, y: 0.55 };
  lm[5] = { x: 0.46 + dx, y: 0.66 };
  lm[6] = { x: 0.46 + dx, y: 0.63 };
  lm[8] = { x: 0.44 + dx + dNorm * 0.3, y: 0.55 };
  lm[10] = { x: 0.5 + dx, y: 0.66 };
  lm[12] = { x: 0.5 + dx, y: 0.68 };
  lm[14] = { x: 0.54 + dx, y: 0.66 };
  lm[16] = { x: 0.54 + dx, y: 0.7 };
  lm[18] = { x: 0.56 + dx, y: 0.7 };
  lm[20] = { x: 0.57 + dx, y: 0.73 };
  return lm;
}

function frame(landmarks: GestureLandmarks | null, t: number, score = 0.9): GestureFrameInput {
  return { landmarks, score, t };
}

function runFrames(
  engine: GestureEngine,
  frames: Array<GestureLandmarks | null>,
  startT = 0,
  step = 50,
  score = 0.9
): GestureIntent[] {
  const intents: GestureIntent[] = [];
  frames.forEach((lm, i) => {
    const intent = engine.processFrame(frame(lm, startT + i * step, score));
    if (intent) intents.push(intent);
  });
  return intents;
}

// ---------------------------------------------------------------------------

beforeEach(() => {
  resetControlDispatch();
  resetCameraOwnershipForTests();
  resetPendingConfirmationForTests();
  setEnabledRemoteModalities([]);
  clearActiveTask();
});
afterEach(() => {
  resetControlDispatch();
  resetCameraOwnershipForTests();
  resetPendingConfirmationForTests();
  setEnabledRemoteModalities([]);
  clearActiveTask();
  vi.restoreAllMocks();
});

describe("pose classification (deterministic geometry)", () => {
  it("1. OPEN_PALM detected from extended fingers + spread thumb", () => {
    const pose = classifyPose(openPalm());
    expect(pose.pose).toBe("OPEN_PALM");
    expect(pose.confidence).toBeGreaterThanOrEqual(0.6);
  });

  it("2. THUMB_UP detected from raised thumb + curled fingers", () => {
    const pose = classifyPose(thumbUp());
    expect(pose.pose).toBe("THUMB_UP");
    expect(pose.confidence).toBeGreaterThanOrEqual(0.6);
  });

  it("3. pinch distance: thumb-index gap normalized by hand size", () => {
    expect(pinchDistance(pinch(0.15))).toBeCloseTo(0.15, 5);
    expect(pinchDistance(pinch(0.6))).toBeCloseTo(0.6, 5);
    // hand size is wrist→middle MCP = 0.3 in the synthetic hand
    const lm = pinch(0.2);
    const gap = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y);
    expect(gap / 0.3).toBeCloseTo(0.2, 5);
  });
});

describe("pinch hysteresis + deliberate hold", () => {
  it("4. hysteresis: mid-zone between engage/release keeps the pinch engaged", () => {
    const engine = new GestureEngine();
    // engage at d=0.20 (< 0.28) …
    const intents: GestureIntent[] = [];
    intents.push(...runFrames(engine, [pinch(0.2), pinch(0.2)], 0, 50));
    // … drift into the dead zone 0.35 (release is 0.42) — must STAY engaged …
    intents.push(...runFrames(engine, [pinch(0.35), pinch(0.35), pinch(0.35), pinch(0.35), pinch(0.35)], 100, 50));
    // … deliberate hold 300ms from engagement (t=0) → select fires at t≥300.
    expect(intents.some((i) => i.kind === "select" && i.gesture === "PINCH")).toBe(true);
  });

  it("pinch released before the hold completes never fires", () => {
    const engine = new GestureEngine();
    const intents = runFrames(engine, [
      pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.6), pinch(0.6), pinch(0.6), pinch(0.6),
    ]);
    expect(intents).toHaveLength(0);
  });

  it("re-engaging after release can fire again (new engagement, new hold)", () => {
    const engine = new GestureEngine();
    const intents = runFrames(
      engine,
      [
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), // fire ~t=300
        pinch(0.6), pinch(0.6), // release
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), // re-engage t=450 → hold t=750
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2),
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2),
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2),
        pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), pinch(0.2), // t=1750+
      ],
      0,
      50
    );
    const selects = intents.filter((i) => i.kind === "select");
    // cooldown (1500ms from the first fire at t≈300) gates the second fire to t≥1800
    expect(selects.length).toBe(2);
    expect(intents[0].kind).toBe("select");
  });

  it("15. PINCH with no focused registered target → no action (never guessed)", () => {
    const dispatch = vi.fn();
    const outcome = handleGestureIntent(
      { kind: "select", gesture: "PINCH", confidence: 0.9 },
      {
        gestureConfirmPending: false,
        consumePendingConfirmation: () => null,
        getFocusedControlTargetId: () => null,
        dispatch,
      }
    );
    expect(outcome.action).toBe("no-target");
    expect(dispatch).not.toHaveBeenCalled();

    // an unknown control id is equally refused
    const outcome2 = handleGestureIntent(
      { kind: "select", gesture: "PINCH", confidence: 0.9 },
      {
        gestureConfirmPending: false,
        consumePendingConfirmation: () => null,
        getFocusedControlTargetId: () => "not-registered",
        dispatch,
      }
    );
    expect(outcome2.action).toBe("no-target");
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("swipe (trajectory, dominance, speed, mirroring)", () => {
  it("5. SWIPE_LEFT: user moves hand to their left (raw +x on mirrored front camera)", () => {
    const engine = new GestureEngine();
    const frames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) frames.push(openPalm(0.35 + i * 0.04)); // raw dx +0.24
    const intents = runFrames(engine, frames, 0, 60);
    expect(intents).toHaveLength(1);
    expect(intents[0].gesture).toBe("SWIPE_LEFT");
    expect(intents[0].kind).toBe("previous");
  });

  it("6. SWIPE_RIGHT: user moves hand to their right (raw −x on mirrored camera)", () => {
    const engine = new GestureEngine();
    const frames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) frames.push(openPalm(0.65 - i * 0.04)); // raw dx −0.24
    const intents = runFrames(engine, frames, 0, 60);
    expect(intents).toHaveLength(1);
    expect(intents[0].gesture).toBe("SWIPE_RIGHT");
    expect(intents[0].kind).toBe("next");
  });

  it("11. mirrored-camera direction rule is explicit and pinnable", () => {
    // Same raw +x trajectory: mirrored (front cam) → user-left → previous;
    // unmirrored (raw semantics) → screen-right → next.
    const mirrored = new GestureEngine();
    const unmirrored = new GestureEngine({ mirroredCamera: false });
    const frames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) frames.push(openPalm(0.35 + i * 0.04));
    const a = runFrames(mirrored, frames, 0, 60);
    const b = runFrames(unmirrored, frames, 0, 60);
    expect(a[0].gesture).toBe("SWIPE_LEFT");
    expect(b[0].gesture).toBe("SWIPE_RIGHT");
  });

  it("vertical movement and slow movement never become swipes", () => {
    const shiftY = (lm: GestureLandmarks, dy: number): GestureLandmarks =>
      lm.map((p) => ({ x: p.x, y: p.y + dy }));
    // vertical: dy dominates (whole hand moves down, geometry preserved)
    const vEngine = new GestureEngine();
    const vFrames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) vFrames.push(shiftY(openPalm(), i * 0.04));
    expect(runFrames(vEngine, vFrames, 0, 60)).toHaveLength(0);
    // slow: travel under speed gate (0.05/s)
    const sEngine = new GestureEngine();
    const sFrames: GestureLandmarks[] = [];
    for (let i = 0; i <= 8; i++) sFrames.push(openPalm(0.35 + i * 0.006));
    expect(runFrames(sEngine, sFrames, 0, 60)).toHaveLength(0);
  });
});

describe("stability, cooldown, re-arm, duplicate suppression", () => {
  it("7. stability: hold timer starts only after 3 stable frames", () => {
    const engine = new GestureEngine();
    const intents: GestureIntent[] = [];
    // palm at 0/100 only → ring (3 frames) never completes → no hold timer
    intents.push(...runFrames(engine, [openPalm(), openPalm()], 0, 100));
    expect(intents).toHaveLength(0);
    // ring completes at t=200 → hold counts from there, not from t=0
    intents.push(...runFrames(engine, [openPalm()], 200, 100));
    expect(intents).toHaveLength(0);
    // at t=600 the hold would have elapsed if timing started at t=0
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm()], 300, 100));
    expect(intents).toHaveLength(0);
    // t=700 → held 500ms since the 3rd frame (t=200) → fires
    intents.push(...runFrames(engine, [openPalm()], 700, 100));
    expect(intents.some((i) => i.kind === "cancel")).toBe(true);
  });

  it("8. cooldown: a re-armed gesture still waits for the cooldown window", () => {
    const engine = new GestureEngine();
    const intents: GestureIntent[] = [];
    // first cancel fires at t≈650 (ring completes at 200 + 450ms hold)
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 0, 100));
    expect(intents).toHaveLength(1);
    // neutral re-arm (pinch at this distance classifies NEUTRAL), then palm again
    intents.push(...runFrames(engine, [pinch(0.5), pinch(0.5), pinch(0.5)], 1000, 100));
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 1400, 100));
    // hold completes ~2050 but cooldown runs to 650+1500=2150 → still suppressed
    expect(intents).toHaveLength(1);
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 2200, 100));
    expect(intents).toHaveLength(2);
    expect(intents[1].kind).toBe("cancel");
  });

  it("9. neutral re-arm: after firing, the same held pose never re-fires", () => {
    const engine = new GestureEngine();
    const intents: GestureIntent[] = [];
    // open palm held for 3 full seconds with no neutral frame in between
    const frames = Array.from({ length: 40 }, () => openPalm());
    intents.push(...runFrames(engine, frames, 0, 80)); // 0..3120ms
    const cancels = intents.filter((i) => i.kind === "cancel");
    expect(cancels.length).toBe(1);
  });

  it("10. duplicate suppression: one gesture stream yields exactly one action", () => {
    const engine = new GestureEngine();
    const dispatch = vi.fn();
    setEnabledRemoteModalities(["gesture"]);
    const frames = Array.from({ length: 24 }, (_, i) => openPalm(0.5));
    const intents = runFrames(engine, frames, 0, 100); // 0..2300ms
    const cancels = intents.filter((i) => i.kind === "cancel");
    expect(cancels.length).toBe(1);
    for (const intent of intents) {
      handleGestureIntent(intent, {
        gestureConfirmPending: false,
        consumePendingConfirmation: () => null,
        getFocusedControlTargetId: () => null,
        dispatch,
      });
    }
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("12. low-confidence frames are ignored entirely", () => {
    const engine = new GestureEngine();
    // 2 seconds of open palm at score 0.4 (< 0.6 gate) → nothing, ever
    const frames = Array.from({ length: 20 }, () => openPalm());
    expect(runFrames(engine, frames, 0, 100, 0.4)).toHaveLength(0);
    // a good frame afterwards behaves normally (state was honestly reset):
    // ring completes at 5200 → hold fires at 5650
    const intents = runFrames(
      engine,
      [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()],
      5000,
      100
    );
    expect(intents.some((i) => i.kind === "cancel")).toBe(true);
  });

  it("hand absence re-arms and clears trajectory", () => {
    const engine = new GestureEngine();
    const intents: GestureIntent[] = [];
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 0, 100));
    expect(intents).toHaveLength(1);
    intents.push(...runFrames(engine, [null, null], 900, 100)); // hand leaves
    intents.push(...runFrames(engine, [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()], 3000, 100));
    expect(intents.filter((i) => i.kind === "cancel").length).toBe(2);
  });
});

describe("thumb-up confirmation gating", () => {
  it("13. THUMB_UP outside a pending confirmation is ignored", () => {
    expect(
      resolveIntentAction({ kind: "confirm", gesture: "THUMB_UP", confidence: 0.9 }, { gestureConfirmPending: false }).type
    ).toBeNull();
    // adapter-level: nothing dispatched, nothing consumed
    const dispatch = vi.fn();
    const outcome = handleGestureIntent(
      { kind: "confirm", gesture: "THUMB_UP", confidence: 0.9 },
      {
        gestureConfirmPending: false,
        consumePendingConfirmation: () => {
          throw new Error("must not consume when nothing is pending");
        },
        getFocusedControlTargetId: () => null,
        dispatch,
      }
    );
    expect(outcome.action).toBe("ignored");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("14. THUMB_UP during a gesture-confirmable confirmation runs the flow's own confirm", () => {
    const onConfirm = vi.fn();
    setPendingConfirmation({ label: "Submit complaint?", gestureConfirmable: true, onConfirm });
    const dispatch = vi.fn();
    const outcome = handleGestureIntent(
      { kind: "confirm", gesture: "THUMB_UP", confidence: 0.9 },
      {
        gestureConfirmPending: getPendingConfirmation()?.gestureConfirmable === true,
        consumePendingConfirmation: consumePendingConfirmation,
        getFocusedControlTargetId: () => null,
        dispatch,
      }
    );
    expect(outcome.action).toBe("confirmed");
    expect(onConfirm).toHaveBeenCalledTimes(1); // the flow's OWN confirm routine
    expect(dispatch).not.toHaveBeenCalled(); // no parallel execution path
    expect(getPendingConfirmation()).toBeNull(); // consumed exactly once
  });

  it("a pending confirmation that did NOT opt into gestures is still ignored", () => {
    setPendingConfirmation({ label: "x", gestureConfirmable: false, onConfirm: () => {} });
    expect(
      resolveIntentAction({ kind: "confirm", gesture: "THUMB_UP", confidence: 0.9 }, { gestureConfirmPending: false }).type
    ).toBeNull();
  });
});

describe("integration with the existing Phase 1 orchestrator", () => {
  it("16. gesture event reaches the dispatch gateway and executes via Dora seam", () => {
    setEnabledRemoteModalities(["gesture"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const dispatched: ReturnType<typeof makeControlEvent>[] = [];
    const outcome = handleGestureIntent(
      { kind: "select", gesture: "PINCH", confidence: 0.85 },
      {
        gestureConfirmPending: false,
        consumePendingConfirmation: () => null,
        getFocusedControlTargetId: () => "navigate",
        dispatch: (e) => {
          dispatched.push(e);
          return dispatchControlEvent(e, { execute: true });
        },
      }
    );
    expect(outcome.action).toBe("dispatched");
    expect(dispatched[0].modality).toBe("gesture");
    expect(dispatched[0].type).toBe("select");
    expect(dispatched[0].target).toEqual({ id: "navigate" });
    expect(dispatched[0].confidence).toBeCloseTo(0.85);
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("gesture modality gate: disabled modality is blocked by the safety gate", () => {
    // no setEnabledRemoteModalities → the gateway honestly blocks
    const event = makeControlEvent("gesture", "select", { target: { id: "navigate" } });
    const result = dispatchControlEvent(event, { execute: true });
    expect(result.status).toBe("blocked");
  });

  it("17. no duplicate action: the gateway dedupes by event id", () => {
    setEnabledRemoteModalities(["gesture"]);
    const runAction = vi.fn();
    setControlActionExecutor({ runAction });
    const event = makeControlEvent("gesture", "select", { target: { id: "navigate" } });
    const first = dispatchControlEvent(event, { execute: true });
    const second = dispatchControlEvent(event, { execute: true });
    expect(first.status).toBe("executed");
    expect(second.status).toBe("duplicate");
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("19. OPEN_PALM cancel/stop reaches the active task's stop handler", () => {
    const stopNavigation = vi.fn();
    setActiveTask({
      type: "journey",
      route: "/journey",
      label: "Guided Journey",
      handlers: [{ id: "stopNavigation", keywords: [], description: "stop", run: stopNavigation }],
    });
    const engine = new GestureEngine();
    const intents = runFrames(
      engine,
      [openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm(), openPalm()],
      0,
      100
    );
    const cancel = intents.find((i) => i.kind === "cancel");
    expect(cancel).toBeDefined();
    const result = dispatchControlEvent(makeControlEvent("gesture", "cancel", { confidence: cancel!.confidence }), {
      execute: true,
    });
    expect(result.status).toBe("executed");
    expect(stopNavigation).toHaveBeenCalledTimes(1);
  });

  it("SWIPE_RIGHT next reaches the active task's nextInstruction handler", () => {
    const nextInstruction = vi.fn();
    setActiveTask({
      type: "journey",
      route: "/journey",
      label: "Guided Journey",
      handlers: [{ id: "nextInstruction", keywords: [], description: "next", run: nextInstruction }],
    });
    setEnabledRemoteModalities(["gesture"]);
    const engine = new GestureEngine();
    const frames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) frames.push(openPalm(0.65 - i * 0.04));
    const intents = runFrames(engine, frames, 0, 60);
    const next = intents.find((i) => i.kind === "next");
    expect(next).toBeDefined();
    const result = dispatchControlEvent(makeControlEvent("gesture", "next", { confidence: next!.confidence }), {
      execute: true,
    });
    expect(result.status).toBe("executed");
    expect(nextInstruction).toHaveBeenCalledTimes(1);
  });

  it("SWIPE_LEFT previous is an honest no-op where no previous handler exists", () => {
    const engine = new GestureEngine();
    const frames: GestureLandmarks[] = [];
    for (let i = 0; i <= 6; i++) frames.push(openPalm(0.35 + i * 0.04));
    const intents = runFrames(engine, frames, 0, 60);
    const prev = intents.find((i) => i.kind === "previous");
    expect(prev).toBeDefined();
    const result = dispatchControlEvent(makeControlEvent("gesture", "previous", { confidence: prev!.confidence }), {
      execute: true,
    });
    // no active task → nothing to page back; never faked
    expect(["no-op", "blocked"]).toContain(result.status);
  });
});

describe("adapter lifecycle: settings gate, camera ownership, cleanup", () => {
  function fakeVideo(): HTMLVideoElement {
    return {
      srcObject: null,
      play: async () => {},
      readyState: 4,
    } as unknown as HTMLVideoElement;
  }

  it("18. disabled gesture mode → no camera, no inference, no model load", async () => {
    const gUM = vi.fn();
    const loadRecognizer = vi.fn();
    const statuses: GestureStatus[] = [];
    const controller = createGestureController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => false,
      getUserMedia: gUM as unknown as GestureControllerOptionsGestureUM,
      loadRecognizer,
    });
    await controller.start();
    expect(gUM).not.toHaveBeenCalled();
    expect(loadRecognizer).not.toHaveBeenCalled();
    expect(statuses[statuses.length - 1].state).toBe("error");
    expect(statuses[statuses.length - 1].message).toContain("turned off");
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(acquireCameraOwnership("someone-else", "front")).toBe(true); // never claimed
  });

  it("20. stop() cleans everything: tracks, recognizer, ownership, modality", async () => {
    const track = { stop: vi.fn(), kind: "video" };
    const fakeStream = { getTracks: () => [track] };
    const close = vi.fn();
    const statuses: GestureStatus[] = [];
    const controller = createGestureController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      getUserMedia: (async () => fakeStream) as unknown as GestureControllerOptionsGestureUM,
      loadRecognizer: async () => ({ recognizeForVideo: () => ({}), close }),
    });
    await controller.start();
    expect(controller.isRunning()).toBe(true);
    expect(getCameraOwner()?.owner).toBe("gesture-control");
    expect(getEnabledRemoteModalities()).toEqual(["gesture"]);

    controller.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(getCameraOwner()).toBeNull();
    expect(getEnabledRemoteModalities()).toEqual([]);
    expect(statuses[statuses.length - 1].state).toBe("off");
    // the camera is honestly free again
    expect(acquireCameraOwnership("pathfinder-navigate", "rear")).toBe(true);
    releaseCameraOwnership("pathfinder-navigate");
  });

  it("front/rear handoff: PathFinder holding the rear camera blocks gesture start", async () => {
    acquireCameraOwnership("pathfinder-navigate", "rear");
    const gUM = vi.fn();
    const statuses: GestureStatus[] = [];
    const controller = createGestureController({
      video: fakeVideo(),
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      getUserMedia: gUM as unknown as GestureControllerOptionsGestureUM,
      loadRecognizer: async () => ({ recognizeForVideo: () => ({}), close: () => {} }),
    });
    await controller.start();
    expect(gUM).not.toHaveBeenCalled(); // never steals the camera
    expect(statuses[statuses.length - 1].state).toBe("error");
    expect(statuses[statuses.length - 1].message).toContain("pathfinder-navigate");
    releaseCameraOwnership("pathfinder-navigate");
  });
});

// Local type alias for the test seam (avoids importing DOM lib types).
type GestureControllerOptionsGestureUM = (
  constraints: MediaStreamConstraints
) => Promise<MediaStream>;
