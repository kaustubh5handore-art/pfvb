/**
 * Phase 17.3 — REAL hardware calibration evidence (not synthetic).
 *
 * Provenance: a user-supplied failing calibration session from a real webcam
 * run of the PFVB gaze flow (the run that produced "fit distance 63 cm ·
 * mean residual 207 px · REJECTED · 1 of 9 target positions outside this
 * window", 270/270 samples accepted, 4120 settling drops, 0 stale, 0
 * invalid). All numbers are the user's measurements as rendered by the
 * per-target calibration panel (mapped/target px are integer viewport px;
 * raw means/medians are the panel's 3-decimal values).
 *
 * Used by tests/gaze-mapping-models.test.ts and the Phase 17.3 slow-flow
 * test to (a) verify the production equations reproduce the hardware run,
 * (b) prove the real cross-axis coupling that breaks the separable
 * mapping assumption, and (c) evaluate candidate models under
 * leave-one-target-out validation. This file documents hardware evidence —
 * it must never be described as synthetic accuracy data.
 */

export const HARDWARE_17_3_VIEWPORT = { width: 1530, height: 730 };

export interface Hardware173Row {
  name: string;
  /** Mean raw model output (x, y) over the 30 accepted samples — the exact
   *  input the production fit uses per target. */
  meanRaw: [number, number];
  /** Median raw model output (≈ the mean everywhere — stable sampling). */
  medianRaw: [number, number];
  /** The production separable mapping's prediction for meanRaw (viewport px). */
  mappedPx: [number, number];
  /** Registered target position (viewport px). */
  targetPx: [number, number];
  /** euclidean(mapped − target) in viewport px (the production residual). */
  residualPx: number;
}

/** Peekr collection order (TL..BR), real numbers. */
export const HARDWARE_17_3_ROWS: Hardware173Row[] = [
  {
    name: "top-left",
    meanRaw: [0.622, 0.066],
    medianRaw: [0.622, 0.066],
    mappedPx: [-313, 197],
    targetPx: [153, 73],
    residualPx: 482,
  },
  {
    name: "top-center",
    meanRaw: [0.449, 0.046],
    medianRaw: [0.449, 0.046],
    mappedPx: [828, 113],
    targetPx: [764, 73],
    residualPx: 75,
  },
  {
    name: "top-right",
    meanRaw: [0.382, 0.061],
    medianRaw: [0.381, 0.061],
    mappedPx: [1266, 177],
    targetPx: [1375, 73],
    residualPx: 150,
  },
  {
    name: "center-left",
    meanRaw: [0.547, 0.09],
    medianRaw: [0.548, 0.089],
    mappedPx: [181, 292],
    targetPx: [153, 366],
    residualPx: 79,
  },
  {
    name: "center",
    meanRaw: [0.436, 0.104],
    medianRaw: [0.435, 0.105],
    mappedPx: [912, 349],
    targetPx: [764, 366],
    residualPx: 149,
  },
  {
    name: "center-right",
    meanRaw: [0.349, 0.123],
    medianRaw: [0.346, 0.123],
    mappedPx: [1487, 427],
    targetPx: [1375, 366],
    residualPx: 127,
  },
  {
    name: "bottom-left",
    meanRaw: [0.508, 0.16],
    medianRaw: [0.51, 0.159],
    mappedPx: [438, 578],
    targetPx: [153, 659],
    residualPx: 296,
  },
  {
    name: "bottom-center",
    meanRaw: [0.428, 0.154],
    medianRaw: [0.425, 0.153],
    mappedPx: [968, 554],
    targetPx: [764, 659],
    residualPx: 229,
  },
  {
    name: "bottom-right",
    meanRaw: [0.406, 0.167],
    medianRaw: [0.406, 0.168],
    mappedPx: [1109, 607],
    targetPx: [1375, 659],
    residualPx: 271,
  },
];

export const HARDWARE_17_3_SUMMARY = {
  /** Panel fit distance for the session. */
  fitDistanceCm: 63,
  /** Panel mean residual across the 9 targets. */
  meanResidualPx: 207,
  fitStatus: "rejected" as const,
  outOfViewportTargets: 1,
  acceptedSamples: 270,
  samplesPerTarget: 30,
  settlingDrops: 4120,
  staleDrops: 0,
  invalidCoordDrops: 0,
  /** Every target's raw spread stayed inside this range — the sampling was
   *  STABLE while the separable mapping was inaccurate (stable ≠ accurate). */
  rawSpreadRange: [0.001, 0.009] as [number, number],
  /** Fail/warn bands of the hardware session (viewport diag 1695.2px). */
  residualWarnPx: 84.8,
  residualFailPx: 254.3,
};
