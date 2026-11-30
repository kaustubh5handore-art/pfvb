/**
 * Phase 18.2 — REAL 16-point hardware calibration evidence from Vercel Preview.
 *
 * Provenance: user-supplied failing experimental 16-point calibration session
 * run on the live Vercel Preview deployment of PFVB.
 * Viewport: 1533 × 792 px (windowed browser on 1080p display).
 *
 * Summary measurements:
 * - Calibration samples: 30 per target (480 accepted samples total)
 * - Mean fit residual: 179 px
 * - Held-out validation mean: 194 px
 * - Calibration result: REJECTED (Target 13 mapped outside the window at x = -21 px)
 * - Invalid dropped frames: 0
 * - Stale dropped frames: 1
 * - Settling dropped frames: 11,207
 * - Estimated viewing distance: 60 cm
 */

export const HARDWARE_16_PT_VIEWPORT = { width: 1533, height: 792 };

export interface Hardware16PtPoint {
  index: number;
  name: string;
  rawMean: [number, number];
  mappedPx: [number, number];
  targetPx: [number, number];
  targetNormalized: [number, number];
  residualPx: number;
}

export const HARDWARE_16_PT_REPRESENTATIVE_POINTS: Hardware16PtPoint[] = [
  {
    index: 0,
    name: "dense-top-far-left",
    rawMean: [0.606, 0.044],
    mappedPx: [298, 255],
    targetPx: [184, 95],
    targetNormalized: [0.12, 0.12],
    residualPx: 196,
  },
  {
    index: 6,
    name: "dense-upper-mid-right",
    rawMean: [0.514, 0.054],
    mappedPx: [924, 299],
    targetPx: [950, 300],
    targetNormalized: [0.62, 0.38],
    residualPx: 26,
  },
  {
    index: 12,
    name: "dense-bottom-far-left",
    rawMean: [0.652, 0.097],
    mappedPx: [-21, 494],
    targetPx: [184, 695],
    targetNormalized: [0.12, 0.88],
    residualPx: 287,
  },
  {
    index: 15,
    name: "dense-bottom-far-right",
    rawMean: [0.453, 0.114],
    mappedPx: [1341, 574],
    targetPx: [1348, 695],
    targetNormalized: [0.88, 0.88],
    residualPx: 121,
  },
];

export const HARDWARE_16_PT_ALL_POINTS = [
  { index: 0, name: "dense-top-far-left", rawMean: [0.606, 0.044] as [number, number], target: { x: 0.12, y: 0.12 } },
  { index: 1, name: "dense-top-mid-left", rawMean: [0.559, 0.048] as [number, number], target: { x: 0.38, y: 0.12 } },
  { index: 2, name: "dense-top-mid-right", rawMean: [0.505, 0.052] as [number, number], target: { x: 0.62, y: 0.12 } },
  { index: 3, name: "dense-top-far-right", rawMean: [0.456, 0.061] as [number, number], target: { x: 0.88, y: 0.12 } },
  { index: 4, name: "dense-upper-mid-far-left", rawMean: [0.609, 0.047] as [number, number], target: { x: 0.12, y: 0.38 } },
  { index: 5, name: "dense-upper-mid-mid-left", rawMean: [0.565, 0.049] as [number, number], target: { x: 0.38, y: 0.38 } },
  { index: 6, name: "dense-upper-mid-mid-right", rawMean: [0.514, 0.054] as [number, number], target: { x: 0.62, y: 0.38 } },
  { index: 7, name: "dense-upper-mid-far-right", rawMean: [0.461, 0.066] as [number, number], target: { x: 0.88, y: 0.38 } },
  { index: 8, name: "dense-lower-mid-far-left", rawMean: [0.635, 0.076] as [number, number], target: { x: 0.12, y: 0.62 } },
  { index: 9, name: "dense-lower-mid-mid-left", rawMean: [0.584, 0.081] as [number, number], target: { x: 0.38, y: 0.62 } },
  { index: 10, name: "dense-lower-mid-mid-right", rawMean: [0.526, 0.086] as [number, number], target: { x: 0.62, y: 0.62 } },
  { index: 11, name: "dense-lower-mid-far-right", rawMean: [0.468, 0.091] as [number, number], target: { x: 0.88, y: 0.62 } },
  { index: 12, name: "dense-bottom-far-left", rawMean: [0.652, 0.097] as [number, number], target: { x: 0.12, y: 0.88 } },
  { index: 13, name: "dense-bottom-mid-left", rawMean: [0.601, 0.103] as [number, number], target: { x: 0.38, y: 0.88 } },
  { index: 14, name: "dense-bottom-mid-right", rawMean: [0.531, 0.109] as [number, number], target: { x: 0.62, y: 0.88 } },
  { index: 15, name: "dense-bottom-far-right", rawMean: [0.453, 0.114] as [number, number], target: { x: 0.88, y: 0.88 } },
];

export const HARDWARE_16_PT_SUMMARY = {
  samplesPerTarget: 30,
  fitDistanceCm: 60,
  meanResidualPx: 179,
  heldOutMeanPx: 194,
  fitStatus: "rejected" as const,
  outOfViewportTargets: 1, // Target 13 at x = -21 px
  settlingDrops: 11207,
  staleDrops: 1,
  invalidCoordDrops: 0,
  viewportDiagonalPx: 1725.6,
  residualFailRatio: 0.15,
  residualFailPx: 258.8,
};
