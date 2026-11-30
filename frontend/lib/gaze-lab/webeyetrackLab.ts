/**
 * webeyetrackLab.ts — pure logic for the isolated WebEyeTrack benchmark lab
 * (Phase 3 research spike).
 *
 * This module is deliberately ISOLATED from PFVB's control architecture:
 *  - no imports from lib/control (no ControlEvent, no dispatch, no safety)
 *  - no storage (calibration/validation live in memory only)
 *  - no network calls
 * WebEyeTrack output must terminate inside this lab. It is a measurement
 * tool, never an input to PFVB actions.
 *
 * WebEyeTrack coordinate contract (from its README/d.ts, verified):
 *   normPog = [x, y] in [-0.5, 0.5], origin at screen CENTER,
 *   +x toward screen-right, +y toward screen-bottom.
 */

export interface LabTarget {
  name: string;
  /** Normalized screen position [0..1] (fraction of width/height). */
  x: number;
  y: number;
}

/** The 9-point calibration grid, in calibration order. */
export const CALIBRATION_TARGETS: LabTarget[] = [
  { name: "top-left", x: 0.1, y: 0.1 },
  { name: "top-center", x: 0.5, y: 0.1 },
  { name: "top-right", x: 0.9, y: 0.1 },
  { name: "center-left", x: 0.1, y: 0.5 },
  { name: "center", x: 0.5, y: 0.5 },
  { name: "center-right", x: 0.9, y: 0.5 },
  { name: "bottom-left", x: 0.1, y: 0.9 },
  { name: "bottom-center", x: 0.5, y: 0.9 },
  { name: "bottom-right", x: 0.9, y: 0.9 },
];

/**
 * Validation order: deliberately different from calibration order, same
 * 9 targets (deterministic permutation).
 */
export const VALIDATION_TARGETS: LabTarget[] = [
  CALIBRATION_TARGETS[4], // center
  CALIBRATION_TARGETS[2], // top-right
  CALIBRATION_TARGETS[6], // bottom-left
  CALIBRATION_TARGETS[8], // bottom-right
  CALIBRATION_TARGETS[0], // top-left
  CALIBRATION_TARGETS[5], // center-right
  CALIBRATION_TARGETS[1], // top-center
  CALIBRATION_TARGETS[7], // bottom-center
  CALIBRATION_TARGETS[3], // center-left
];

/**
 * WebEyeTrack normalized point-of-gaze [-0.5..0.5] (origin center, y down)
 * → absolute screen pixel coordinates [0..width/height].
 */
export function pogToScreen(
  pog: [number, number],
  viewport: { width: number; height: number }
): { x: number; y: number } {
  return {
    x: (pog[0] + 0.5) * viewport.width,
    y: (pog[1] + 0.5) * viewport.height,
  };
}

/** Arithmetic mean of [x, y] samples. Empty → null. */
export function averageSamples(
  samples: Array<[number, number]>
): [number, number] | null {
  if (samples.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of samples) {
    sx += x;
    sy += y;
  }
  return [sx / samples.length, sy / samples.length];
}

export interface ValidationRecord {
  target: LabTarget;
  /** Averaged predicted position, normalized screen [0..1] (pog + 0.5). */
  predicted: [number, number];
  samples: number;
}

export interface ValidationMetrics {
  count: number;
  /** Errors in PIXELS. */
  meanError: number;
  medianError: number;
  meanXError: number;
  meanYError: number;
  worstError: number;
  /** Percentage of predictions within 10% / 20% of the screen diagonal. */
  within10: number;
  within20: number;
  /** Per-zone hit table [row 0 = top][col 0 = left] — predicted zone vs target zone. */
  zoneHits: number[][];
  zoneTotals: number[][];
  rows: Array<{
    name: string;
    targetX: number;
    targetY: number;
    predictedX: number;
    predictedY: number;
    errorX: number;
    errorY: number;
    error: number;
  }>;
}

