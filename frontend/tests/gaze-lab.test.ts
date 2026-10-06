import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  addCalibrationSample,
  addValidationSample,
  advanceCalibration,
  advanceValidation,
  CALIBRATION_TARGETS,
  createLabSession,
  disposeSession,
  evaluateValidation,
  VALIDATION_TARGETS,
  zoneFor,
  pogToScreen,
  pixelError,
  toCsv,
  type ValidationRecord,
} from "@/lib/gaze-lab/webeyetrackLab";

/**
 * Phase 3 lab — WebEyeTrack benchmark logic tests. The lab module is
 * deliberately ISOLATED from PFVB's control architecture: its output must
 * terminate as raw measurement data.
 */

describe("coordinate normalization (WebEyeTrack normPog contract)", () => {
  it("pogToScreen maps the WebEyeTrack [-0.5..0.5] space to pixels (origin center, y down)", () => {
    const vp = { width: 1000, height: 500 };
    expect(pogToScreen([0, 0], vp)).toEqual({ x: 500, y: 250 }); // center
    expect(pogToScreen([-0.5, -0.5], vp)).toEqual({ x: 0, y: 0 }); // top-left
    expect(pogToScreen([0.5, 0.5], vp)).toEqual({ x: 1000, y: 500 }); // bottom-right
    expect(pogToScreen([0.25, -0.25], vp)).toEqual({ x: 750, y: 125 });
  });

  it("pixelError computes axis and euclidean distances", () => {
    const { ex, ey, euclid } = pixelError({ x: 100, y: 100 }, { x: 160, y: 80 });
    expect(ex).toBe(60);
    expect(ey).toBe(20);
    expect(Math.round(euclid)).toBe(Math.round(Math.hypot(60, 20)));
  });
});

describe("calibration sample collection and averaging", () => {
  it("collects samples per target and averages them on advance", () => {
    const session = createLabSession();
    expect(session.phase).toBe("calibrating");
    addCalibrationSample(session, [-0.4, -0.4]);
    addCalibrationSample(session, [-0.42, -0.38]);
    addCalibrationSample(session, [-0.38, -0.42]);
    const done = advanceCalibration(session);
    expect(done).toBe(false);
    const entry = session.calibrationAverages[0]!;
    expect(entry.target).toEqual(CALIBRATION_TARGETS[0]);
    expect(entry.average[0]).toBeCloseTo(-0.4, 5);
    expect(entry.average[1]).toBeCloseTo(-0.4, 5);
    expect(entry.samples).toBe(3);
    expect(session.calibrationIndex).toBe(1);
  });

  it("averaging empty samples records null (no invented data)", () => {
    const session = createLabSession();
    advanceCalibration(session);
    expect(session.calibrationAverages[0]).toBeNull();
  });

  it("samples are rejected after the phase changes", () => {
    const session = createLabSession();
    // run all 9 calibration targets to reach the validating phase
    for (let i = 0; i < 9; i++) {
      addCalibrationSample(session, [0, 0]);
      advanceCalibration(session);
    }
    expect(session.phase).toBe("validating");
    addCalibrationSample(session, [-0.4, -0.4]);
    expect(session.currentSamples).toHaveLength(0);
  });
});

describe("validation error calculation", () => {
  const vp = { width: 1000, height: 1000 };

  it("computes mean/median/worst/axis errors from known fixtures", () => {
    const records: ValidationRecord[] = [
      { target: CALIBRATION_TARGETS[0], predicted: [0.15, 0.15], samples: 3 }, // TL: +50/+50 px → 70.7
      { target: CALIBRATION_TARGETS[4], predicted: [0.52, 0.48], samples: 3 }, // C: +20/−20 px → 28.3
      { target: CALIBRATION_TARGETS[8], predicted: [0.8, 0.95], samples: 3 }, // BR: −100/−50 px → 111.8
    ];
    const m = evaluateValidation(records, vp);
    expect(m.count).toBe(3);
    expect(m.meanXError).toBeCloseTo((50 + 20 + 100) / 3, 5);
    expect(m.meanYError).toBeCloseTo((50 + 20 + 50) / 3, 5);
    expect(m.worstError).toBeCloseTo(Math.hypot(100, 50), 5);
    expect(m.medianError).toBeCloseTo(70.71067811865476, 5); // middle of the 3 errors
    expect(m.meanError).toBeCloseTo((Math.hypot(50, 50) + Math.hypot(20, 20) + Math.hypot(100, 50)) / 3, 5);
  });

  it("within-10%/20% of screen diagonal uses the correct thresholds", () => {
    // diagonal for 1000x1000 = 1414.2 → 10% = 141.4, 20% = 282.8
    const records: ValidationRecord[] = [
      { target: CALIBRATION_TARGETS[0], predicted: [0.1, 0.1], samples: 1 }, // exact → 0 px (within 10)
      { target: CALIBRATION_TARGETS[4], predicted: [0.55, 0.55], samples: 1 }, // ~70.7 px (within 10)
      { target: CALIBRATION_TARGETS[8], predicted: [0.9, 0.75], samples: 1 }, // ~250 px (within 20 only)
    ];
    const m = evaluateValidation(records, vp);
    expect(m.within10).toBeCloseTo((2 / 3) * 100, 0);
    expect(m.within20).toBe(100);
  });

  it("empty records produce zeroed metrics (no invented numbers)", () => {
    const m = evaluateValidation([], vp);
    expect(m.count).toBe(0);
    expect(m.meanError).toBe(0);
    expect(m.medianError).toBe(0);
    expect(m.worstError).toBe(0);
    expect(m.within10).toBe(0);
    expect(m.within20).toBe(0);
  });
});

