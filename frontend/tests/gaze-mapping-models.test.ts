import { describe, expect, it } from "vitest";

import { fitCalibration } from "@/lib/control/peekrGazeAdapter";

import {
  type Hardware173Row,
  HARDWARE_17_3_ROWS,
  HARDWARE_17_3_SUMMARY,
  HARDWARE_17_3_VIEWPORT,
} from "./fixtures/hardware-calibration-17-3";

/**
 * Phase 17.3 — cross-axis model evaluation against REAL hardware evidence.
 *
 * The production separable model (screenX depends only on rawX, screenY only
 * on rawY; slopes locked to the vendored −270/350 distance ratio) was fit to
 * a real failing webcam session (fixture: tests/fixtures/hardware-
 * calibration-17-3.ts). Findings, verified here:
 *
 *  T2  The production equations reproduce the hardware run exactly
 *      (distance ≈63cm, mean residual ≈207px, TL mapped ≈(−313,197)).
 *      The real raws show BIDIRECTIONAL cross-axis coupling: within the
 *      left column (constant target x=153) rawX varies 0.114 → the
 *      separable mapping spreads predictions ~751px across the column;
 *      within the center row (constant target y=366) rawY varies 0.033 →
 *      ~135px vertical spread. Sampling was STABLE (spreads ≤0.009,
 *      medians ≈ means) while the mapping was inaccurate.
 *  T3  A 6-parameter 2D affine candidate (x = a·rx+b·ry+c, y = d·rx+e·ry+f,
 *      viewport-fraction space) reduces TRAINING error (≈185px < ≈206px)
 *      but FAILS leave-one-target-out validation: held-out mean ≈302px >
 *      the separable model's ≈268px, worst fold ≈699px, and 2 of 9
 *      held-out predictions leave the viewport. Classic overfit: better on
 *      the 9 points, worse on every 8-point subset.
 *  T4  Every candidate's held-out mean (≈268–302px) exceeds the hardware
 *      session's fail band (254.3px) — the data itself cannot support
 *      reliable navigation under ANY tested linear model. Per the phase
 *  rule, honest calibration failure is retained: the affine candidate
 *      is NOT integrated, and fitCalibration now records the separable
 *      model's own leave-one-target-out held-out summary as a
 *      held-out diagnostic (never an acceptance gate).
 */

const VIEWPORT = HARDWARE_17_3_VIEWPORT;

type Sample = { raw: [number, number]; target: { x: number; y: number } };

/** Production-equivalent vendored math bound to the hardware viewport (the
 *  real session ran at 1530×730; jsdom's window is 1024×768 — the vendored
 *  equations are viewport-linear, so this is exactly the runtime mapping
 *  with screen=0 passthrough). */
const hardwareMath = {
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
  ): [number, number] => {
    const coefX = -270 / distToScreen;
    const coefY = 350 / distToScreen;
    return [
      (coefX * (rawX - 0.5) + xIntercept) * VIEWPORT.width,
      (coefY * rawY + yIntercept) * VIEWPORT.height,
    ];
  },
};

const hardwareSamples: Sample[] = HARDWARE_17_3_ROWS.map((r) => ({
  raw: [r.meanRaw[0], r.meanRaw[1]],
  target: { x: r.targetPx[0] / VIEWPORT.width, y: r.targetPx[1] / VIEWPORT.height },
}));

/** Canonical 3×3 targets (0.1/0.5/0.9 fractions) with raws generated FROM
 *  the vendored separable model — the exact-fit baseline for held-out
 *  sanity and outlier probes. */
function canonicalSamples(d = 90, xi = 0.08, yi = -0.05): Sample[] {
  const coefX = -270 / d;
  const coefY = 350 / d;
  const targets: Array<[number, number]> = [
    [0.1, 0.1],
    [0.5, 0.1],
    [0.9, 0.1],
    [0.1, 0.5],
    [0.5, 0.5],
    [0.9, 0.5],
    [0.1, 0.9],
    [0.5, 0.9],
    [0.9, 0.9],
  ];
  return targets.map(([tx, ty]) => ({
    raw: [0.5 + (tx - xi) / coefX, (ty - yi) / coefY] as [number, number],
    target: { x: tx, y: ty },
  }));
}

