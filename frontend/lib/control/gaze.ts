/**
 * gaze.ts — deterministic gaze-dwell engine (Phase 3).
 *
 * PURE module: no React, no camera APIs, no fetch, no storage, no dispatch —
 * the adapter (lib/control/gazeAdapter.ts) feeds Face Landmarker frames in
 * and maps emitted intents onto the EXISTING Phase 1 pipeline
 * (makeControlEvent("gaze", "dwell", {target}) → dispatchControlEvent).
 *
 * This is coarse browser/device gaze ASSISTANCE, not medical-grade eye
 * tracking. The estimate is deterministic and bounded:
 *   1. Per eye: iris center offset relative to the eye-corner midpoint,
 *      normalized by eye width → (gx, gy) ≈ [-0.4..0.4].
 *   2. Head translation is part of the feature vector (nose tip x/y);
 *      the 4-point calibration absorbs it.
 *   3. Screen point = inverse-distance-weighted interpolation over the four
 *      calibrated corner features (session-only, never persisted).
 *
 * Dwell: a registered target must stay under the estimated point for
 * tuning.dwellMs → exactly ONE "dwell" intent → cooldown → re-arm requires
 * a no-target frame (looking away). Moving away or changing target cancels.
 *
 * Calibration: top-left → top-right → bottom-left → bottom-right, each held
 * stable for tuning.calibrationHoldMs. In-memory ONLY — no storage of any
 * calibration data (privacy contract).
 */

export interface GazePoint {
  x: number;
  y: number;
  z?: number;
}

/** Face Landmarker normalized landmark array (478 points incl. irises). */
export type FaceLandmarks = GazePoint[];

export const GAZE_LM = {
  NOSE_TIP: 1,
  LEFT_EYE_OUTER: 33,
  LEFT_EYE_INNER: 133,
  RIGHT_EYE_INNER: 362,
  RIGHT_EYE_OUTER: 263,
  LEFT_IRIS: 468,
  RIGHT_IRIS: 473,
} as const;

export type CalibrationCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export const CALIBRATION_CORNERS: CalibrationCorner[] = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
];

/** Screen corner for a calibration step, in [0..1] normalized coordinates. */
export function cornerPoint(corner: CalibrationCorner): GazePoint {
  switch (corner) {
    case "top-left":
      return { x: 0.06, y: 0.08 };
    case "top-right":
      return { x: 0.94, y: 0.08 };
    case "bottom-left":
      return { x: 0.06, y: 0.92 };
    case "bottom-right":
      return { x: 0.94, y: 0.92 };
  }
}

export interface GazeTuning {
  /** Frames below this confidence produce nothing. */
  minConfidence: number;
  /** ms the gaze must stay on ONE registered target before dwell fires. */
  dwellMs: number;
  /** Global cooldown between dwell activations (ms). */
  cooldownMs: number;
  /** ms the user must hold each calibration corner (after settling). */
  calibrationHoldMs: number;
  /** Feature-space drift above this restarts the corner hold (still moving). */
  calibrationStableDrift: number;
  /**
   * EMA factor for landmark jitter (handheld phone sway). New features are
   * folded in as `smoothed = alpha * raw + (1 - alpha) * smoothed` — low
   * alpha attenuates sway while real corner changes converge within ~4 frames.
   */
  smoothingAlpha: number;
  /**
   * Minimum iris-offset EVIDENCE toward the calibration corner (normalized by
   * eye width). The eyes must actually rotate toward the corner.
   */
  calibrationMinGazeOffset: number;
  /**
   * Minimum head-translation EVIDENCE toward the corner (nose offset from
   * frame center). Head-pointers may satisfy this instead of eye evidence.
   */
  calibrationMinHeadOffset: number;
  /** Per-eye iris offset beyond this (normalized by eye width) → low confidence. */
  maxIrisOffset: number;
  /** Horizontal (screen-space) distance beyond which the gaze "left" the target. */
  targetLeaveRadius: number;
}

export const DEFAULT_GAZE_TUNING: GazeTuning = {
  minConfidence: 0.55,
  dwellMs: 1100,
  cooldownMs: 2000,
  calibrationHoldMs: 1400,
  calibrationStableDrift: 0.06,
  smoothingAlpha: 0.25,
  calibrationMinGazeOffset: 0.12,
  calibrationMinHeadOffset: 0.12,
  maxIrisOffset: 0.5,
  targetLeaveRadius: 0.09,
};

// ---------------------------------------------------------------------------
// Feature extraction
// ---------------------------------------------------------------------------