/** Euclidean pixel error between target and predicted screen positions. */
export function pixelError(
  a: { x: number; y: number },
  b: { x: number; y: number }
): { ex: number; ey: number; euclid: number } {
  const ex = Math.abs(a.x - b.x);
  const ey = Math.abs(a.y - b.y);
  return { ex, ey, euclid: Math.hypot(ex, ey) };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** 3x3 zone index (0..2 row, 0..2 col) for a normalized screen position. */
export function zoneFor(x: number, y: number): { row: number; col: number } {
  const col = Math.min(2, Math.max(0, Math.floor(x * 3)));
  const row = Math.min(2, Math.max(0, Math.floor(y * 3)));
  return { row, col };
}

/**
 * Compute validation metrics from per-target records. Targets and
 * predictions are normalized [0..1]; errors are returned in pixels for the
 * given viewport.
 */
export function evaluateValidation(
  records: ValidationRecord[],
  viewport: { width: number; height: number }
): ValidationMetrics {
  const zoneHits: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const zoneTotals: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const errors: number[] = [];
  const exs: number[] = [];
  const eys: number[] = [];
  const rows: ValidationMetrics["rows"] = [];
  for (const record of records) {
    const targetPx = { x: record.target.x * viewport.width, y: record.target.y * viewport.height };
    const predictedPx = { x: record.predicted[0] * viewport.width, y: record.predicted[1] * viewport.height };
    const { ex, ey, euclid } = pixelError(targetPx, predictedPx);
    errors.push(euclid);
    exs.push(ex);
    eys.push(ey);
    const targetZone = zoneFor(record.target.x, record.target.y);
    const predictedZone = zoneFor(record.predicted[0], record.predicted[1]);
    zoneTotals[targetZone.row][targetZone.col] += 1;
    if (targetZone.row === predictedZone.row && targetZone.col === predictedZone.col) {
      zoneHits[targetZone.row][targetZone.col] += 1;
    }
    rows.push({
      name: record.target.name,
      targetX: record.target.x,
      targetY: record.target.y,
      predictedX: record.predicted[0],
      predictedY: record.predicted[1],
      errorX: ex,
      errorY: ey,
      error: euclid,
    });
  }
  const diagonal = Math.hypot(viewport.width, viewport.height);
  const count = errors.length;
  const within10 =
    count === 0 ? 0 : (errors.filter((e) => e <= diagonal * 0.1).length / count) * 100;
  const within20 =
    count === 0 ? 0 : (errors.filter((e) => e <= diagonal * 0.2).length / count) * 100;
  return {
    count,
    meanError: count === 0 ? 0 : errors.reduce((a, b) => a + b, 0) / count,
    medianError: median(errors),
    meanXError: count === 0 ? 0 : exs.reduce((a, b) => a + b, 0) / count,
    meanYError: count === 0 ? 0 : eys.reduce((a, b) => a + b, 0) / count,
    worstError: count === 0 ? 0 : Math.max(...errors),
    within10,
    within20,
    zoneHits,
    zoneTotals,
    rows,
  };
}

// ---------------------------------------------------------------------------
// Session state machine (in-memory only — never persisted)
// ---------------------------------------------------------------------------

export type LabPhase = "idle" | "calibrating" | "validating" | "complete";

export interface GazeLabSession {
  phase: LabPhase;
  calibrationIndex: number;
  validationIndex: number;
  /** Current in-window sample buffer (normalized PoG pairs). */
  currentSamples: Array<[number, number]>;
  calibrationAverages: Array<{ target: LabTarget; average: [number, number]; samples: number } | null>;
  validationRecords: ValidationRecord[];
  completed: boolean;
}

export function createLabSession(): GazeLabSession {
  return {
    phase: "calibrating",
    calibrationIndex: 0,
    validationIndex: 0,
    currentSamples: [],
    calibrationAverages: CALIBRATION_TARGETS.map(() => null),
    validationRecords: [],
    completed: false,
  };
}

/** Add one normalized PoG sample for the current calibration target. */
export function addCalibrationSample(session: GazeLabSession, pog: [number, number]): void {
  if (session.phase !== "calibrating") return;
  if (session.calibrationIndex >= CALIBRATION_TARGETS.length) return;
  session.currentSamples.push(pog);
}

/**
 * Advance to the next calibration target, averaging the collected samples.
 * Returns true when the whole calibration phase is complete.
 */
export function advanceCalibration(session: GazeLabSession): boolean {
  if (session.phase !== "calibrating") return false;
  const target = CALIBRATION_TARGETS[session.calibrationIndex];
  const average = averageSamples(session.currentSamples);
  session.calibrationAverages[session.calibrationIndex] = average
    ? { target, average, samples: session.currentSamples.length }
    : null;
  session.currentSamples = [];
  session.calibrationIndex += 1;
  if (session.calibrationIndex >= CALIBRATION_TARGETS.length) {
    session.phase = "validating";
    return true;
  }
  return false;
}

/** Add one normalized PoG sample for the current validation target. */
export function addValidationSample(session: GazeLabSession, pog: [number, number]): void {
  if (session.phase !== "validating") return;
  if (session.validationIndex >= VALIDATION_TARGETS.length) return;
  session.currentSamples.push(pog);
}

/** Advance to the next validation target; returns finished metrics or null. */
export function advanceValidation(
  session: GazeLabSession,
  viewport: { width: number; height: number }
): ValidationMetrics | null {
  if (session.phase !== "validating") return null;
  const target = VALIDATION_TARGETS[session.validationIndex];
  const average = averageSamples(session.currentSamples);
  if (average) {
    // Store the prediction as normalized SCREEN position [0..1].
    session.validationRecords.push({
      target,
      predicted: [average[0] + 0.5, average[1] + 0.5],
      samples: session.currentSamples.length,
    });
  }
  session.currentSamples = [];
  session.validationIndex += 1;
  if (session.validationIndex >= VALIDATION_TARGETS.length) {
    session.phase = "complete";
    session.completed = true;
    return evaluateValidation(session.validationRecords, viewport);
  }
  return null;
}

/** Dispose the whole session — every collected value is discarded. */
export function disposeSession(session: GazeLabSession): void {
  session.phase = "idle";
  session.calibrationIndex = 0;
  session.validationIndex = 0;
  session.currentSamples = [];
  session.calibrationAverages = CALIBRATION_TARGETS.map(() => null);
  session.validationRecords = [];
  session.completed = false;
}

/** Build the CSV export (numerical results only — no frames, no images). */
export function toCsv(
  calibrationAverages: GazeLabSession["calibrationAverages"],
  metrics: ValidationMetrics | null
): string {
  const lines: string[] = ["section,name,target_x,target_y,predicted_x,predicted_y,samples,error_px"];
  calibrationAverages.forEach((entry, i) => {
    const target = CALIBRATION_TARGETS[i];
    if (entry) {
      lines.push(
        `calibration,${target.name},${target.x},${target.y},${entry.average[0]},${entry.average[1]},${entry.samples},`
      );
    } else {
      lines.push(`calibration,${target.name},${target.x},${target.y},,,,`);
    }
  });
  if (metrics) {
    for (const row of metrics.rows) {
      lines.push(
        `validation,${row.name},${row.targetX},${row.targetY},${row.predictedX},${row.predictedY},,${row.error}`
      );
    }
  }
  return lines.join("\n") + "\n";
}