// ---- test-local mapping candidates (NOT shipped — evaluation only) ----
// Generic least-squares core over design rows in viewport-FRACTION space;
// every candidate below is expressed as a design so the same LOTO machinery
// compares them under the production residual definition (live-path hypot,
// viewport px). Model INPUT math (vendored equations) is never duplicated
// here — candidates only ADD terms to the fraction-space response surface.

/** n×n solve with partial pivoting; null when singular. */
function solveN(m: number[][], b: number[]): number[] | null {
  const n = b.length;
  const a = m.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    }
    if (Math.abs(a[piv][col]) < 1e-10) return null;
    [a[col], a[piv]] = [a[piv], a[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let c = col; c <= n; c++) a[r][c] -= f * a[col][c];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

type Design = (raw: [number, number]) => number[];

/** Least-squares coefficients for one axis under a design. */
function fitAxis(
  design: Design,
  pts: readonly Sample[],
  axis: "x" | "y"
): number[] | null {
  const n = design(pts[0].raw).length;
  const m = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  for (const s of pts) {
    const row = design(s.raw);
    const yVal = axis === "x" ? s.target.x : s.target.y;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) m[i][j] += row[i] * row[j];
      b[i] += row[i] * yVal;
    }
  }
  return solveN(m, b);
}

function predictAxisPx(coef: number[], design: Design, raw: [number, number], dim: "width" | "height"): number {
  return (
    coef.reduce((s, c, i) => s + c * design(raw)[i], 0) *
    (dim === "width" ? VIEWPORT.width : VIEWPORT.height)
  );
}

function candidateResidualsPx(
  pts: readonly Sample[],
  designX: Design,
  coefX: number[],
  designY: Design,
  coefY: number[]
): number[] {
  return pts.map((s) => {
    const px = predictAxisPx(coefX, designX, s.raw, "width");
    const py = predictAxisPx(coefY, designY, s.raw, "height");
    return Math.hypot(px - s.target.x * VIEWPORT.width, py - s.target.y * VIEWPORT.height);
  });
}

function meanOf(rs: readonly number[]): number {
  return rs.reduce((s, r) => s + r, 0) / rs.length;
}

/** Leave-one-target-out of a candidate (refit on the others, live-path px). */
function lotoCandidate(
  designX: Design,
  designY: Design,
  pts: readonly Sample[]
): { meanPx: number; maxPx: number; offCount: number } {
  const residuals: number[] = [];
  let offCount = 0;
  for (let i = 0; i < pts.length; i++) {
    const foldPts = pts.filter((_, j) => j !== i);
    const cx = fitAxis(designX, foldPts, "x");
    const cy = fitAxis(designY, foldPts, "y");
    expect(cx).not.toBeNull();
    expect(cy).not.toBeNull();
    const held = pts[i];
    const px = predictAxisPx(cx!, designX, held.raw, "width");
    const py = predictAxisPx(cy!, designY, held.raw, "height");
    if (px < 0 || px > VIEWPORT.width || py < 0 || py > VIEWPORT.height) offCount += 1;
    residuals.push(
      Math.hypot(px - held.target.x * VIEWPORT.width, py - held.target.y * VIEWPORT.height)
    );
  }
  return { meanPx: meanOf(residuals), maxPx: Math.max(...residuals), offCount };
}

const FAIL_BAND_PX = Math.hypot(VIEWPORT.width, VIEWPORT.height) * 0.15; // 254.3

/** The established integration rule (Phase 17.3/T5, reused 17.4/T4): a
 *  candidate earns production consideration ONLY if it matches the
 *  separable training error, beats its held-out mean by ≥10%, keeps its
 *  worst held-out target inside the fail band, and never maps a held-out
 *  target off-viewport. Lower training error alone is never enough. */
function integrationRule(
  trainMeanPx: number,
  sepTrainMeanPx: number,
  loto: { meanPx: number; maxPx: number; offCount: number },
  sepLotoMeanPx: number
): boolean {
  return (
    trainMeanPx <= sepTrainMeanPx &&
    loto.meanPx < sepLotoMeanPx * 0.9 &&
    loto.maxPx <= FAIL_BAND_PX &&
    loto.offCount === 0
  );
}

