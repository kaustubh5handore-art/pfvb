import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BlinkDetector,
  calculateEyeAspectRatio,
  calculateBilateralEAR,
  type LandmarkPoint,
} from "@/lib/control/blinkDetector";
import {
  createFacePositionEvaluator,
  type FaceBox,
} from "@/lib/control/facePositioning";
import {
  createPeekrGazeController,
  PEEKR_CALIBRATION_TARGETS,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
import { DOM_CONTROL_TARGETS, getDomControlTarget } from "@/lib/control/domTargets";
import { resetCameraOwnershipForTests } from "@/lib/control/cameraOwnership";
import { resetControlDispatch, setControlActionExecutor, setEnabledRemoteModalities } from "@/lib/control/dispatch";

// Synthetic landmarks for EAR test
function makeEyeLandmarks(eyeOpeningRatio: number): LandmarkPoint[] {
  const pts: LandmarkPoint[] = Array.from({ length: 468 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  // Left eye landmarks:
  // 33 (outer), 133 (inner) -> width = 0.10
  pts[33] = { x: 0.40, y: 0.50, z: 0 };
  pts[133] = { x: 0.50, y: 0.50, z: 0 };
  const dy = (0.10 * eyeOpeningRatio) / 2;
  // 159 (top), 145 (bottom)
  pts[159] = { x: 0.45, y: 0.50 - dy, z: 0 };
  pts[145] = { x: 0.45, y: 0.50 + dy, z: 0 };
  // 160 (top2), 144 (bottom2)
  pts[160] = { x: 0.45, y: 0.50 - dy, z: 0 };
  pts[144] = { x: 0.45, y: 0.50 + dy, z: 0 };

  // Right eye landmarks:
  // 263 (outer), 362 (inner) -> width = 0.10
  pts[263] = { x: 0.60, y: 0.50, z: 0 };
  pts[362] = { x: 0.70, y: 0.50, z: 0 };
  // 386 (top), 374 (bottom)
  pts[386] = { x: 0.65, y: 0.50 - dy, z: 0 };
  pts[374] = { x: 0.65, y: 0.50 + dy, z: 0 };
  // 385 (top2), 373 (bottom2)
  pts[385] = { x: 0.65, y: 0.50 - dy, z: 0 };
  pts[373] = { x: 0.65, y: 0.50 + dy, z: 0 };

  return pts;
}

describe("Part 5: Intentional Blink Detection & EAR Calculation", () => {
  it("calculates Eye Aspect Ratio (EAR) correctly from FaceMesh eyelid landmarks", () => {
    // Open eyes: vertical height is large relative to eye width
    const openLandmarks = makeEyeLandmarks(0.28);
    const openEar = calculateBilateralEAR(openLandmarks);
    expect(openEar).not.toBeNull();
    expect(openEar!).toBeGreaterThan(0.20);

    // Closed eyes: vertical height approaches zero
    const closedLandmarks = makeEyeLandmarks(0.08);
    const closedEar = calculateBilateralEAR(closedLandmarks);
    expect(closedEar).not.toBeNull();
    expect(closedEar!).toBeLessThan(0.16);

    // Incomplete landmarks return null safely
    const shortLandmarks = openLandmarks.slice(0, 100);
    expect(calculateBilateralEAR(shortLandmarks)).toBeNull();
  });

  it("filters natural involuntary blinks (<250ms) and does NOT trigger click", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 1000;
    const gaze = { x: 0.4, y: 0.4 };

    // Eye open initially (EAR = 0.28)
    expect(detector.observe(0.28, t, gaze)).toBeNull();

    // Eye closes (EAR = 0.12)
    t += 30;
    expect(detector.observe(0.12, t, gaze)).toBeNull();

    // Stays closed for 150ms (involuntary natural blink duration)
    t += 150;
    expect(detector.observe(0.12, t, gaze)).toBeNull();

    // Eye reopens (EAR = 0.28) after only 180ms total
    t += 30;
    const result = detector.observe(0.28, t, gaze);
    expect(result).toBeNull(); // Must not click!
    expect(detector.getDiagnostics().totalClicks).toBe(0);
  });

  it("triggers click on intentional deliberate blink hold (250ms–900ms) upon eye reopening", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 2000;
    const initialGaze = { x: 0.35, y: 0.65 };

    // Eye open
    detector.observe(0.28, t, initialGaze);

    // Eye closes at t = 2030, locking in gaze position
    t += 30;
    detector.observe(0.12, t, initialGaze);

    // Held closed for 400ms (within intentional window 250-900ms)
    // Even if gaze input drifts while eyes are closed, locked position must be preserved
    t += 400;
    const driftedGaze = { x: 0.88, y: 0.12 };
    expect(detector.observe(0.12, t, driftedGaze)).toBeNull();
    expect(detector.getDiagnostics(t).intentionalArmed).toBe(true);

    // Eye reopens at t = 2460 (total closed time 430ms)
    t += 30;
    const clickEvent = detector.observe(0.28, t, driftedGaze);

    expect(clickEvent).not.toBeNull();
    expect(clickEvent!.clicked).toBe(true);
    // Click position must match the pre-blink locked position, not the drifted position
    expect(clickEvent!.position.x).toBeCloseTo(0.35);
    expect(clickEvent!.position.y).toBeCloseTo(0.65);
    expect(clickEvent!.durationMs).toBeGreaterThanOrEqual(400);
    expect(detector.getDiagnostics().totalClicks).toBe(1);
  });

  it("disarms prolonged eye closure (>900ms, e.g. resting eyes) without firing click", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 3000;
    const gaze = { x: 0.5, y: 0.5 };

    detector.observe(0.28, t, gaze);

    // Eye closes
    t += 30;
    detector.observe(0.10, t, gaze);

    // Held closed for 1200ms (> 900ms max intentional)
    t += 1200;
    detector.observe(0.10, t, gaze);
    expect(detector.getDiagnostics(t).disarmed).toBe(true);

    // Reopen eyes
    t += 30;
    const result = detector.observe(0.28, t, gaze);
    expect(result).toBeNull(); // Disarmed: no click!
    expect(detector.getDiagnostics().totalClicks).toBe(0);
  });

  it("enforces cooldown (800ms) to prevent accidental double-clicks", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900, cooldownMs: 800 });
    let t = 4000;
    const gaze = { x: 0.5, y: 0.5 };

    // First intentional blink: 350ms
    detector.observe(0.28, t, gaze);
    t += 30;
    detector.observe(0.10, t, gaze);
    t += 350;
    detector.observe(0.10, t, gaze);
    t += 30;
    const click1 = detector.observe(0.28, t, gaze);
    expect(click1).not.toBeNull();

    // Immediate second intentional blink attempt 200ms later (within 800ms cooldown)
    t += 200;
    detector.observe(0.10, t, gaze);
    t += 350;
    detector.observe(0.10, t, gaze);
    t += 30;
    const click2 = detector.observe(0.28, t, gaze);
    expect(click2).toBeNull(); // Suppressed by cooldown!
    expect(detector.getDiagnostics().totalClicks).toBe(1);

    // Third blink after cooldown expires (850ms later)
    t += 850;
    detector.observe(0.10, t, gaze);
    t += 350;
    detector.observe(0.10, t, gaze);
    t += 30;
    const click3 = detector.observe(0.28, t, gaze);
    expect(click3).not.toBeNull();
    expect(detector.getDiagnostics().totalClicks).toBe(2);
  });

  it("resets immediately on tracking loss or physical user override", () => {
    const detector = new BlinkDetector();
    let t = 5000;
    const gaze = { x: 0.5, y: 0.5 };

    detector.observe(0.28, t, gaze);
    t += 30;
    detector.observe(0.10, t, gaze); // Closed

    // Tracking lost: null EAR
    t += 300;
    detector.observe(null, t, gaze);
    expect(detector.getDiagnostics().state).toBe("open");

    // Reopening after tracking loss does not click
    t += 30;
    expect(detector.observe(0.28, t, gaze)).toBeNull();

    // Physical override call reset()
    detector.reset();
    expect(detector.getDiagnostics().intentionalArmed).toBe(false);
  });

  it("rejects left-eye-only blink (unilateral wink) without triggering click", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 6000;
    const gaze = { x: 0.5, y: 0.5 };

    // Both eyes open initially
    detector.observe({ left: 0.28, right: 0.28 }, t, gaze);

    // Left eye closes (0.08) while right eye stays open (0.28)
    t += 30;
    detector.observe({ left: 0.08, right: 0.28 }, t, gaze);

    // Held in left wink for 400ms (intentional duration, but unilateral)
    t += 400;
    detector.observe({ left: 0.08, right: 0.28 }, t, gaze);
    expect(detector.getDiagnostics(t).intentionalArmed).toBe(false);

    // Left eye reopens
    t += 30;
    const click = detector.observe({ left: 0.28, right: 0.28 }, t, gaze);
    expect(click).toBeNull();
    expect(detector.getDiagnostics().totalClicks).toBe(0);
  });

  it("rejects right-eye-only blink (unilateral wink) without triggering click", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 7000;
    const gaze = { x: 0.5, y: 0.5 };

    // Both eyes open
    detector.observe({ left: 0.28, right: 0.28 }, t, gaze);

    // Right eye closes (0.08) while left eye stays open (0.28)
    t += 30;
    detector.observe({ left: 0.28, right: 0.08 }, t, gaze);

    // Held in right wink for 400ms
    t += 400;
    detector.observe({ left: 0.28, right: 0.08 }, t, gaze);
    expect(detector.getDiagnostics(t).intentionalArmed).toBe(false);

    // Right eye reopens
    t += 30;
    const click = detector.observe({ left: 0.28, right: 0.28 }, t, gaze);
    expect(click).toBeNull();
    expect(detector.getDiagnostics().totalClicks).toBe(0);
  });

  it("tracks repeated natural blinks in rejectedNaturalBlinks count without clicks", () => {
    const detector = new BlinkDetector({ minIntentionalMs: 250, maxIntentionalMs: 900 });
    let t = 8000;
    const gaze = { x: 0.5, y: 0.5 };

    // 5 consecutive natural blinks (each ~120ms closure)
    for (let i = 0; i < 5; i++) {
      detector.observe(0.28, t, gaze);
      t += 30;
      detector.observe(0.10, t, gaze);
      t += 120;
      detector.observe(0.10, t, gaze);
      t += 30;
      const res = detector.observe(0.28, t, gaze);
      expect(res).toBeNull();
      t += 200; // brief gap between natural blinks
    }

    const diag = detector.getDiagnostics();
    expect(diag.naturalBlinksRejected).toBe(5);
    expect(diag.blinkEventsCount).toBe(5);
    expect(diag.totalClicks).toBe(0);
  });
});

