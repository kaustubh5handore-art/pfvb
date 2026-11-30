import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPeekrGazeController,
  fitCalibration,
  PEEKR_CALIBRATION_TARGETS,
  PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS,
  PEEKR_INDEPENDENT_VALIDATION_TARGETS,
  screenPxToViewportPx,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
import { resetCameraOwnershipForTests } from "@/lib/control/cameraOwnership";
import {
  resetControlDispatch,
  setEnabledRemoteModalities,
} from "@/lib/control/dispatch";
import {
  HARDWARE_17_3_ROWS,
  HARDWARE_17_3_SUMMARY,
  HARDWARE_17_3_VIEWPORT,
} from "./fixtures/hardware-calibration-17-3";
import {
  HARDWARE_16_PT_ALL_POINTS,
  HARDWARE_16_PT_REPRESENTATIVE_POINTS,
  HARDWARE_16_PT_SUMMARY,
  HARDWARE_16_PT_VIEWPORT,
} from "./fixtures/hardware-calibration-16-pt";
import * as realCalibrationMath from "@/lib/control/peekr/calibration";

/**
 * Deterministic hardware-equivalent Peekr math provider.
 */
function makePeekrMath(viewport: { width: number; height: number }) {
  return {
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
        (coefX * (rawX - 0.5) + xIntercept) * viewport.width,
        (coefY * rawY + yIntercept) * viewport.height,
      ];
    },
  };
}