// Affine candidate (6 params): x = a·rx+b·ry+c, y = d·rx+e·ry+f.
const AFFINE_X: Design = (raw) => [raw[0], raw[1], 1];
const AFFINE_Y: Design = (raw) => [raw[0], raw[1], 1];
// Free separable (4): best axis-independent LS (slopes free, unlike the
// production model's locked −270/350 distance ratio).
const FREE_SEP_X: Design = (raw) => [raw[0], 1];
const FREE_SEP_Y: Design = (raw) => [raw[1], 1];
// Reduced cross-term (5; Phase 17.4/T3-justified — x-coupling dominates):
// x = a·rx+b·ry+c, y stays axis-independent.
const REDUCED_X: Design = (raw) => [raw[0], raw[1], 1];
const REDUCED_Y: Design = (raw) => [raw[1], 1];
// x-interaction (7; complexity-controlled nonlinear probe): a bilinear
// cross-term on x only.
const INTERACT_X: Design = (raw) => [raw[0], raw[1], 1, raw[0] * raw[1]];
const INTERACT_Y: Design = (raw) => [raw[1], 1];

function fitAffine(pts: readonly Sample[]): {
  x: [number, number, number];
  y: [number, number, number];
} | null {
  const x = fitAxis(AFFINE_X, pts, "x");
  const y = fitAxis(AFFINE_Y, pts, "y");
  if (!x || !y) return null;
  return { x: x as [number, number, number], y: y as [number, number, number] };
}

function affinePredictPx(
  c: { x: number[]; y: number[] },
  raw: [number, number]
): [number, number] {
  return [
    predictAxisPx(c.x, AFFINE_X, raw, "width"),
    predictAxisPx(c.y, AFFINE_Y, raw, "height"),
  ];
}

function affineResidualsPx(
  pts: readonly Sample[],
  c: { x: number[]; y: number[] }
): number[] {
  return candidateResidualsPx(pts, AFFINE_X, c.x, AFFINE_Y, c.y);
}

/** Leave-one-target-out of the affine candidate (refit on the others). */
function lotoAffine(pts: readonly Sample[]): { meanPx: number; maxPx: number } {
  const { meanPx, maxPx } = lotoCandidate(AFFINE_X, AFFINE_Y, pts);
  return { meanPx, maxPx };
}

describe("Phase 17.3 — production equations reproduce the real hardware run (T2)", () => {
  it("fits the hardware evidence to the session's distance, residual and TL prediction", () => {
    const fit = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    // user's panel: distance 63cm, mean residual 207px (walk+refine ≈ 62.6)
    expect(fit.distToScreen).toBeGreaterThan(60);
    expect(fit.distToScreen).toBeLessThan(66);
    expect(fit.residualPx).toBeGreaterThan(195);
    expect(fit.residualPx).toBeLessThan(215);
    expect(Math.abs(fit.residualPx - HARDWARE_17_3_SUMMARY.meanResidualPx)).toBeLessThan(15);

    // TL: the fit's own mapping reproduces the user's recorded (−313, 197)
    const tl = hardwareMath.moveCalibratedDot(
      HARDWARE_17_3_ROWS[0].meanRaw[0],
      HARDWARE_17_3_ROWS[0].meanRaw[1],
      fit.distToScreen,
      fit.xIntercept,
      fit.yIntercept
    );
    expect(tl[0]).toBeGreaterThan(-325);
    expect(tl[0]).toBeLessThan(-305);
    expect(tl[1]).toBeGreaterThan(187);
    expect(tl[1]).toBeLessThan(207);

    // the production residual formula (hypot of mapped−target) matches the
    // user's table row: TL ≈482px, TC ≈75px
    const tc = hardwareMath.moveCalibratedDot(
      HARDWARE_17_3_ROWS[1].meanRaw[0],
      HARDWARE_17_3_ROWS[1].meanRaw[1],
      fit.distToScreen,
      fit.xIntercept,
      fit.yIntercept
    );
    expect(Math.abs(Math.hypot(tl[0] - 153, tl[1] - 73) - 482)).toBeLessThan(15);
    expect(Math.abs(Math.hypot(tc[0] - 764, tc[1] - 73) - 75)).toBeLessThan(15);
  });

  it("records the separable model's leave-one-target-out held-out summary", () => {
    const fit = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    expect(fit.heldOut).not.toBeNull();
    // scratch analysis (production-equivalent grid): held-out mean ≈268px,
    // worst fold (TL, the leverage point) ≈773px — both past the hardware
    // fail band of 254.3px: the DATA cannot support reliable navigation.
    expect(fit.heldOut!.meanPx).toBeGreaterThan(240);
    expect(fit.heldOut!.meanPx).toBeLessThan(300);
    expect(fit.heldOut!.maxPx).toBeGreaterThan(700);
    expect(fit.heldOut!.maxPx).toBeLessThan(850);
  });

  it("held-out is null when too few samples to hold one out, and the empty fit stays honest", () => {
    const few = fitCalibration(hardwareSamples.slice(0, 3), hardwareMath, VIEWPORT);
    expect(few.heldOut).toBeNull();
    const empty = fitCalibration([], hardwareMath, VIEWPORT);
    expect(empty.residualPx).toBe(Infinity);
    expect(empty.heldOut).toBeNull();
  });

  it("canonical consistent data holds out essentially exactly", () => {
    const fit = fitCalibration(canonicalSamples(), hardwareMath, VIEWPORT);
    expect(fit.residualPx).toBeLessThan(1);
    expect(fit.heldOut).not.toBeNull();
    expect(fit.heldOut!.meanPx).toBeLessThan(2);
    expect(fit.heldOut!.maxPx).toBeLessThan(4);
  });

  it("one corrupted observation collapses held-out independence (outlier stability)", () => {
    const clean = canonicalSamples();
    const cleanFit = fitCalibration(clean, hardwareMath, VIEWPORT);
    const dirty = clean.map((s) => ({ raw: [s.raw[0], s.raw[1]] as [number, number], target: { ...s.target } }));
    // corrupt the center observation's raws (target unchanged) — a single
    // bad point the separable model cannot reconcile with its neighbors
    dirty[4] = { raw: [0.62, 0.17], target: { x: 0.5, y: 0.5 } };
    const dirtyFit = fitCalibration(dirty, hardwareMath, VIEWPORT);
    expect(dirtyFit.heldOut).not.toBeNull();
    expect(cleanFit.heldOut!.meanPx).toBeLessThan(2);
    expect(dirtyFit.heldOut!.meanPx).toBeGreaterThan(25);
    expect(dirtyFit.heldOut!.meanPx).toBeGreaterThan(cleanFit.heldOut!.meanPx * 5);
  });
});