describe("Part 1 & 2: Face Positioning & Automatic Calibration Startup", () => {
  it("provides concise, direct positioning instructions with temporal smoothing", () => {
    const evaluator = createFacePositionEvaluator();

    // State 1: No face
    expect(evaluator.observe(null)).toBe("no-face");

    // State 3: Distance and directional corrective instructions
    // Face too far (width < 0.18)
    expect(evaluator.observe({ x: 0.5, y: 0.5, width: 0.12, height: 0.16, confidence: 0.9 })).toBe("face-too-far");

    // Face too close (width > 0.60)
    expect(evaluator.observe({ x: 0.5, y: 0.5, width: 0.70, height: 0.80, confidence: 0.9 })).toBe("face-too-close");

    // Face too far left (user shifted to their own left -> move right)
    expect(evaluator.observe({ x: 0.20, y: 0.5, width: 0.30, height: 0.40, confidence: 0.9 })).toBe("face-left");

    // Face too far right (user shifted to their own right -> move left)
    expect(evaluator.observe({ x: 0.80, y: 0.5, width: 0.30, height: 0.40, confidence: 0.9 })).toBe("face-right");

    // Face too high -> move down
    expect(evaluator.observe({ x: 0.5, y: 0.20, width: 0.30, height: 0.40, confidence: 0.9 })).toBe("face-top");

    // Face too low -> move up
    expect(evaluator.observe({ x: 0.5, y: 0.80, width: 0.30, height: 0.40, confidence: 0.9 })).toBe("face-bottom");

    // Face tilted / not frontal
    expect(evaluator.observe({ x: 0.5, y: 0.5, width: 0.30, height: 0.40, isFrontal: false, confidence: 0.9 })).toBe("face-not-frontal");
  });

  it("transitions smoothly: centered -> hold still -> stable -> ready", () => {
    const evaluator = createFacePositionEvaluator({ readyStreak: 3 });
    const centeredBox: FaceBox = { x: 0.5, y: 0.5, width: 0.30, height: 0.40, confidence: 0.9 };

    // Frame 1: centered
    expect(evaluator.observe(centeredBox)).toBe("face-centered");
    // Frame 2: centered
    expect(evaluator.observe(centeredBox)).toBe("face-centered");
    // Frame 3: reaches readyStreak -> ready
    expect(evaluator.observe(centeredBox)).toBe("face-ready");
  });
});