export interface GazeFeatures {
  /** Per-eye iris offsets normalized by eye width (≈ [-0.4..0.4]). */
  gx: number;
  gy: number;
  /** Head translation proxy (nose tip, normalized frame coords). */
  hx: number;
  hy: number;
  /** Worst per-eye total iris offset — drives confidence. */
  eyeOffset: number;
}

export function dist(a: GazePoint, b: GazePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/**
 * Extract the deterministic feature vector from one face's landmarks.
 * Returns null for malformed/insufficient input (never throws, never guesses).
 */
export function extractFeatures(lm: FaceLandmarks | null | undefined): GazeFeatures | null {
  if (!lm || lm.length < 478) return null;
  const leftOuter = lm[GAZE_LM.LEFT_EYE_OUTER];
  const leftInner = lm[GAZE_LM.LEFT_EYE_INNER];
  const rightInner = lm[GAZE_LM.RIGHT_EYE_INNER];
  const rightOuter = lm[GAZE_LM.RIGHT_EYE_OUTER];
  const leftIris = lm[GAZE_LM.LEFT_IRIS];
  const rightIris = lm[GAZE_LM.RIGHT_IRIS];
  const nose = lm[GAZE_LM.NOSE_TIP];
  if (!leftOuter || !leftInner || !rightInner || !rightOuter || !leftIris || !rightIris || !nose) {
    return null;
  }
  const leftWidth = dist(leftOuter, leftInner);
  const rightWidth = dist(rightInner, rightOuter);
  if (leftWidth < 1e-6 || rightWidth < 1e-6) return null;

  const leftCenter = { x: (leftOuter.x + leftInner.x) / 2, y: (leftOuter.y + leftInner.y) / 2 };
  const rightCenter = { x: (rightInner.x + rightOuter.x) / 2, y: (rightInner.y + rightOuter.y) / 2 };
  // Vertical offset normalized by eye WIDTH too (eye height is tiny and noisy).
  const gx = ((leftIris.x - leftCenter.x) / leftWidth + (rightIris.x - rightCenter.x) / rightWidth) / 2;
  const gy = ((leftIris.y - leftCenter.y) / leftWidth + (rightIris.y - rightCenter.y) / rightWidth) / 2;
  const eyeOffset = Math.max(
    Math.hypot((leftIris.x - leftCenter.x) / leftWidth, (leftIris.y - leftCenter.y) / leftWidth),
    Math.hypot((rightIris.x - rightCenter.x) / rightWidth, (rightIris.y - rightCenter.y) / rightWidth)
  );

  return { gx, gy, hx: nose.x, hy: nose.y, eyeOffset };
}

/** Confidence that the iris readings sit inside a valid gaze range. */
export function gazeConfidence(features: GazeFeatures, tuning: GazeTuning): number {
  if (features.eyeOffset > tuning.maxIrisOffset * 1.5) return 0; // blink / lost iris
  return clamp01(1 - features.eyeOffset / (tuning.maxIrisOffset * 1.5));
}

function featureDistance(a: GazeFeatures, b: GazeFeatures): number {
  // Head translation weighted ×2 — head moves matter more than micro-saccades.
  return Math.hypot(a.gx - b.gx, a.gy - b.gy, (a.hx - b.hx) * 2, (a.hy - b.hy) * 2);
}

/**
 * Direction of each screen corner in RAW camera coordinates.
 *
 * Proven transform (not guessed): the browser front camera delivers
 * UNMIRRORED frames — like another person looking at the user — so the
 * user's left side appears on the image's RIGHT (+x), and up is −y. Looking
 * at the screen's top-left corner therefore rotates the eyes/head toward
 * (+x, −y) in raw landmark space.
 */
export function cornerDirection(corner: CalibrationCorner): { dx: 1 | -1; dy: 1 | -1 } {
  switch (corner) {
    case "top-left":
      return { dx: 1, dy: -1 };
    case "top-right":
      return { dx: -1, dy: -1 };
    case "bottom-left":
      return { dx: 1, dy: 1 };
    case "bottom-right":
      return { dx: -1, dy: 1 };
  }
}

/**
 * Genuine gaze/look EVIDENCE toward the calibration corner:
 *  - EYE evidence: the iris offsets rotated toward the corner direction, or
 *  - HEAD evidence: the nose translated into the corner's screen region
 *    (head-pointers are legitimate users).
 * Centered gaze (looking at the camera) satisfies NEITHER — calibration can
 * never advance without the user actually looking toward the corner.
 */
export function isGazeTowardCorner(
  features: GazeFeatures,
  corner: CalibrationCorner,
  tuning: GazeTuning
): boolean {
  const { dx, dy } = cornerDirection(corner);
  const eyeEvidence =
    features.gx * dx >= tuning.calibrationMinGazeOffset &&
    features.gy * dy >= tuning.calibrationMinGazeOffset;
  const headEvidence =
    (features.hx - 0.5) * dx >= tuning.calibrationMinHeadOffset &&
    (features.hy - 0.5) * dy >= tuning.calibrationMinHeadOffset;
  return eyeEvidence || headEvidence;
}

// ---------------------------------------------------------------------------
// Engine: session calibration + runtime estimation + dwell state machine
// ---------------------------------------------------------------------------

export interface GazeIntent {
  kind: "dwell";
  targetId: string;
  confidence: number;
}

export interface GazeFrameInput {
  landmarks: FaceLandmarks | null;
  /** Adapter-provided frame quality (1 when the face mesh is present). */
  score: number;
  t: number;
}

export interface CalibrationProgress {
  step: number; // 0..3
  corner: CalibrationCorner;
  progress: number; // 0..1 within the current hold
}

export interface ScreenPoint {
  x: number;
  y: number;
  confidence: number;
}

interface CalibrationSample {
  features: GazeFeatures;
  corner: GazePoint;
}

/**
 * Deterministic gaze engine. Session state only — nothing here persists.
 */
export class GazeEngine {
  readonly tuning: GazeTuning;

  private calibrating = false;
  private calibrationStep = 0;
  private calibrationHoldStart = 0;
  private calibrationSamples: CalibrationSample[] = [];
  private lastFeatures: GazeFeatures | null = null;
  private smoothedFeatures: GazeFeatures | null = null;

  private lastEmitAt = -Infinity;
  private discharged = false;
  private dwellTargetId: string | null = null;
  private dwellStart = 0;

  constructor(tuning: Partial<GazeTuning> = {}) {
    this.tuning = { ...DEFAULT_GAZE_TUNING, ...tuning };
  }

  /**
   * EMA-smoothed features: raw landmark jitter (handheld phone sway, model
   * noise) is attenuated while real gaze/head changes converge within a few
   * frames. The raw frame is folded in as
   * `smoothed = alpha * raw + (1 - alpha) * smoothed`.
   */
  private smooth(raw: GazeFeatures): GazeFeatures {
    const a = this.tuning.smoothingAlpha;
    const prev = this.smoothedFeatures;
    if (!prev) {
      this.smoothedFeatures = raw;
      return raw;
    }
    const s: GazeFeatures = {
      gx: a * raw.gx + (1 - a) * prev.gx,
      gy: a * raw.gy + (1 - a) * prev.gy,
      hx: a * raw.hx + (1 - a) * prev.hx,
      hy: a * raw.hy + (1 - a) * prev.hy,
      eyeOffset: a * raw.eyeOffset + (1 - a) * prev.eyeOffset,
    };
    this.smoothedFeatures = s;
    return s;
  }

  private clearSmoothing(): void {
    this.smoothedFeatures = null;
  }

  get isCalibrated(): boolean {
    return this.calibrationSamples.length === CALIBRATION_CORNERS.length;
  }

  get isCalibrating(): boolean {
    return this.calibrating;
  }

  /** Begin a fresh 4-point calibration (clears any previous one). */
  startCalibration(): void {
    this.calibrating = true;
    this.calibrationStep = 0;
    this.calibrationHoldStart = 0;
    this.calibrationSamples = [];
    this.lastFeatures = null;
    this.clearSmoothing();
    this.resetDwell();
  }

  cancelCalibration(): void {
    this.calibrating = false;
    this.calibrationStep = 0;
    this.calibrationHoldStart = 0;
    this.calibrationSamples = [];
    this.lastFeatures = null;
    this.clearSmoothing();
  }

  private resetDwell(): void {
    this.dwellTargetId = null;
    this.dwellStart = 0;
  }

  /**
   * Calibration mode: feed a frame; returns progress while calibrating,
   * null otherwise (including when calibration just COMPLETED). A corner is
   * recorded after its feature vector holds within calibrationStableDrift
   * for calibrationHoldMs; movement restarts the hold.
   */
  calibrate(input: GazeFrameInput): CalibrationProgress | null {
    if (!this.calibrating) return null;
    const raw = extractFeatures(input.landmarks);
    if (!raw || input.score < this.tuning.minConfidence) {
      this.calibrationHoldStart = 0; // no usable face — hold restarts
      this.lastFeatures = null;
      this.clearSmoothing();
      return { step: this.calibrationStep, corner: CALIBRATION_CORNERS[this.calibrationStep], progress: 0 };
    }
    const features = this.smooth(raw);
    // GENUINE GAZE EVIDENCE GATE: the corner hold may only run while the
    // user's gaze/head is actually directed toward the CURRENT corner.
    // Stability alone (e.g. staring at the ceiling with a still hand) must
    // never advance calibration.
    if (!isGazeTowardCorner(features, CALIBRATION_CORNERS[this.calibrationStep], this.tuning)) {
      this.calibrationHoldStart = 0; // looking elsewhere — no progress at all
      this.lastFeatures = features;
      return {
        step: this.calibrationStep,
        corner: CALIBRATION_CORNERS[this.calibrationStep],
        progress: 0,
      };
    }
    if (this.calibrationHoldStart === 0 || !this.lastFeatures) {
      this.calibrationHoldStart = input.t;
      this.lastFeatures = features;
    } else if (featureDistance(features, this.lastFeatures) > this.tuning.calibrationStableDrift) {
      // Still moving toward/around the corner — restart the hold.
      this.calibrationHoldStart = input.t;
      this.lastFeatures = features;
    }
    const held = input.t - this.calibrationHoldStart;
    const progress = Math.min(1, held / this.tuning.calibrationHoldMs);
    if (held >= this.tuning.calibrationHoldMs) {
      this.calibrationSamples.push({
        features,
        corner: cornerPoint(CALIBRATION_CORNERS[this.calibrationStep]),
      });
      this.calibrationStep += 1;
      this.calibrationHoldStart = 0;
      this.lastFeatures = null;
      if (this.calibrationStep >= CALIBRATION_CORNERS.length) {
        this.calibrating = false; // calibrated — session-only memory
        // Runtime smoothing starts FRESH: the calibration chain must not
        // bleed the last corner into the first gaze estimate.
        this.clearSmoothing();
        return null;
      }
    }
    return {
      step: this.calibrationStep,
      corner: CALIBRATION_CORNERS[this.calibrationStep],
      progress,
    };
  }

  /**
   * Runtime estimate for one frame. Returns null while uncalibrated, during
   * calibration, or when confidence is below the gate (no guessing).
   */
  estimate(input: GazeFrameInput): ScreenPoint | null {
    if (this.calibrating || !this.isCalibrated) return null;
    const raw = extractFeatures(input.landmarks);
    if (!raw || input.score < this.tuning.minConfidence) {
      this.clearSmoothing();
      return null;
    }
    const features = this.smooth(raw);
    const confidence = gazeConfidence(features, this.tuning);
    if (confidence < this.tuning.minConfidence) return null;

    // Inverse-distance-weighted interpolation over the 4 calibrated corners.
    let wx = 0;
    let wy = 0;
    let weightSum = 0;
    for (const sample of this.calibrationSamples) {
      const d = featureDistance(features, sample.features);
      const w = 1 / (Math.pow(Math.max(d, 1e-4), 2) + 1e-6);
      wx += w * sample.corner.x;
      wy += w * sample.corner.y;
      weightSum += w;
    }
    if (weightSum <= 0) return null;
    return {
      x: clamp01(wx / weightSum),
      y: clamp01(wy / weightSum),
      confidence,
    };
  }

  /**
   * Dwell state machine. The adapter resolves the gazed target id
   * ([data-pfvb-control] under the estimated point) and feeds it here each
   * frame. Exactly one "dwell" intent per cooldown window; re-arm requires a
   * no-target frame.
   */
  updateDwell(targetId: string | null, confidence: number, t: number): GazeIntent | null {
    if (confidence < this.tuning.minConfidence) {
      // Blink / lost iris: cancel (pause) the dwell without re-arming.
      this.resetDwell();
      return null;
    }
    if (targetId === null) {
      if (this.discharged) this.discharged = false; // neutral re-arm
      this.resetDwell();
      return null;
    }
    if (this.discharged) return null;
    if (targetId !== this.dwellTargetId) {
      // changing target cancels the previous dwell
      this.dwellTargetId = targetId;
      this.dwellStart = t;
      return null;
    }
    const held = t - this.dwellStart;
    if (held < this.tuning.dwellMs) return null;
    if (t - this.lastEmitAt < this.tuning.cooldownMs) return null;
    const intent: GazeIntent = { kind: "dwell", targetId, confidence };
    this.lastEmitAt = t;
    this.discharged = true; // requires a no-target frame to re-arm
    this.resetDwell();
    return intent;
  }
}