describe("Phase 17.3 — real cross-axis coupling breaks the separable assumption (T2)", () => {
  it("constant-x column: rawX varies 0.11 while the separable mapping spreads ~750px", () => {
    const left = HARDWARE_17_3_ROWS.filter((r) => r.targetPx[0] === 153);
    expect(left.length).toBe(3); // TL, CL, BL
    const rxValues = left.map((r) => r.meanRaw[0]);
    const rxSpread = Math.max(...rxValues) - Math.min(...rxValues);
    expect(rxSpread).toBeGreaterThan(0.1); // 0.114 measured
    // recorded mapped x runs −313 → 438 across a column whose targets all
    // sit on x=153: the separable model physically cannot hold x constant
    const mappedXs = left.map((r) => r.mappedPx[0]);
    const mappedSpread = Math.max(...mappedXs) - Math.min(...mappedXs);
    expect(mappedSpread).toBeGreaterThan(700);
  });

  it("constant-y row: rawY varies 0.03 while the separable mapping spreads ~135px", () => {
    const centerY = HARDWARE_17_3_ROWS.filter((r) => r.targetPx[1] === 366);
    expect(centerY.length).toBe(3); // CL, C, CR
    const ryValues = centerY.map((r) => r.meanRaw[1]);
    const rySpread = Math.max(...ryValues) - Math.min(...ryValues);
    expect(rySpread).toBeGreaterThan(0.03); // 0.033 measured
    const mappedYs = centerY.map((r) => r.mappedPx[1]);
    expect(Math.max(...mappedYs) - Math.min(...mappedYs)).toBeGreaterThan(120); // 135
  });

  it("sampling was STABLE while the mapping was inaccurate (stable ≠ accurate)", () => {
    expect(HARDWARE_17_3_SUMMARY.rawSpreadRange[1]).toBeLessThanOrEqual(0.01);
    // medians ≈ means everywhere (fixture medians within 0.005 of means)
    for (const r of HARDWARE_17_3_ROWS) {
      expect(Math.abs(r.medianRaw[0] - r.meanRaw[0])).toBeLessThanOrEqual(0.005);
      expect(Math.abs(r.medianRaw[1] - r.meanRaw[1])).toBeLessThanOrEqual(0.005);
    }
    // yet residuals reached the recorded 482px on TL
    const maxResidual = Math.max(...HARDWARE_17_3_ROWS.map((r) => r.residualPx));
    expect(maxResidual).toBe(482);
    expect(HARDWARE_17_3_SUMMARY.fitStatus).toBe("rejected");
    expect(HARDWARE_17_3_SUMMARY.outOfViewportTargets).toBe(1);
  });
});