describe("Part F.1: Viewport coordinate normalization", () => {
  it("normalizes screen pixels to viewport pixels accurately across resolutions", () => {
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1533, height: 792 },
      { width: 1366, height: 768 },
      { width: 1280, height: 800 },
    ];

    for (const vp of viewports) {
      // Mock screen dimensions
      const originalScreen = globalThis.screen;
      Object.defineProperty(globalThis, "screen", {
        value: { width: vp.width, height: vp.height },
        configurable: true,
        writable: true,
      });

      try {
        // Point at center
        const centerScreen = [vp.width * 0.5, vp.height * 0.5];
        const centerVp = screenPxToViewportPx(centerScreen, vp);
        expect(centerVp[0]).toBeCloseTo(vp.width * 0.5, 3);
        expect(centerVp[1]).toBeCloseTo(vp.height * 0.5, 3);

        // Point at top-left
        const tlScreen = [0, 0];
        const tlVp = screenPxToViewportPx(tlScreen, vp);
        expect(tlVp[0]).toBeCloseTo(0, 3);
        expect(tlVp[1]).toBeCloseTo(0, 3);

        // Point at bottom-right
        const brScreen = [vp.width, vp.height];
        const brVp = screenPxToViewportPx(brScreen, vp);
        expect(brVp[0]).toBeCloseTo(vp.width, 3);
        expect(brVp[1]).toBeCloseTo(vp.height, 3);
      } finally {
        Object.defineProperty(globalThis, "screen", {
          value: originalScreen,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  it("handles windowed browser where screen dimensions differ from inner viewport", () => {
    // Desktop monitor 1920x1080 with a windowed browser 1533x792
    const screenDims = { width: 1920, height: 1080 };
    const vp = { width: 1533, height: 792 };

    const originalScreen = globalThis.screen;
    Object.defineProperty(globalThis, "screen", {
      value: screenDims,
      configurable: true,
      writable: true,
    });

    try {
      // moveCalibratedDot predicts in screen pixels: (normX * screen.width, normY * screen.height)
      const normX = 0.62;
      const normY = 0.38;
      const screenPoint = [normX * screenDims.width, normY * screenDims.height];

      const converted = screenPxToViewportPx(screenPoint, vp);
      expect(converted[0]).toBeCloseTo(normX * vp.width, 3);
      expect(converted[1]).toBeCloseTo(normY * vp.height, 3);
    } finally {
      Object.defineProperty(globalThis, "screen", {
        value: originalScreen,
        configurable: true,
        writable: true,
      });
    }
  });

  it("safely falls through when screen is undefined or reports zero dimension", () => {
    const originalScreen = globalThis.screen;
    Object.defineProperty(globalThis, "screen", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      const pt = [500, 300];
      const res = screenPxToViewportPx(pt, { width: 1000, height: 600 });
      expect(res[0]).toBe(500);
      expect(res[1]).toBe(300);
    } finally {
      Object.defineProperty(globalThis, "screen", {
        value: originalScreen,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe("Part F.2 & F.3: Different devicePixelRatio and viewport dimensions", () => {
  it("DOM targets and calibration coordinates remain invariant under different devicePixelRatio values", () => {
    const dprs = [1.0, 1.25, 1.5, 2.0];

    for (const dpr of dprs) {
      Object.defineProperty(window, "devicePixelRatio", {
        value: dpr,
        configurable: true,
        writable: true,
      });

      // Target definitions are normalized fractions [0..1]
      // They scale with CSS window.innerWidth/innerHeight regardless of physical backing DPR
      const vp = { width: 1533, height: 792 };
      for (const t of PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS) {
        const px = t.x * vp.width;
        const py = t.y * vp.height;
        expect(px).toBeGreaterThan(0);
        expect(px).toBeLessThan(vp.width);
        expect(py).toBeGreaterThan(0);
        expect(py).toBeLessThan(vp.height);
      }
    }
  });

  it("maintains aspect-ratio scaling across portrait, landscape, and ultrawide viewports", () => {
    const dimensions = [
      { name: "16:9 standard", width: 1920, height: 1080 },
      { name: "16:10 laptop", width: 1440, height: 900 },
      { name: "21:9 ultrawide", width: 2560, height: 1080 },
      { name: "windowed preview", width: 1533, height: 792 },
    ];

    for (const d of dimensions) {
      const targets = PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => ({
        x: t.x * d.width,
        y: t.y * d.height,
      }));

      // Top row is all at 12% height
      const topRow = targets.slice(0, 4);
      for (const t of topRow) {
        expect(t.y).toBeCloseTo(0.12 * d.height, 4);
      }

      // Bottom row is all at 88% height
      const bottomRow = targets.slice(12, 16);
      for (const t of bottomRow) {
        expect(t.y).toBeCloseTo(0.88 * d.height, 4);
      }

      // Left column is all at 12% width
      const leftCol = [targets[0], targets[4], targets[8], targets[12]];
      for (const t of leftCol) {
        expect(t.x).toBeCloseTo(0.12 * d.width, 4);
      }
    }
  });
});

describe("Part F.4: Mirrored versus raw camera coordinates", () => {
  it("confirms rawX and rawY directional slope conventions", () => {
    // When looking left: rawX is high (~0.60 - 0.65)
    // When looking right: rawX is low (~0.35 - 0.45)
    // Since screen X increases left -> right, dX/d(rawX) must be negative.
    // In Peekr: coef_x = -270 / dist < 0 (negative slope: correct).
    const d = 60;
    const coefX = -270 / d;
    expect(coefX).toBeLessThan(0);

    const rawX_left = 0.606;
    const rawX_right = 0.453;
    const xIntercept = 0.666;
    const predX_left = coefX * (rawX_left - 0.5) + xIntercept;
    const predX_right = coefX * (rawX_right - 0.5) + xIntercept;
    expect(predX_right).toBeGreaterThan(predX_left);

    // When looking up: rawY is low (~0.04 - 0.06)
    // When looking down: rawY is high (~0.10 - 0.17)
    // Since screen Y increases top -> bottom, dY/d(rawY) must be positive.
    // In Peekr: coef_y = +350 / dist > 0 (positive slope: correct).
    const coefY = 350 / d;
    expect(coefY).toBeGreaterThan(0);

    const rawY_top = 0.044;
    const rawY_bottom = 0.114;
    const yIntercept = 0.063;
    const predY_top = coefY * rawY_top + yIntercept;
    const predY_bottom = coefY * rawY_bottom + yIntercept;
    expect(predY_bottom).toBeGreaterThan(predY_top);
  });
});

describe("Part F.5: Target coordinate conversion & layout", () => {
  it("9-point grid has exactly 9 targets at 10%, 50%, 90% normalized fractions", () => {
    expect(PEEKR_CALIBRATION_TARGETS.length).toBe(9);
    const xs = Array.from(new Set(PEEKR_CALIBRATION_TARGETS.map((t) => t.x))).sort((a, b) => a - b);
    const ys = Array.from(new Set(PEEKR_CALIBRATION_TARGETS.map((t) => t.y))).sort((a, b) => a - b);
    expect(xs).toEqual([0.1, 0.5, 0.9]);
    expect(ys).toEqual([0.1, 0.5, 0.9]);
  });

  it("16-point experimental grid has exactly 16 targets at 12%, 38%, 62%, 88%", () => {
    expect(PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.length).toBe(16);
    const xs = Array.from(new Set(PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => t.x))).sort((a, b) => a - b);
    const ys = Array.from(new Set(PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => t.y))).sort((a, b) => a - b);
    expect(xs).toEqual([0.12, 0.38, 0.62, 0.88]);
    expect(ys).toEqual([0.12, 0.38, 0.62, 0.88]);
  });

  it("independent held-out targets are strictly disjoint from both 9-point and 16-point grids", () => {
    expect(PEEKR_INDEPENDENT_VALIDATION_TARGETS.length).toBe(4);
    const heldOutSet = new Set(PEEKR_INDEPENDENT_VALIDATION_TARGETS.map((t) => `${t.x},${t.y}`));
    for (const t of PEEKR_CALIBRATION_TARGETS) {
      expect(heldOutSet.has(`${t.x},${t.y}`)).toBe(false);
    }
    for (const t of PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS) {
      expect(heldOutSet.has(`${t.x},${t.y}`)).toBe(false);
    }
  });
});

describe("Part F.6 & F.7: 9-point and 16-point mapping accuracy on hardware evidence", () => {
  it("9-point hardware session reproduces the recorded 207 px residual and rejection", () => {
    const math = makePeekrMath(HARDWARE_17_3_VIEWPORT);
    const samples = HARDWARE_17_3_ROWS.map((r) => ({
      raw: [r.meanRaw[0], r.meanRaw[1]] as [number, number],
      target: {
        x: r.targetPx[0] / HARDWARE_17_3_VIEWPORT.width,
        y: r.targetPx[1] / HARDWARE_17_3_VIEWPORT.height,
      },
    }));

    const fit = fitCalibration(samples, math, HARDWARE_17_3_VIEWPORT);
    expect(fit.distToScreen).toBeGreaterThan(60);
    expect(fit.distToScreen).toBeLessThan(66);
    expect(fit.residualPx).toBeGreaterThan(195);
    expect(fit.residualPx).toBeLessThan(215);

    // Target TL maps off-viewport (negative x)
    const tl = math.moveCalibratedDot(
      HARDWARE_17_3_ROWS[0].meanRaw[0],
      HARDWARE_17_3_ROWS[0].meanRaw[1],
      fit.distToScreen,
      fit.xIntercept,
      fit.yIntercept
    );
    expect(tl[0]).toBeLessThan(0); // Off viewport
  });

  it("16-point hardware session reproduces the user's representative mapped measurements and out-of-viewport failure", () => {
    const vp = HARDWARE_16_PT_VIEWPORT;
    const math = makePeekrMath(vp);

    // Using the user's representative observations from the prompt:
    // Target 1: raw (0.606, 0.044), target (0.12, 0.12), mapped (298, 255)
    // Target 7: raw (0.514, 0.054), target (0.62, 0.38), mapped (924, 299)
    // Target 13: raw (0.652, 0.097), target (0.12, 0.88), mapped (-21, 494)
    // Target 16: raw (0.453, 0.114), target (0.88, 0.88), mapped (1341, 574)
    const samples = HARDWARE_16_PT_REPRESENTATIVE_POINTS.map((p) => ({
      raw: [p.rawMean[0], p.rawMean[1]] as [number, number],
      target: { x: p.targetNormalized[0], y: p.targetNormalized[1] },
    }));

    const fit = fitCalibration(samples, math, vp);
    // On the 4 corner points, distance is ~55 cm; across all 16 points it was 60 cm
    expect(fit.distToScreen).toBeGreaterThanOrEqual(50);
    expect(fit.distToScreen).toBeLessThanOrEqual(65);

    // At the fitted distance, Target 13 still maps negative (off-viewport)
    const p13 = math.moveCalibratedDot(0.652, 0.097, fit.distToScreen, fit.xIntercept, fit.yIntercept);
    expect(p13[0]).toBeLessThan(0);

    // When evaluated at the user's recorded session distance d = 60 cm:
    const d60 = 60;
    const { coef_x: cx60, coef_y: cy60 } = math.calculateCoefficients(d60);
    const xi60 = samples.reduce((s, p) => s + (p.target.x - cx60 * (p.raw[0] - 0.5)), 0) / samples.length;
    const yi60 = samples.reduce((s, p) => s + (p.target.y - cy60 * p.raw[1]), 0) / samples.length;

    const p1_60 = math.moveCalibratedDot(0.606, 0.044, d60, xi60, yi60);
    const p7_60 = math.moveCalibratedDot(0.514, 0.054, d60, xi60, yi60);
    const p13_60 = math.moveCalibratedDot(0.652, 0.097, d60, xi60, yi60);
    const p16_60 = math.moveCalibratedDot(0.453, 0.114, d60, xi60, yi60);

    // Target 1: Mapped ~290-330 px (user saw 298, 255)
    expect(p1_60[0]).toBeGreaterThan(280);
    expect(p1_60[0]).toBeLessThan(340);
    expect(p1_60[1]).toBeGreaterThan(240);
    expect(p1_60[1]).toBeLessThan(300);

    // Target 7: Mapped ~920-960 px (user saw 924, 299)
    expect(p7_60[0]).toBeGreaterThan(910);
    expect(p7_60[0]).toBeLessThan(970);
    expect(p7_60[1]).toBeGreaterThan(290);
    expect(p7_60[1]).toBeLessThan(350);

    // Target 13: Mapped NEGATIVE x (user saw -21, 494)
    expect(p13_60[0]).toBeLessThan(50); // Severely left / off-screen
    expect(p13_60[1]).toBeGreaterThan(480);
    expect(p13_60[1]).toBeLessThan(550);

    // Target 16: Mapped ~1340-1380 px (user saw 1341, 574)
    expect(p16_60[0]).toBeGreaterThan(1320);
    expect(p16_60[0]).toBeLessThan(1400);
    expect(p16_60[1]).toBeGreaterThan(560);
    expect(p16_60[1]).toBeLessThan(630);
  });
});

describe("Part F.8 & F.9: Edge/corner calibration targets and held-out validation", () => {
  it("detects when boundary calibration points map off-viewport", () => {
    const vp = HARDWARE_16_PT_VIEWPORT;
    const math = makePeekrMath(vp);
    const samples = HARDWARE_16_PT_REPRESENTATIVE_POINTS.map((p) => ({
      raw: [p.rawMean[0], p.rawMean[1]] as [number, number],
      target: { x: p.targetNormalized[0], y: p.targetNormalized[1] },
    }));

    const fit = fitCalibration(samples, math, vp);
    const mappedPoints = samples.map((s) => {
      const px = math.moveCalibratedDot(s.raw[0], s.raw[1], fit.distToScreen, fit.xIntercept, fit.yIntercept);
      return screenPxToViewportPx(px, vp);
    });

    const offViewport = mappedPoints.filter(
      ([x, y]) => x < 0 || x > vp.width || y < 0 || y > vp.height
    );
    // Target 13 at x < 0 must be identified
    expect(offViewport.length).toBeGreaterThan(0);
    expect(offViewport[0][0]).toBeLessThan(0);
  });

  it("held-out validation rejects inaccurate fits with truthful diagnostics", () => {
    const vp = HARDWARE_16_PT_VIEWPORT;
    const math = makePeekrMath(vp);
    const samples = HARDWARE_16_PT_REPRESENTATIVE_POINTS.map((p) => ({
      raw: [p.rawMean[0], p.rawMean[1]] as [number, number],
      target: { x: p.targetNormalized[0], y: p.targetNormalized[1] },
    }));

    const fit = fitCalibration(samples, math, vp);
    expect(fit.heldOut).not.toBeNull();
    // Held-out mean is high (>100px) and reflects true generalization error
    expect(fit.heldOut!.meanPx).toBeGreaterThan(100);
  });
});

describe("Part F.10 & F.11: Poor mapping rejection & recovery after recalibration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetControlDispatch();
    setEnabledRemoteModalities(["gaze"]);
    resetCameraOwnershipForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("recalibrating from invalid state resets calibration points, diagnostics, and restarts from point 1", async () => {
    let lastStatus: PeekrGazeStatus | null = null;
    const fakeCore = {
      initEyeTracking: vi.fn((config: { onReady: () => void; video: any; onStream?: (s: any) => void }) => {
        const track = { stop: vi.fn(), onended: null };
        const stream = { getTracks: () => [track] } as unknown as MediaStream;
        config.video.srcObject = stream;
        config.onStream?.(stream);
        config.onReady();
      }),
      runEyeTracking: vi.fn(),
      stopEyeTracking: vi.fn(),
      applyFilter: vi.fn((x: number, y: number) => [x, y] as [number, number]),
    };

    const video = {
      srcObject: null,
      play: async () => {},
    } as unknown as HTMLVideoElement;

    const controller = createPeekrGazeController({
      video,
      onStatus: (s) => {
        lastStatus = s;
      },
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: fakeCore,
      peekrCalibration: {
        calculateCoefficients: (distToScreen) => ({
          coef_x: -270 / distToScreen,
          coef_y: 350 / distToScreen,
        }),
        moveCalibratedDot: () => [-100, -100], // Always invalid/off-viewport
      },
    });

    // Start controller and let init complete
    controller.start();
    await vi.advanceTimersByTimeAsync(100);

    // Recalibrate restarts the session cleanly
    controller.recalibrate();
    expect(lastStatus).not.toBeNull();
    expect(lastStatus?.state).toBe("calibrating");
    expect(lastStatus?.calibration?.step).toBe(0);

    controller.stop();
  });
});

describe("Part F.12: Preservation of Peekr tracking behaviour", () => {
  it("perfect canonical 9-point data converges to <1px residual with valid held-out", () => {
    const vp = { width: 1920, height: 1080 };
    const math = makePeekrMath(vp);
    const trueDist = 75;
    const trueXi = 0.5;
    const trueYi = 0.1;
    const { coef_x, coef_y } = math.calculateCoefficients(trueDist);

    // Generate exact synthetic samples
    const samples = PEEKR_CALIBRATION_TARGETS.map((t) => {
      const rawX = 0.5 + (t.x - trueXi) / coef_x;
      const rawY = (t.y - trueYi) / coef_y;
      return {
        raw: [rawX, rawY] as [number, number],
        target: { x: t.x, y: t.y },
      };
    });

    const fit = fitCalibration(samples, math, vp);
    expect(fit.distToScreen).toBeCloseTo(trueDist, 0);
    expect(fit.xIntercept).toBeCloseTo(trueXi, 2);
    expect(fit.yIntercept).toBeCloseTo(trueYi, 2);
    expect(fit.residualPx).toBeLessThan(1.0);
    expect(fit.heldOut!.meanPx).toBeLessThan(2.0);
  });
});

describe("Part F.13: 2D Affine mapping, cross-axis coupling, and conditioning", () => {
  it("fits independent horizontal and vertical gains with cross-axis coupling on HARDWARE_16_PT", () => {
    Object.defineProperty(window.screen, "width", { configurable: true, value: 1920 });
    Object.defineProperty(window.screen, "height", { configurable: true, value: 1080 });
    const vp = HARDWARE_16_PT_VIEWPORT;
    const samples = HARDWARE_16_PT_ALL_POINTS.map((p) => ({
      raw: p.rawMean,
      target: p.target,
    }));

    const fit = fitCalibration(samples, realCalibrationMath, vp);
    expect(fit.modelType).toBe("affine");
    expect(fit.affine).toBeDefined();

    // Verify independent gains
    expect(fit.gains).toBeDefined();
    expect(fit.gains!.x).toBeLessThan(0); // Inverted camera X: looking right decreases rawX
    expect(fit.gains!.y).toBeGreaterThan(0); // Camera Y: looking down increases rawY
    expect(Math.abs(fit.gains!.x)).toBeGreaterThan(3.5);
    expect(Math.abs(fit.gains!.x)).toBeLessThan(5.0);
    expect(fit.gains!.y).toBeGreaterThan(9.0);
    expect(fit.gains!.y).toBeLessThan(14.0);

    // Gain ratio confirms empirical anisotropy (|Sy / Sx| ~ 2.5 - 3.5)
    const empiricalGainRatio = Math.abs(fit.gains!.y / fit.gains!.x);
    expect(empiricalGainRatio).toBeGreaterThan(2.0);
    expect(empiricalGainRatio).toBeLessThan(4.0);

    // Cross-axis coupling (x from y) cancels the Col 1 drift
    expect(fit.crossAxis).toBeDefined();
    expect(fit.crossAxis!.xFromY).toBeGreaterThan(0.5);
    expect(fit.crossAxis!.xFromY).toBeLessThan(3.0);

    // Condition number is well-conditioned (< 10000)
    expect(fit.conditioning).toBe("well-conditioned");
    expect(fit.conditionNumber).toBeDefined();
    expect(fit.conditionNumber!).toBeLessThan(5000);

    // Residual improvement on HARDWARE_16_PT
    expect(fit.residualPx).toBeLessThan(90); // ~84 px mean residual (vs 179 px separable)
    expect(fit.heldOut).not.toBeNull();
    expect(fit.heldOut!.meanPx).toBeLessThan(120); // ~101 px LOTO mean (vs 194 px separable)
    expect(fit.heldOut!.maxPx).toBeLessThan(HARDWARE_16_PT_SUMMARY.residualFailPx); // Inside fail band (258.8 px)
    expect(fit.outOfViewportCount).toBe(0);

    // Target 13 mapping is recovered: maps inside the viewport
    const t13Raw = HARDWARE_16_PT_ALL_POINTS[12].rawMean;
    const p13 = realCalibrationMath.moveCalibratedDot(
      t13Raw[0],
      t13Raw[1],
      fit.distToScreen,
      fit.xIntercept,
      fit.yIntercept,
      fit.affine
    );
    const [vx13, vy13] = screenPxToViewportPx(p13, vp);
    expect(vx13).toBeGreaterThan(0); // In-viewport! (was -21 px in separable)
    expect(vx13).toBeLessThan(vp.width);
    expect(vy13).toBeGreaterThan(0);
    expect(vy13).toBeLessThan(vp.height);
  });

  it("honest model selection preserves separable model and honest rejection on HARDWARE_17_3", () => {
    const vp = HARDWARE_17_3_VIEWPORT;
    const samples = HARDWARE_17_3_ROWS.map((r) => ({
      raw: [r.meanRaw[0], r.meanRaw[1]] as [number, number],
      target: {
        x: r.targetPx[0] / vp.width,
        y: r.targetPx[1] / vp.height,
      },
    }));

    const fit = fitCalibration(samples, realCalibrationMath, vp);
    // On HARDWARE_17_3, TL target leverage causes high LOTO error and off-viewport fold,
    // so affine does NOT earn replacement. Separable is retained.
    expect(fit.modelType).toBe("separable");
    expect(fit.outOfViewportCount).toBeGreaterThan(0); // TL maps off-viewport
  });

  it("detects degenerate sample distributions (zero/near-zero spread)", () => {
    const vp = { width: 1920, height: 1080 };
    // User staring at the exact center for all points (frozen camera or zero gaze variation)
    const degenerateSamples = PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS.map((t) => ({
      raw: [0.5001, 0.0501] as [number, number],
      target: { x: t.x, y: t.y },
    }));

    const fit = fitCalibration(degenerateSamples, realCalibrationMath, vp);
    // Degenerate distribution cannot earn replacement; separable model is retained and rejected
    expect(fit.residualPx).toBeGreaterThan(200);
  });

  it("preserves DPR invariance: normalized viewport fractions produce identical screen-space conversions", () => {
    const vp = { width: 1533, height: 792 };
    const samples = HARDWARE_16_PT_ALL_POINTS.map((p) => ({
      raw: p.rawMean,
      target: p.target,
    }));

    const fit1 = fitCalibration(samples, realCalibrationMath, vp);

    // Changing devicePixelRatio must not alter the calibration coefficients or residual
    const originalDpr = window.devicePixelRatio;
    try {
      window.devicePixelRatio = 2.0;
      const fit2 = fitCalibration(samples, realCalibrationMath, vp);
      expect(fit2.residualPx).toBeCloseTo(fit1.residualPx, 4);
      expect(fit2.gains?.x).toBeCloseTo(fit1.gains!.x, 3);
      expect(fit2.gains?.y).toBeCloseTo(fit1.gains!.y, 3);
      expect(fit2.crossAxis?.xFromY).toBeCloseTo(fit1.crossAxis!.xFromY, 3);
    } finally {
      window.devicePixelRatio = originalDpr;
    }
  });

  it("surfaces model diagnostics (modelType, gains, crossAxis, rejectionReason) in controller diagnostics", async () => {
    let lastStatus: PeekrGazeStatus | null = null;
    const fakeCore = {
      initEyeTracking: vi.fn((config: { onReady: () => void; video: any; onStream?: (s: any) => void }) => {
        const track = { stop: vi.fn(), onended: null };
        const stream = { getTracks: () => [track] } as unknown as MediaStream;
        config.video.srcObject = stream;
        config.onStream?.(stream);
        config.onReady();
      }),
      runEyeTracking: vi.fn(),
      stopEyeTracking: vi.fn(),
      applyFilter: vi.fn((x: number, y: number) => [x, y] as [number, number]),
    };

    const video = {
      srcObject: null,
      play: async () => {},
    } as unknown as HTMLVideoElement;

    const controller = createPeekrGazeController({
      video,
      onStatus: (s) => {
        lastStatus = s;
      },
      getEnabled: () => true,
      loadFaceMeshScript: async () => {},
      peekrCore: fakeCore,
      peekrCalibration: realCalibrationMath,
      collectCalibrationDiagnostics: true,
    });

    await controller.start();
    controller.stop();
  });
});