describe("3x3 zone classification", () => {
  it("zoneFor maps normalized positions to the 3x3 grid", () => {
    expect(zoneFor(0.1, 0.1)).toEqual({ row: 0, col: 0 });
    expect(zoneFor(0.5, 0.1)).toEqual({ row: 0, col: 1 });
    expect(zoneFor(0.9, 0.9)).toEqual({ row: 2, col: 2 });
    expect(zoneFor(0.5, 0.5)).toEqual({ row: 1, col: 1 });
    // clamped, never out of the grid
    expect(zoneFor(-1, 2)).toEqual({ row: 2, col: 0 });
  });

  it("zone table counts predicted hits against the target zone", () => {
    const vp = { width: 900, height: 900 };
    const records: ValidationRecord[] = [
      // predicted stays in the target's zone (TL features → TL area)
      { target: CALIBRATION_TARGETS[0], predicted: [0.12, 0.12], samples: 2 },
      // predicted lands in the BOTTOM-RIGHT zone while target is TL
      { target: CALIBRATION_TARGETS[0], predicted: [0.4, 0.45], samples: 2 },
    ];
    const m = evaluateValidation(records, vp);
    expect(m.zoneTotals[0][0]).toBe(2);
    expect(m.zoneHits[0][0]).toBe(1);
  });
});

describe("validation flow and ordering", () => {
  it("validation order differs from calibration order but covers the same targets", () => {
    const calibNames = CALIBRATION_TARGETS.map((t) => t.name).sort();
    const validNames = VALIDATION_TARGETS.map((t) => t.name).sort();
    expect(validNames).toEqual(calibNames);
    expect(VALIDATION_TARGETS.map((t) => t.name)).not.toEqual(
      CALIBRATION_TARGETS.map((t) => t.name)
    );
  });

  it("full session: 9 calibration targets then 9 validation targets → metrics", () => {
    const session = createLabSession();
    for (const target of CALIBRATION_TARGETS) {
      // perfect samples: pog = target − 0.5 (target position in WebEyeTrack space)
      addCalibrationSample(session, [target.x - 0.5, target.y - 0.5]);
      const advanced = advanceCalibration(session);
      if (target.name === "bottom-right") expect(advanced).toBe(true);
    }
    expect(session.phase).toBe("validating");
    let metricsOnLast = false;
    for (const target of VALIDATION_TARGETS) {
      // perfect prediction: pog = target − 0.5 → predicted screen = target
      addValidationSample(session, [target.x - 0.5, target.y - 0.5]);
      const metrics = advanceValidation(session, { width: 1000, height: 1000 });
      if (target.name === "center-left") metricsOnLast = metrics !== null;
    }
    // center-left is the 9th (last) validation target → final metrics returned there
    expect(metricsOnLast).toBe(true);
    expect(session.completed).toBe(true);
    expect(session.phase).toBe("complete");
  });
});

describe("cleanup (no persistence)", () => {
  it("disposeSession discards every collected value", () => {
    const session = createLabSession();
    addCalibrationSample(session, [0, 0]);
    advanceCalibration(session);
    addValidationSample(session, [0, 0]);
    disposeSession(session);
    expect(session.phase).toBe("idle");
    expect(session.currentSamples).toHaveLength(0);
    expect(session.calibrationAverages.every((a) => a === null)).toBe(true);
    expect(session.validationRecords).toHaveLength(0);
    expect(session.completed).toBe(false);
  });

  it("CSV export contains only numerical result rows", () => {
    const session = createLabSession();
    for (const target of CALIBRATION_TARGETS) {
      addCalibrationSample(session, [target.x - 0.5, target.y - 0.5]);
      advanceCalibration(session);
    }
    let metrics = null as ReturnType<typeof evaluateValidation> | null;
    for (const target of VALIDATION_TARGETS) {
      addValidationSample(session, [target.x - 0.5, target.y - 0.5]);
      const m = advanceValidation(session, { width: 1000, height: 1000 });
      if (m) metrics = m;
    }
    const csv = toCsv(session.calibrationAverages, metrics);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("section,name,target_x,target_y,predicted_x,predicted_y,samples,error_px");
    expect(lines.length).toBe(1 + 9 + 9);
    expect(csv).not.toMatch(/frame|image|landmark|biometric/i);
  });
});

describe("isolation from the PFVB control architecture", () => {
  const LAB_FILES = [
    "lib/gaze-lab/webeyetrackLab.ts",
    "app/gaze-lab/webeyetrack/page.tsx",
  ];

  it("lab files never import PFVB control modules or dispatch", () => {
    // matches real import/require statements, not doc-comment references
    const importPattern = /(import[\s\S]*?from\s+["'][^"']*lib\/control|require\(["'][^"']*lib\/control)/;
    const callPatterns = [/dispatchControlEvent\s*\(/, /setControlActionExecutor\s*\(/, /makeControlEvent\s*\(/, /doraActions\./];
    for (const rel of LAB_FILES) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src).not.toMatch(importPattern);
      for (const pattern of callPatterns) {
        expect(src).not.toMatch(pattern);
      }
      expect(src).not.toMatch(/@\/lib\/dora/);
    }
  });

  it("lab files never persist gaze data", () => {
    for (const rel of LAB_FILES) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src).not.toMatch(/localStorage\.setItem/);
      expect(src).not.toMatch(/sessionStorage/);
      expect(src).not.toMatch(/indexedDB/);
      expect(src).not.toMatch(/fetch\(/);
      expect(src).not.toMatch(/XMLHttpRequest/);
      expect(src).not.toMatch(/sendBeacon/);
    }
  });
});