describe("Phase 17.3 — the 2D affine candidate is rejected by held-out validation (T3/T4)", () => {
  it("reduces training error but fails leave-one-target-out vs the separable model", () => {
    const sep = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    const affine = fitAffine(hardwareSamples);
    expect(affine).not.toBeNull();

    // training: affine ≈185px beats the separable ≈206px on the same 9 points
    const trainMean =
      affineResidualsPx(hardwareSamples, affine!).reduce((s, r) => s + r, 0) /
      hardwareSamples.length;
    expect(trainMean).toBeLessThan(sep.residualPx);
    expect(trainMean).toBeGreaterThan(175);
    expect(trainMean).toBeLessThan(195);

    // held-out: affine ≈302px is WORSE than separable ≈268px — the extra
    // cross-axis parameters buy the 9 training points, not generalization
    const affLoto = lotoAffine(hardwareSamples);
    expect(affLoto.meanPx).toBeGreaterThan(sep.heldOut!.meanPx);
    expect(affLoto.meanPx).toBeGreaterThan(280);
    expect(affLoto.meanPx).toBeLessThan(330);

    // every candidate's held-out mean exceeds the hardware fail band —
    // the data cannot support reliable navigation under ANY tested model
    const failBand = Math.hypot(VIEWPORT.width, VIEWPORT.height) * 0.15;
    expect(Math.hypot(VIEWPORT.width, VIEWPORT.height)).toBeGreaterThan(1690);
    expect(HARDWARE_17_3_SUMMARY.residualFailPx).toBeCloseTo(failBand, 0);
    expect(sep.heldOut!.meanPx).toBeGreaterThan(failBand);
    expect(affLoto.meanPx).toBeGreaterThan(failBand);
    expect(affLoto.maxPx).toBeGreaterThan(failBand);

    // the documented integration rule (T5): a cross-axis candidate is
    // accepted ONLY if its held-out mean is strictly better than the
    // separable model's AND its worst held-out target stays inside the
    // fail band — this candidate satisfies neither
    const worthIntegrating =
      trainMean <= sep.residualPx &&
      affLoto.meanPx < sep.heldOut!.meanPx * 0.9 &&
      affLoto.maxPx <= failBand;
    expect(worthIntegrating).toBe(false);
  });

  it("the affine candidate is unstable under a single leverage point (outlier probe)", () => {
    const withoutTl = hardwareSamples.filter((_, i) => i !== 0);
    const full = fitAffine(hardwareSamples)!;
    const trimmed = fitAffine(withoutTl)!;
    // TL is a leverage corner: removing it swings the x-slope by >1 — a
    // 6-parameter fit on 9 points is dominated by its extremes
    expect(Math.abs(full.x[0] - trimmed.x[0])).toBeGreaterThan(1);
    // and the trimmed model still fits the remaining 8 poorly — the points
    // are mutually irreconcilable under a linear cross-axis family
    const trimmedTrain =
      affineResidualsPx(withoutTl, trimmed).reduce((s, r) => s + r, 0) / withoutTl.length;
    expect(trimmedTrain).toBeGreaterThan(100);
  });
});