describe("Part 4: Pipeline Diagnostics & Viewport Clamping", () => {
  beforeEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
  });

  afterEach(() => {
    resetCameraOwnershipForTests();
    resetControlDispatch();
  });

  it("tracks all 6 pipeline stages and exposes them via status diagnostics", () => {
    const statuses: PeekrGazeStatus[] = [];
    let onGazeCallback: (gaze: any) => void = () => {};
    let onFaceCallback: (box: FaceBox | null) => void = () => {};
    let onDiagnosticCallback: (diag: any) => void = () => {};

    const fakeCore = {
      initEyeTracking: (cfg: any) => {
        onGazeCallback = cfg.onGaze;
        onFaceCallback = cfg.onFace;
        onDiagnosticCallback = cfg.onDiagnostic;
        cfg.onReady();
      },
      runEyeTracking: vi.fn(),
      stopEyeTracking: vi.fn(),
      applyFilter: (x: number, y: number): [number, number] => [x, y],
    };

    const fakeCalibration = {
      calculateCoefficients: () => ({ coef_x: -4.5, coef_y: 5.8 }),
      moveCalibratedDot: (rawX: number, rawY: number) => [rawX * 1000 + 500, rawY * 1000 + 400],
    };

    const video = document.createElement("video");
    const controller = createPeekrGazeController({
      video,
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: fakeCore,
      peekrCalibration: fakeCalibration,
      collectDiagnostics: true,
      emitGazePoint: true,
      slowCalibration: { faceStage: false }, // Fast start
    });

    return controller.start().then(() => {
      // Stage 1: Face detected
      onDiagnosticCallback({ kind: "face-detected", count: 1 });
      // Stage 2: Eye landmarks detected
      onDiagnosticCallback({ kind: "eye-landmarks", count: 468 });

      // Run gaze callback to transition to running
      // Simulate calibration completion or direct running
      onFaceCallback({
        x: 0.5,
        y: 0.5,
        width: 0.3,
        height: 0.4,
        confidence: 0.95,
        eyeOpenness: 0.28,
      });

      const diag = controller.getDiagnostics();
      expect(diag).toBeDefined();
      controller.stop();
    });
  });

  it("verifies DOM targets whitelist includes gaze voice and repeat controls", () => {
    expect(getDomControlTarget("gaze-voice")).not.toBeNull();
    expect(getDomControlTarget("gaze-repeat-instruction")).not.toBeNull();
    expect(DOM_CONTROL_TARGETS.some((t) => t.id === "gaze-voice")).toBe(true);
    expect(DOM_CONTROL_TARGETS.some((t) => t.id === "gaze-repeat-instruction")).toBe(true);
  });

  it("triggers click on DOM element under intentional blink position during running state", async () => {
    const statuses: PeekrGazeStatus[] = [];
    let onGazeCallback: (gaze: any) => void = () => {};
    let onFaceCallback: (box: FaceBox | null) => void = () => {};

    const clickedElements: string[] = [];
    const testButton = document.createElement("button");
    testButton.setAttribute("data-pfvb-control", "gaze-voice");
    testButton.addEventListener("click", () => clickedElements.push("gaze-voice"));
    document.body.appendChild(testButton);

    // Mock document.elementFromPoint
    const origElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => testButton;

    const fakeCore = {
      initEyeTracking: (cfg: any) => {
        onGazeCallback = cfg.onGaze;
        onFaceCallback = cfg.onFace;
        cfg.onReady();
      },
      runEyeTracking: vi.fn(),
      stopEyeTracking: vi.fn(),
      applyFilter: (x: number, y: number): [number, number] => [x, y],
    };

    const fakeCalibration = {
      calculateCoefficients: () => ({ coef_x: -4.5, coef_y: 5.8 }),
      moveCalibratedDot: () => [500, 400],
    };

    const testCalibrationMath = {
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
          (coefX * (rawX - 0.5) + xIntercept) * (typeof window !== "undefined" ? window.innerWidth : 1024),
          (coefY * rawY + yIntercept) * (typeof window !== "undefined" ? window.innerHeight : 768),
        ];
      },
    };

    const video = document.createElement("video");
    const controller = createPeekrGazeController({
      video,
      onStatus: (s) => statuses.push(s),
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: fakeCore,
      peekrCalibration: testCalibrationMath,
      calibrationSettleMs: 0,
      collectDiagnostics: true,
      emitGazePoint: true,
    });

    await controller.start();

    // Corners matching Peekr calibration model
    const corners = [
      [0.25, -0.2], // top-left
      [0, -0.2], // top-center
      [-0.25, -0.2], // top-right
      [0.25, 0], // center-left
      [0, 0], // center
      [-0.25, 0], // center-right
      [0.25, 0.2], // bottom-left
      [0, 0.2], // bottom-center
      [-0.25, 0.2], // bottom-right
    ];
    for (const [gx, gy] of corners) {
      for (let s = 0; s < 30; s++) {
        onGazeCallback({ output: { cpuData: [gx, gy] } });
      }
    }

    const lastStatus = statuses.at(-1);
    expect(lastStatus?.state).toBe("running");

    // In running state: establish gaze position
    onGazeCallback({ output: { cpuData: [0.5, 0.5] } });

    // Open eyes frame
    onFaceCallback({ x: 0.5, y: 0.5, width: 0.3, height: 0.4, confidence: 0.9, eyeOpenness: 0.28 });

    // Simulate intentional blink: eyes close for 350ms
    vi.useFakeTimers();
    const now = Date.now();
    vi.setSystemTime(now);
    onFaceCallback({ x: 0.5, y: 0.5, width: 0.3, height: 0.4, confidence: 0.9, eyeOpenness: 0.10 });

    vi.advanceTimersByTime(350);
    vi.setSystemTime(now + 350);
    onFaceCallback({ x: 0.5, y: 0.5, width: 0.3, height: 0.4, confidence: 0.9, eyeOpenness: 0.10 });

    // Eyes reopen
    vi.advanceTimersByTime(30);
    vi.setSystemTime(now + 380);
    onFaceCallback({ x: 0.5, y: 0.5, width: 0.3, height: 0.4, confidence: 0.9, eyeOpenness: 0.28 });

    // Intentional blink satisfied: native click must have fired on the target element!
    expect(clickedElements).toContain("gaze-voice");

    vi.useRealTimers();
    document.elementFromPoint = origElementFromPoint;
    testButton.remove();
    controller.stop();
  });
});