describe("Phase 17.4 — the real observations: stable, monotonic, cross-coupled (T3)", () => {
  it("raw outputs vary meaningfully across targets with consistent primary-axis direction", () => {
    const rxVals = HARDWARE_17_3_ROWS.map((r) => r.meanRaw[0]);
    const ryVals = HARDWARE_17_3_ROWS.map((r) => r.meanRaw[1]);
    // meaningful dynamic range — NOT an under-driven sensor
    expect(Math.max(...rxVals) - Math.min(...rxVals)).toBeGreaterThan(0.25); // 0.273
    expect(Math.max(...ryVals) - Math.min(...ryVals)).toBeGreaterThan(0.1); // 0.121

    // every row (constant target y): rx strictly decreases left→right —
    // the x-response is directional and correctly signed (higher rx = further
    // left, matching the vendored coef_x < 0 convention) in all 3 rows
    const byTargetY = new Map<number, Hardware173Row[]>();
    for (const r of HARDWARE_17_3_ROWS) {
      const list = byTargetY.get(r.targetPx[1]) ?? [];
      list.push(r);
      byTargetY.set(r.targetPx[1], list);
    }
    expect(byTargetY.size).toBe(3);
    for (const row of Array.from(byTargetY.values())) {
      row.sort((a: Hardware173Row, b: Hardware173Row) => a.targetPx[0] - b.targetPx[0]);
      for (let i = 1; i < row.length; i++) {
        expect(row[i].meanRaw[0]).toBeLessThan(row[i - 1].meanRaw[0]);
      }
    }

    // every column (constant target x): ry strictly increases top→bottom —
    // the y-response is directional and correctly signed in all 3 columns
    const byTargetX = new Map<number, Hardware173Row[]>();
    for (const r of HARDWARE_17_3_ROWS) {
      const list = byTargetX.get(r.targetPx[0]) ?? [];
      list.push(r);
      byTargetX.set(r.targetPx[0], list);
    }
    expect(byTargetX.size).toBe(3);
    for (const col of Array.from(byTargetX.values())) {
      col.sort((a: Hardware173Row, b: Hardware173Row) => a.targetPx[1] - b.targetPx[1]);
      for (let i = 1; i < col.length; i++) {
        expect(col[i].meanRaw[1]).toBeGreaterThan(col[i - 1].meanRaw[1]);
      }
    }
  });

  it("classification: association and conventions are sound — the failure is the cross-coupled response surface", () => {
    // NOT incorrect association: monotonic in both axes everywhere (test 1)
    // and stable per target (spreads ≤0.009, medians≈means — 17.3 test).
    // NOT inconsistent conventions: signs are uniform (higher rx = left,
    // higher ry = down) across all nine points.
    // NOT insufficient variation: raw spans 0.273×0.121 (test 1).
    // IS a stable but cross-coupled response: a constant-x column (x=153)
    // spreads 751px under the separable mapping while a constant-y row
    // spreads 135px — the x-axis coupling dominates by >4×.
    const left = HARDWARE_17_3_ROWS.filter((r) => r.targetPx[0] === 153);
    const xSpread = Math.max(...left.map((r) => r.mappedPx[0])) - Math.min(...left.map((r) => r.mappedPx[0]));
    const centerY = HARDWARE_17_3_ROWS.filter((r) => r.targetPx[1] === 366);
    const ySpread = Math.max(...centerY.map((r) => r.mappedPx[1])) - Math.min(...centerY.map((r) => r.mappedPx[1]));
    expect(xSpread).toBeGreaterThan(700);
    expect(ySpread).toBeGreaterThan(120);
    expect(xSpread / ySpread).toBeGreaterThan(4);
    // Systematic, not noisy: the same surfaces reproduce across runs
    // (medians≈means), so a richer mapping family COULD in principle absorb
    // the coupling — whether it generalizes is T4's question.
  });
});

describe("Phase 17.4 — every mapping candidate fails held-out validation on the real data (T4)", () => {
  it("reduced cross-term (x-coupled, T3-justified): better training, worse held-out than separable", () => {
    const sep = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    const cx = fitAxis(REDUCED_X, hardwareSamples, "x");
    const cy = fitAxis(REDUCED_Y, hardwareSamples, "y");
    expect(cx).not.toBeNull();
    expect(cy).not.toBeNull();
    const trainMean = meanOf(
      candidateResidualsPx(hardwareSamples, REDUCED_X, cx!, REDUCED_Y, cy!)
    );
    expect(trainMean).toBeLessThan(sep.residualPx); // ≈187 < ≈206
    expect(trainMean).toBeGreaterThan(175);
    expect(trainMean).toBeLessThan(200);

    const loto = lotoCandidate(REDUCED_X, REDUCED_Y, hardwareSamples);
    expect(loto.meanPx).toBeGreaterThan(sep.heldOut!.meanPx); // ≈298 > ≈268
    expect(loto.meanPx).toBeGreaterThan(280);
    expect(loto.meanPx).toBeLessThan(320);
    expect(loto.maxPx).toBeGreaterThan(FAIL_BAND_PX); // TL fold ≈669
    expect(loto.offCount).toBe(1); // held-out TL leaves the viewport
    expect(
      integrationRule(trainMean, sep.residualPx, loto, sep.heldOut!.meanPx)
    ).toBe(false);
  });

  it("x-interaction (complexity-controlled nonlinear): fits all 9 in-viewport at ~144px — still fails held-out", () => {
    const sep = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    const cx = fitAxis(INTERACT_X, hardwareSamples, "x");
    const cy = fitAxis(INTERACT_Y, hardwareSamples, "y");
    expect(cx).not.toBeNull();
    expect(cy).not.toBeNull();
    const residuals = candidateResidualsPx(
      hardwareSamples,
      INTERACT_X,
      cx!,
      INTERACT_Y,
      cy!
    );
    const trainMean = meanOf(residuals);
    // the showcase: 7 params can pull EVERY training target in-viewport at
    // ~144px — a naive training-error comparison would pick this model
    expect(trainMean).toBeGreaterThan(135);
    expect(trainMean).toBeLessThan(155);
    expect(trainMean).toBeLessThan(sep.residualPx);
    const tlPred = [
      predictAxisPx(cx!, INTERACT_X, hardwareSamples[0].raw, "width"),
      predictAxisPx(cy!, INTERACT_Y, hardwareSamples[0].raw, "height"),
    ];
    expect(tlPred[0]).toBeGreaterThanOrEqual(0); // even TL lands on-screen
    expect(tlPred[0]).toBeLessThanOrEqual(VIEWPORT.width);

    // …yet generalization does not improve: held-out mean ≈268px (not a
    // 10% win over separable), worst fold ≈513px ≫ fail band, and 2 of 9
    // held-out predictions leave the viewport.
    const loto = lotoCandidate(INTERACT_X, INTERACT_Y, hardwareSamples);
    expect(loto.meanPx).toBeGreaterThanOrEqual(sep.heldOut!.meanPx * 0.9); // no 10% win
    expect(loto.meanPx).toBeGreaterThan(240);
    expect(loto.meanPx).toBeLessThan(300);
    expect(loto.maxPx).toBeGreaterThan(FAIL_BAND_PX);
    expect(loto.offCount).toBe(2);
    expect(
      integrationRule(trainMean, sep.residualPx, loto, sep.heldOut!.meanPx)
    ).toBe(false);
  });

  it("no candidate earns integration; the production fit stays the separable family and its data fails held-out", () => {
    const sep = fitCalibration(hardwareSamples, hardwareMath, VIEWPORT);
    const sepLotoMean = sep.heldOut!.meanPx;

    const candidates: Array<{
      name: string;
      designX: Design;
      designY: Design;
    }> = [
      { name: "free-separable", designX: FREE_SEP_X, designY: FREE_SEP_Y },
      { name: "affine", designX: AFFINE_X, designY: AFFINE_Y },
      { name: "reduced-cross-term", designX: REDUCED_X, designY: REDUCED_Y },
      { name: "x-interaction", designX: INTERACT_X, designY: INTERACT_Y },
    ];
    for (const c of candidates) {
      const cx = fitAxis(c.designX, hardwareSamples, "x");
      const cy = fitAxis(c.designY, hardwareSamples, "y");
      expect(cx).not.toBeNull();
      expect(cy).not.toBeNull();
      const trainMean = meanOf(
        candidateResidualsPx(hardwareSamples, c.designX, cx!, c.designY, cy!)
      );
      const loto = lotoCandidate(c.designX, c.designY, hardwareSamples);
      // every candidate's held-out mean exceeds the fail band — the DATA
      // cannot support reliable navigation under any tested family
      expect(loto.meanPx, `${c.name} LOTO mean`).toBeGreaterThan(FAIL_BAND_PX);
      expect(loto.maxPx, `${c.name} LOTO max`).toBeGreaterThan(FAIL_BAND_PX);
      expect(
        integrationRule(trainMean, sep.residualPx, loto, sepLotoMean),
        `${c.name} integration rule`
      ).toBe(false);
    }

    // production remains the separable family (distance-coupled slopes) —
    // and even its own held-out mean is past the fail band: with this
    // recorded data, no model justifies production use.
    expect(sep.distToScreen).toBeGreaterThan(60);
    expect(sep.distToScreen).toBeLessThan(66);
    expect(sep.heldOut!.meanPx).toBeGreaterThan(FAIL_BAND_PX);
  });
});
