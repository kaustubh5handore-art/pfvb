/**
 * peekrGazeAdapter.ts — Peekr-backed gaze controller (Phase 3 integration).
 *
 * Architecture (UNCHANGED contract):
 *   Peekr (camera + FaceMesh + ONNX worker + Kalman + 9-point calibration fit)
 *     → calibrated screen point (px)
 *     → registered [data-pfvb-control] target (existing registry)
 *     → GazeEngine.updateDwell (existing dwell/cooldown/re-arm — gaze.ts)
 *     → makeControlEvent("gaze", "dwell", {target})
 *     → dispatchControlEvent (existing gateway/safety)
 *     → existing Dora action seam.
 *
 * Peekr owns: webcam acquisition (facingMode user), MediaPipe FaceMesh, the
 * ONNX gaze model (worker inference), Kalman smoothing, and the 9-point
 * calibration MATH (calculateCoefficients/moveCalibratedDot). PFVB owns:
 * camera ownership gating, target resolution, dwell/cooldown/re-arm,
 * safety, dispatch, UI.
 *
 * Camera: Peekr's initEyeTracking performs its own getUserMedia on the video
 * element PFVB passes in — PFVB acquires the ownership claim FIRST (refusing
 * while PathFinder/Gesture hold the camera) and releases it by stopping the
 * very stream Peekr attached to that element.
 *
 * Privacy: all inference is local (FaceMesh wasm + ONNX wasm, no server);
 * no frames, landmarks, or gaze points are stored — only the fitted
 * calibration parameters live in memory for the session.
 *
 * Phase 17 (audio-first guidance): the adapter emits STRUCTURED, evidence-
 * gated GuidanceEvents (camera started, face positioning from the vendored
 * pipeline's bbox, per-point calibration in real target order, honest fit
 * verdicts, dwell outcomes, pause/stop/camera-lost) via the optional
 * `onGuidance` seam. Localization, phrasing, dedupe/cooldowns and speech
 * belong to the caller's guidance engine (gazeVoiceGuidance.ts) — this
 * module never speaks and never localizes. Absent onGuidance → zero
 * guidance work; existing status sequences stay byte-identical.
 */

import {
  GazeEngine,
  type GazeIntent,
  type GazeTuning,
} from "./gaze";
import { dispatchControlEvent } from "./dispatch";
import { getControlTarget } from "./targets";
import {
  acquireCameraOwnership,
  getCameraOwner,
  releaseCameraOwnership,
} from "./cameraOwnership";
import {
  makeControlEvent,
  type ControlEvent,
} from "./types";
import {
  disableRemoteModality,
  enableRemoteModality,
} from "./dispatch";
import { activateDomControlTarget } from "./domTargets";
import {
  createFacePositionEvaluator,
  type FaceBox,
  type FaceCondition,
  type FacePositionEvaluator,
} from "./facePositioning";
import type { GuidanceEvent } from "./gazeVoiceGuidance";
import { BlinkDetector, type BlinkClickEvent } from "./blinkDetector";

const FACE_MESH_SCRIPT_URL =
  process.env.NEXT_PUBLIC_FACE_MESH_SCRIPT_URL ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/face_mesh.js";

/** Peekr's 9-point calibration geometry (identical values to our grid). */
export const PEEKR_CALIBRATION_TARGETS = [
  { name: "top-left", x: 0.1, y: 0.1 },
  { name: "top-center", x: 0.5, y: 0.1 },
  { name: "top-right", x: 0.9, y: 0.1 },
  { name: "center-left", x: 0.1, y: 0.5 },
  { name: "center", x: 0.5, y: 0.5 },
  { name: "center-right", x: 0.9, y: 0.5 },
  { name: "bottom-left", x: 0.1, y: 0.9 },
  { name: "bottom-center", x: 0.5, y: 0.9 },
  { name: "bottom-right", x: 0.9, y: 0.9 },
] as const;

/**
 * Phase 17.5/T2: the INDEPENDENT held-out validation positions — verbatim
 * upstream Peekr's own `validationPoints` (node_modules/peekr/src/index.js,
 * commit d3ea61e: (0.3,0.3) (0.7,0.3) (0.3,0.7) (0.7,0.7)), which that
 * implementation holds OUT of the 9-point fit for measurement. None of
 * these positions is one of PEEKR_CALIBRATION_TARGETS (fitting set), and
 * they must NEVER be added to the calibration fitting dataset — the whole
 * point is generalization evidence on positions the fit never saw. Same
 * viewport-fraction coordinate system as every other target (white target,
 * mapped gaze, hit-testing, residuals).
 */
export const PEEKR_INDEPENDENT_VALIDATION_TARGETS = [
  { name: "independent-top-left", x: 0.3, y: 0.3 },
  { name: "independent-top-right", x: 0.7, y: 0.3 },
  { name: "independent-bottom-left", x: 0.3, y: 0.7 },
  { name: "independent-bottom-right", x: 0.7, y: 0.7 },
] as const;

/**
 * Phase 18/T3: EXPERIMENTAL higher-density fitting grid — a 4×4 layout at
 * normalized coordinates X, Y ∈ {0.12, 0.38, 0.62, 0.88}. Opt-in ONLY via
 * `slowCalibration.experimentalDenseGrid`; the production flow stays on
 * PEEKR_CALIBRATION_TARGETS until this candidate earns acceptance through
 * the independent held-out protocol (T6: never an automatic replacement).
 * NONE of these positions is one of PEEKR_CALIBRATION_TARGETS (0.1/0.5/0.9)
 * or of PEEKR_INDEPENDENT_VALIDATION_TARGETS (0.3/0.7) — the held-out set
 * stays outside EVERY fitting grid (no leakage in either direction). Same
 * viewport-fraction coordinate system as every other target. Names are
 * screen sectors so the voice guidance speaks a truthful direction.
 */
export const PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS = [
  { name: "dense-top-far-left", x: 0.12, y: 0.12 },
  { name: "dense-top-mid-left", x: 0.38, y: 0.12 },
  { name: "dense-top-mid-right", x: 0.62, y: 0.12 },
  { name: "dense-top-far-right", x: 0.88, y: 0.12 },
  { name: "dense-upper-far-left", x: 0.12, y: 0.38 },
  { name: "dense-upper-mid-left", x: 0.38, y: 0.38 },
  { name: "dense-upper-mid-right", x: 0.62, y: 0.38 },
  { name: "dense-upper-far-right", x: 0.88, y: 0.38 },
  { name: "dense-lower-far-left", x: 0.12, y: 0.62 },
  { name: "dense-lower-mid-left", x: 0.38, y: 0.62 },
  { name: "dense-lower-mid-right", x: 0.62, y: 0.62 },
  { name: "dense-lower-far-right", x: 0.88, y: 0.62 },
  { name: "dense-bottom-far-left", x: 0.12, y: 0.88 },
  { name: "dense-bottom-mid-left", x: 0.38, y: 0.88 },
  { name: "dense-bottom-mid-right", x: 0.62, y: 0.88 },
  { name: "dense-bottom-far-right", x: 0.88, y: 0.88 },
] as const;

const SAMPLES_PER_POINT = 30;
const INIT_TIMEOUT_MS = 30000;
const STALE_GAZE_MS = 600;
/** Phase 11 (T5): the camera picture can freeze while the track stays live.
 *  Peekr's rAF pump (eyetracking.js) then re-sends the SAME decoded frame and
 *  the worker keeps emitting identical gaze output — repetition is not
 *  evidence of looking. Past this long with no advancing media clock, gaze
 *  frames are dropped: no watchdog refresh, no calibration samples, and the
 *  dwell is cancelled, so a frozen picture can never complete a selection and
 *  the existing 600ms stale-gaze watchdog fires honestly. ~7 missed frames at
 *  30fps — short enough that a real freeze is caught well before dwell (1100ms). */
const FROZEN_GAZE_FRAME_MS = 250;
/** rVFC pair — some TS lib versions lack these declarations. */
type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};
/**
 * Phase 9: a fitted calibration whose mean per-corner residual exceeds this
 * fraction of the viewport diagonal is flagged with an honest advisory —
 * the session may still work, but selections are likely to miss. Advisory
 * only: it never gates activation (gaze stays usable).
 */
const RESIDUAL_WARN_RATIO = 0.05;
/**
 * Phase 16.2: a fit whose mean residual exceeds this fraction of the
 * viewport diagonal (or is non-finite) is UNUSABLE: the mapping cannot even
 * distinguish the 0.4-spaced calibration grid, so it could never reliably
 * aim at a panel control. Calibration then fails honestly ("invalid") with
 * a recovery instruction — Gaze Control never claims ON over a mapping that
 * demonstrably cannot select. 0.15 diag ≈ 15% of the window.
 */
const RESIDUAL_FAIL_RATIO = 0.15;
/**
 * Phase 16.2: after each calibration target advances, raw samples for the
 * NEXT target are rejected while the user's head/gaze is still moving
 * toward it (upstream Peekr's 1s `calibrationDotReady` settle window).
 * Transition frames are the first samples of the new point's dataset —
 * without the window they contaminate every point's average and skew the
 * fit. Production default 1000ms; test drivers may pass 0 (their synthetic
 * frames contain no transition period).
 */
const CALIBRATION_SETTLE_MS_DEFAULT = 1000;
/** Phase 16.2/T6: minimum spacing between gazePoint diagnostic emissions (30ms ≈ 33Hz for responsive continuous cursor movement). */
const GAZE_POINT_EMIT_MS = 30;

/** Honest, accessible message when the camera track dies mid-run (Phase 8). */
const CAMERA_LOST_MESSAGE =
  "Camera stopped unexpectedly. Gaze Control is off — check the camera, then start it again.";

export type PeekrGazeState =
  | "off"
  | "starting"
  | "calibrating"
  | "running"
  /** Phase 16.2: calibration finished but the fitted mapping is unusable
   *  (residual over RESIDUAL_FAIL_RATIO, or non-finite). No gaze, no dwell,
   *  no ON — the message carries the recovery instruction (Recalibrate). */
  | "invalid"
  | "paused"
  | "error";

/**
 * Phase 17.1/T2-T5: slow, audio-first calibration pacing. Present → the
 * adapter runs the deliberate flow (face-positioning stage, speech-paced
 * points, provisional cursor, validation pass). Absent (default) → the
 * pre-17.1 behaviour is preserved byte-for-byte (existing tests, existing
 * fast flow). All values are engineering defaults, not accuracy claims.
 */
export interface SlowCalibrationOptions {
  /** Gate calibration start on a continuous face-ready period (default: true). */
  faceStage?: boolean;
  /** Continuous face-ready duration before targets start (default 1000ms: ~0.8-1.2s range). */
  faceStableMs?: number;
  /** No face signal at all within this window → proceed with the generic
   *  instruction only (no directional claims; positioning unreliable).
   *  Default 8000ms. Face signals PRESENT but never ready → keep guiding
   *  (targets never start until genuinely ready). */
  faceSignalTimeoutMs?: number;
  /** User reaction delay after an instruction completes (default 1500ms). */
  reactionMs?: number;
  /** Minimum time the white target stays visible after its instruction
   *  completes, even if enough samples arrived sooner (default 3500ms). */
  minDisplayMs?: number;
  /** Max wait for a speech-completion signal before proceeding anyway
   *  (TTS unavailable/dropped — never wait forever; default 8000ms). */
  speechTimeoutMs?: number;
  /** Repeat a helpful nudge while a point collects too slowly (default 12000ms). */
  nudgeAfterMs?: number;
  /** Show a provisional black cursor once ≥4 points can support a
   *  mathematically defensible partial fit (default: true). */
  provisionalCursor?: boolean;
  /** Post-fit validation pass over the same 9 targets (default: true). */
  validation?: {
    enabled?: boolean;
    /** Per-point alignment radius as a fraction of the viewport diagonal
     *  (default 0.08 ≈ 135px on a typical laptop). */
    radiusRatio?: number;
    /** Consecutive on-target mapped samples required (default 8). */
    hitsRequired?: number;
    /** The hit streak must also span this long (default 800ms). */
    minHoldMs?: number;
    /** Per-attempt wall time before a validation point fails (default 12000ms). */
    pointTimeoutMs?: number;
    /** Retries per validation point before the whole calibration fails (default 1). */
    maxRetriesPerPoint?: number;
  };
  /** Phase 17.5/T3+T4: independent four-point held-out validation after
   *  the fit-quality checks AND the calibration-position verification
   *  pass. Runs over PEEKR_INDEPENDENT_VALIDATION_TARGETS (never in the
   *  fit) with the SAME resolved `validation` limits (radius, hits, hold,
   *  timeout, retries — never lowered); only a full pass enables gaze.
   *  Default: enabled (when `validation` is enabled). `enabled: false`
   *  restores the 17.4-era behavior (verification-only). */
  independentValidation?: {
    enabled?: boolean;
  };
  /** Phase 18/T3: EXPERIMENTAL higher-density fitting grid — collection and
   *  verification walk PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS (16 points)
   *  instead of the production nine. The independent held-out pass is
   *  UNCHANGED (same four positions, same limits). Default false — the
   *  production nine-point flow is never altered by this flag's absence.
   *  Experimental candidacy only: it replaces production defaults solely
   *  after independent evidence earns acceptance (T6). */
  experimentalDenseGrid?: boolean;
}

/**
 * Phase 16.3/T3: one calibration target's session-local numeric summary —
 * the evidence needed to classify a failed real calibration (model not
 * varying vs fit wrong vs coordinate inconsistency). Values are REAL
 * measurements (accepted samples, actual raw outputs, the real mapping's
 * prediction); they are NEVER labeled model confidence or accuracy. Absent
 * values stay absent (`null`) — never replaced with zero. Raw sample
 * sequences are discarded once a point's summary is computed.
 */
export interface PeekrCalibrationPointDiagnostic {
  /** 0-based target index (PEEKR_CALIBRATION_TARGETS order). */
  index: number;
  name: string;
  /** Target position in viewport fractions (the registered geometry). */
  target: { x: number; y: number };
  /** Target position in viewport px, captured when the point completed. */
  targetViewportPx: { x: number; y: number };
  /** Samples that fed this point's mean (the fit input). */
  acceptedSamples: number;
  /** Exact raw vector passed to the fit (arithmetic mean of the raws). */
  meanRaw: { x: number; y: number };
  /** Robust view of the raw outputs (median — outlier-resistant). */
  medianRaw: { x: number; y: number };
  /** Robust spread of the raw outputs (median absolute deviation). */
  madRaw: { x: number; y: number };
  /** Real mapping of meanRaw in viewport px — null while no fit exists. */
  mappedViewportPx: { x: number; y: number } | null;
  /** Distance from targetViewportPx to mappedViewportPx — null when unmapped. */
  residualPx: number | null;
}

/**
 * Phase 16.3/T3: the per-session calibration evidence bundle (opt-in via
 * collectCalibrationDiagnostics). Session-local only: cleared on start,
 * recalibrate and stop; never persisted or transmitted. `rejected: true`
 * means the fit was discarded as unusable (the runtime never applies it) —
 * the per-point predictions are STILL recorded: they are exactly the
 * evidence that distinguishes a model-response failure from a fit or
 * coordinate failure.
 */
export interface PeekrCalibrationDiagnostics {
  points: PeekrCalibrationPointDiagnostic[];
  /** Fitted parameters (null until a fit has run this session). */
  fit: {
    distToScreen: number;
    xIntercept: number;
    yIntercept: number;
    /** Mean residual across the 9 points (viewport px) — null if non-finite. */
    meanResidualPx: number | null;
    /** Phase 17.3: leave-one-target-out held-out residual summary (viewport
     *  px) — a HELD-OUT DIAGNOSTIC of the calibration DATA (each target
     *  predicted from a fit on the others), NOT runtime validation and NOT
     *  independent validation — runtime independent validation is the
     *  separate `independentValidated`/`independentValidation` fields
     *  (Phase 17.5); absent in legacy bundles predating the field. */
    heldOut?: { meanPx: number; maxPx: number } | null;
    modelType?: "separable" | "affine";
    gains?: { x: number; y: number };
    crossAxis?: { xFromY: number; yFromX: number };
    conditioning?: "well-conditioned" | "ill-conditioned" | "degenerate";
    conditionNumber?: number;
    outOfViewportCount?: number;
  } | null;
  /** null = no fit attempted; true = discarded as unusable; false = accepted. */
  rejected: boolean | null;
  rejectionReason?: string | null;
  /** Phase 17.2: alignment-verification outcome — null = not verified
   *  (fit pending/rejected, or the legacy flow that never verifies),
   *  true = every validation target genuinely verified against the screen,
   *  false = verification failed. An "accepted" fit is NEVER a verified
   *  calibration; the panel shows both facts separately.
   *  Phase 17.4/17.5: verified means verified AT THE CALIBRATION
   *  POSITIONS (the nine fit targets re-checked). Genuine held-out
   *  generalization evidence is the separate `independentValidated`
   *  field — only a pass there (with `validated: true`) enables gaze. */
  validated: boolean | null;
  /** Phase 17.5/T4: independent held-out validation outcome — absent/ null
   *  = not run (legacy/verification-only flows, or still pending), true =
   *  all four held-out positions passed the alignment criteria under the
   *  ACCEPTED fit (no refit), false = at least one held-out position
   *  failed. Only `validated: true` AND `independentValidated: true`
   *  may reach the running state. */
  independentValidated?: boolean | null;
  /** Phase 17.5/T6: per-held-out-point evidence (expected target, last
   *  measured mapped position, actual residual where data exists).
   *  Absent until the independent pass has produced evidence. */
  independentValidation?: {
    points: IndependentValidationPointDiagnostic[];
  } | null;
  /** Calibration-phase rejection counters snapshotted when this bundle was built. */
  rejectedDuringCalibration: {
    settling: number;
    staleFrame: number;
    invalidCoord: number;
  };
}

/**
 * Phase 17.5/T6: one independent held-out target's session-local numeric
 * summary — the evidence that the ACCEPTED mapping generalizes (or does
 * not) to positions the fit never saw. Values are REAL measurements;
 * absent values stay null. Synthetic test mappings are labeled synthetic
 * and are never accuracy evidence.
 */
export interface IndependentValidationPointDiagnostic {
  /** 0-based target index (PEEKR_INDEPENDENT_VALIDATION_TARGETS order). */
  index: number;
  name: string;
  /** Target position in viewport fractions (the registered geometry). */
  target: { x: number; y: number };
  /** Target position in viewport px, captured when the attempt concluded. */
  targetViewportPx: { x: number; y: number };
  /** Last accepted mapped gaze position for this attempt (viewport px). */
  measuredViewportPx: { x: number; y: number } | null;
  /** Actual residual of that last measurement (viewport px) — null when
   *  no fresh in-viewport measurement ever arrived. */
  residualPx: number | null;
  /** Did this held-out target meet the alignment criteria? */
  passed: boolean;
}

export interface PeekrGazeStatus {
  state: PeekrGazeState;
  message?: string;
  /** Calibration progress while calibrating (step 0..8, progress 0..1 of the
   *  CURRENT point's accepted samples). `phase` distinguishes the settle
   *  window from active collection (absent = unknown/legacy).
   *  `stage` (Phase 17.1) distinguishes the face-positioning prerequisite,
   *  target collection, the fit, and the validation pass. */
  calibration?: {
    step: number;
    corner: string;
    progress: number;
    phase?: "settling" | "collecting";
    stage?: "positioning" | "collecting" | "fitting" | "validating" | "independent-validating";
    setupStep?: number;
    setupStepLabel?: string;
    /** Phase 17.1/T5: validation progress for the current validation target
     *  (consecutive on-target hits so far / required). */
    validationHits?: number;
    validationHitsRequired?: number;
    /** Phase 18/T3: the ACTIVE fitting-grid length (9 production / 16
     *  experimental dense) — speech and the panel read this so "N of …"
     *  is always the truth. Absent = legacy/unknown (consumers fall back
     *  to the production nine). */
    fitGridTotal?: number;
  };
  /** Last resolved registered target id (changes only — never per-frame). */
  target?: string | null;
  /** Phase 16: what happened to the last completed dwell (never silent). */
  lastEvent?: string;
  /** Phase 16.1: stage counters — present only when the controller was
   *  created with collectDiagnostics (opt-in; counts only, never content). */
  diagnostics?: PeekrGazeDiagnostics;
  pipeline?: PeekrPipelineDiagnostics;
  /**
   * Phase 16.2/T6: the mapped gaze position (viewport fractions, PRE-clamp,
   * from the real calibration mapping — never invented or smoothed).
   * Present only while running with emitGazePoint, on fresh valid frames;
   * `null` means the pipeline stopped delivering (stale/invalid/cleared).
   * `outOfViewport` marks a mapped point outside the window (uncensored).
   * This is a LOCAL diagnostic of where the tracker currently maps the
   * gaze — it is NOT an accuracy measurement.
   * Phase 17.1/T4: while CALIBRATING a `provisional: true` point may appear
   * once ≥4 completed points support a defensible partial fit — it is a
   * bootstrap estimate from the SAME real mapping math, never labeled
   * calibrated/accurate, and disappears the moment the partial fit is not
   * finite/usable or the samples stop being fresh.
   */
  gazePoint?: {
    x: number;
    y: number;
    outOfViewport: boolean;
    provisional?: boolean;
  } | null;
  /**
   * Phase 16.3/T3: per-target calibration evidence (opt-in via
   * collectCalibrationDiagnostics). Session-local numeric summaries only —
   * cleared on start/recalibrate/stop, never persisted or transmitted.
   */
  calibrationDiagnostics?: PeekrCalibrationDiagnostics;
}

/**
 * Phase 16.1: privacy-safe stage counters for the gaze pipeline — COUNTS
 * ONLY (no frames, landmarks, coordinates, or identity are ever retained).
 * They make the first dead pipeline boundary visible in a retest: a stuck
 * "1 of 9, 0%" with framesReceived=0 proves results never reached onGaze
 * (worker/transport fault — the frozen-calibration root cause); frames>0
 * with samplesAccepted=0 points at the freshness gate or coordinate
 * validity instead.
 */
export interface PeekrGazeDiagnostics {
  /** Worker results delivered to onGaze (post-settle, generation-current). */
  framesReceived: number;
  /** Calibration samples accepted (fresh frame + finite cpuData). */
  samplesAccepted: number;
  /** Deliveries dropped by the frame-freshness gate (frozen picture). */
  droppedStaleFrame: number;
  /** Frames dropped for missing/non-finite coordinates (any stage). */
  droppedInvalidCoord: number;
  /** Phase 16.2: fresh frames dropped while the user is still moving toward
   *  the next calibration target (settle window — transition contamination). */
  droppedSettle: number;
}

export interface PeekrPipelineDiagnostics {
  cameraActive: boolean;
  cameraFramesReceived?: number;
  faceMeshFrames: number;
  faceDetectedFrames: number;
  faceCondition: string;
  faceStabilityMs: number;
  confidence: number;
  faceDetected?: boolean;
  eyeLandmarksDetected?: boolean;
  inferenceRequests?: number;
  inferenceResponses?: number;
  inferenceSuccesses?: number;
  inferenceErrors?: number;
  validGazeOutputs?: number;
  invalidGazeOutputs?: number;
  gazeCallbacksEmitted?: number;
  cursorUpdatesCount?: number;
  blinkEventsCount?: number;
  blinkClicksCount?: number;
  rejectedNaturalBlinksCount?: number;
  targetStepTimeMs?: number;
  gazeCoordsProduced?: boolean;
  calibratedCoordsProduced?: boolean;
  cursorRendered?: boolean;
  cursorMovementUpdated?: boolean;
  workerError?: string;
}

interface PeekrCoreLike {
  initEyeTracking: (config: {
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    leftEyeCanvas: HTMLCanvasElement;
    rightEyeCanvas: HTMLCanvasElement;
    onReady: () => void;
    onGaze: (gaze: any) => void;
    /** Phase 8: prompt camera-failure propagation (optional in older cores). */
    onError?: (err: unknown) => void;
    /** Phase 12/T5: the stream THIS init acquired (optional; enables exact
     *  stop/restart attribution — see streamsByRun). */
    onStream?: (stream: MediaStream) => void;
    /** Phase 17: normalized selfie-mode face bbox, or null when no face
     *  (optional; feeds the local audio-first positioning evaluator). */
    onFace?: (box: FaceBox | null) => void;
    /** Pipeline diagnostics callback for frame tracking. */
    onDiagnostic?: (diag: { kind: string; count?: number; error?: string }) => void;
  }) => void;
  runEyeTracking: () => void;
  stopEyeTracking: () => void;
  applyFilter: (x: number, y: number) => [number, number];
}

interface PeekrCalibrationMathLike {
  calculateCoefficients: (distToScreen: number) => { coef_x: number; coef_y: number };
  moveCalibratedDot: (
    rawX: number,
    rawY: number,
    distToScreen: number,
    xIntercept: number,
    yIntercept: number,
    affine?: {
      weightsX: [number, number, number];
      weightsY: [number, number, number];
    }
  ) => number[];
}

export interface PeekrIntentDeps {
  getFocusedGazeTargetId: (point: { x: number; y: number }) => string | null;
  dispatch: (event: ControlEvent) => { status?: string; reason?: string } | null | void;
  /** Phase 16: native activation of a whitelisted DOM control (optional —
   *  omitted → the pre-Phase-16 no-target behaviour is kept). */
  activateDomTarget?: (id: string) => { activated: boolean; label?: string; reason?: string };
}

export interface PeekrIntentOutcome {
  type: "dwell" | null;
  action: "dispatched" | "no-target" | "ignored";
  reason: string;
  /** Phase 16: the gateway's own status/reason when a dispatch happened. */
  dispatchStatus?: string;
  dispatchReason?: string;
}

/**
 * Maps one dwell intent onto the existing control pipeline (same contract as
 * gazeAdapter.handleGazeIntent): unregistered/absent target → Phase 16 fall
 * back to natively activating the whitelisted DOM control under the dwell
 * (same path as a mouse click); with neither → honest no-op; registered
 * target → makeControlEvent("gaze","dwell") → dispatch gateway, with the
 * gateway's own status/reason surfaced in the outcome.
 */
export function handlePeekrDwellIntent(
  intent: GazeIntent,
  deps: PeekrIntentDeps
): PeekrIntentOutcome {
  if (!intent.targetId || !getControlTarget(intent.targetId)) {
    if (intent.targetId && deps.activateDomTarget) {
      const activation = deps.activateDomTarget(intent.targetId);
      if (activation.activated) {
        return {
          type: "dwell",
          action: "dispatched",
          reason: `dwell activated native control (${activation.label ?? intent.targetId})`,
          dispatchStatus: "executed",
          dispatchReason: "native DOM activation (same path as a mouse click)",
        };
      }
      return {
        type: "dwell",
        action: "no-target",
        reason: `dwell on "${intent.targetId}" — ${activation.reason ?? "not activatable"}`,
      };
    }
    return {
      type: "dwell",
      action: "no-target",
      reason: "dwell on unregistered/absent target — no action (never guessed)",
    };
  }
  const event = makeControlEvent("gaze", "dwell", {
    target: { id: intent.targetId },
    confidence: intent.confidence,
  });
  const result = deps.dispatch(event);
  return {
    type: "dwell",
    action: "dispatched",
    reason: "dispatched via gateway",
    ...(result && typeof result === "object" && "status" in result
      ? { dispatchStatus: result.status ?? undefined, dispatchReason: result.reason ?? undefined }
      : {}),
  };
}

// ---------------------------------------------------------------------------

export interface PeekrGazeControllerOptions {
  /** The panel's preview video element (Peekr attaches its stream here). */
  video: HTMLVideoElement;
  onStatus: (status: PeekrGazeStatus) => void;
  /** Settings gate — must read the persisted store; false → never start. */
  getEnabled: () => boolean;
  /** Test seams (default: real CDN FaceMesh script + real vendored Peekr). */
  loadFaceMeshScript?: () => Promise<void>;
  peekrCore?: PeekrCoreLike;
  peekrCalibration?: PeekrCalibrationMathLike;
  getFocusedGazeTargetId?: (point: { x: number; y: number }) => string | null;
  dwellEngine?: GazeEngine;
  tuning?: Partial<GazeTuning>;
  /** Phase 16.1: opt-in stage diagnostics — emits a throttled status carrying
   *  PeekrGazeDiagnostics while calibrating/running (default: off, so
   *  existing status sequences are byte-identical). */
  collectDiagnostics?: boolean;
  /** Phase 16.2: settle window after each calibration target advances
   *  (default 1000ms, upstream Peekr parity). Test drivers that emit
   *  synthetic frames with no transition period pass 0. */
  calibrationSettleMs?: number;
  /** Phase 16.2/T6: include the mapped gazePoint (viewport fractions) in
   *  running-path statuses (default: off — existing status sequences stay
   *  byte-identical). Local diagnostic only; never an accuracy claim. */
  emitGazePoint?: boolean;
  /** Phase 16.3/T3: include the per-target calibration evidence bundle in
   *  calibration/fit statuses (default: off — existing status sequences stay
   *  byte-identical). Session-local numeric summaries only; cleared on
   *  start/recalibrate/stop; never persisted or transmitted. */
  collectCalibrationDiagnostics?: boolean;
  /** Phase 17: structured voice-guidance events at real state transitions
   *  (camera started, face positioning, per-point calibration, fit verdict,
   *  dwell outcomes, pause/stop/camera-lost). The adapter emits evidence-
   *  gated events ONLY — localization, phrasing, dedupe and speech live in
   *  the caller's guidance engine. Absent → no guidance work at all.
   *  Phase 17.1: `onSpoken` (optional) is forwarded for speech-paced events
   *  (point instructions etc.) — invoke it when the utterance finishes OR
   *  immediately when it can never speak; the adapter always pairs it with
   *  its own timeout and never blocks on it. */
  onGuidance?: (event: GuidanceEvent, onSpoken?: () => void) => void;
  /** Phase 17.1/T2-T5: slow audio-first calibration flow (face-positioning
   *  stage, speech-paced white targets, provisional black cursor, post-fit
   *  validation pass). Absent → the fast legacy flow, byte-identical. */
  slowCalibration?: SlowCalibrationOptions;
}

export interface PeekrGazeController {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  recalibrate: () => void;
  isRunning: () => boolean;
  /** Phase 16.1: a snapshot of the pipeline stage counters (always counted;
   *  independent of the collectDiagnostics status emissions). */
  getDiagnostics: () => PeekrGazeDiagnostics;
}

export interface FitParams {
  distToScreen: number;
  xIntercept: number;
  yIntercept: number;
  /**
   * Phase 9: mean per-corner calibration residual (px) of the chosen fit —
   * a REAL, session-level quality signal (how far the linear mapping landed
   * from the 9 calibration targets). It is NOT a per-frame gaze confidence:
   * it cannot say whether any individual prediction is reliable. Used only
   * for an honest advisory after calibration; never gates activation.
   */
  residualPx: number;
  /**
   * Phase 17.3/T4: leave-one-target-out held-out residual summary of the
   * separable model (viewport px) — each target predicted from a REFIT on
   * the other samples. A HELD-OUT DIAGNOSTIC of the calibration DATA
   * itself (distinct from `validated`'s runtime check on the calibration
   * positions, and distinct from genuinely independent validation on
   * never-fitted positions, which remains ABSENT — Phase 17.4/T5): real
   * hardware evidence showed a 205px training mean hiding a ~268px
   * held-out mean (both past the fail band), so a training residual alone
   * cannot say whether the 9 points support reliable navigation.
   * Session-local diagnostic: never gates activation or acceptance; null
   * when too few samples (<4) to hold one out, or when any fold is
   * non-finite.
   */
  heldOut: { meanPx: number; maxPx: number } | null;
  modelType: "separable" | "affine";
  affine?: {
    weightsX: [number, number, number];
    weightsY: [number, number, number];
  };
  gains?: { x: number; y: number };
  crossAxis?: { xFromY: number; yFromX: number };
  conditioning?: "well-conditioned" | "ill-conditioned" | "degenerate";
  conditionNumber?: number;
  outOfViewportCount?: number;
}

interface CornerSample {
  raw: [number, number];
  target: { x: number; y: number };
}

/**
 * Phase 16.2 (D-A): converts a mapped point from Peekr's SCREEN basis
 * (vendored moveCalibratedDot multiplies by screen.width/height) into the
 * VIEWPORT basis the rest of PFVB uses (calibration targets are viewport
 * fractions; hit-testing, dwell and the panel all live on innerWidth/
 * innerHeight). On any real windowed browser screen ≠ viewport (window
 * chrome, scrollbars, zoom, DevTools) — without this conversion every
 * mapped point is systematically stretched toward bottom-right and gaze
 * can never land on a registered control.
 *
 * When the screen reports no size (jsdom, test fakes that already emit
 * viewport px) the point passes through unchanged.
 */
export function screenPxToViewportPx(
  px: readonly number[],
  viewport: { width: number; height: number }
): [number, number] {
  const sw = typeof screen !== "undefined" ? Number(screen.width) : 0;
  const sh = typeof screen !== "undefined" ? Number(screen.height) : 0;
  return [
    sw > 0 ? px[0] * (viewport.width / sw) : px[0],
    sh > 0 ? px[1] * (viewport.height / sh) : px[1],
  ];
}

/**
 * Predicts mapped viewport coordinates (px) from raw gaze coords using the chosen
 * calibration fit (separable or affine) through the real moveCalibratedDot mapping.
 */
export function predictMappedViewportPx(
  raw: readonly [number, number],
  f: FitParams,
  calMath: PeekrCalibrationMathLike,
  viewport: { width: number; height: number }
): [number, number] {
  const px = calMath.moveCalibratedDot(
    raw[0],
    raw[1],
    f.distToScreen,
    f.xIntercept,
    f.yIntercept,
    f.affine
  );
  return screenPxToViewportPx(px ?? [], viewport);
}

function solve3x3(A: number[][], b: number[]): [number, number, number] | null {
  const M: number[][] = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];
  for (let c = 0; c < 3; c++) {
    let mr = c;
    let mv = Math.abs(M[c][c]);
    for (let r = c + 1; r < 3; r++) {
      const v = Math.abs(M[r][c]);
      if (v > mv) {
        mv = v;
        mr = r;
      }
    }
    if (mv < 1e-12) return null;
    if (mr !== c) {
      const t = M[c];
      M[c] = M[mr];
      M[mr] = t;
    }
    const pivot = M[c][c];
    for (let r = c + 1; r < 3; r++) {
      const f = M[r][c] / pivot;
      for (let j = c; j <= 3; j++) {
        M[r][j] -= f * M[c][j];
      }
    }
  }
  const x: [number, number, number] = [0, 0, 0];
  for (let i = 2; i >= 0; i--) {
    let sum = M[i][3];
    for (let j = i + 1; j < 3; j++) {
      sum -= M[i][j] * x[j];
    }
    if (Math.abs(M[i][i]) < 1e-12) return null;
    x[i] = sum / M[i][i];
  }
  return x;
}

function estimateConditionNumber3x3(A: number[][]): { condNum: number; conditioning: "well-conditioned" | "ill-conditioned" | "degenerate" } {
  const norm1 = Math.max(
    Math.abs(A[0][0]) + Math.abs(A[1][0]) + Math.abs(A[2][0]),
    Math.abs(A[0][1]) + Math.abs(A[1][1]) + Math.abs(A[2][1]),
    Math.abs(A[0][2]) + Math.abs(A[1][2]) + Math.abs(A[2][2])
  );
  const det =
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);

  if (Math.abs(det) < 1e-12 || !Number.isFinite(det)) {
    return { condNum: Infinity, conditioning: "degenerate" };
  }

  const C00 = A[1][1] * A[2][2] - A[1][2] * A[2][1];
  const C01 = -(A[1][0] * A[2][2] - A[1][2] * A[2][0]);
  const C02 = A[1][0] * A[2][1] - A[1][1] * A[2][0];
  const C10 = -(A[0][1] * A[2][2] - A[0][2] * A[2][1]);
  const C11 = A[0][0] * A[2][2] - A[0][2] * A[2][0];
  const C12 = -(A[0][0] * A[2][1] - A[0][1] * A[2][0]);
  const C20 = A[0][1] * A[1][2] - A[0][2] * A[1][1];
  const C21 = -(A[0][0] * A[1][2] - A[0][2] * A[1][0]);
  const C22 = A[0][0] * A[1][1] - A[0][1] * A[1][0];

  const invNorm1 =
    (1 / Math.abs(det)) *
    Math.max(
      Math.abs(C00) + Math.abs(C01) + Math.abs(C02),
      Math.abs(C10) + Math.abs(C11) + Math.abs(C12),
      Math.abs(C20) + Math.abs(C21) + Math.abs(C22)
    );

  const condNum = norm1 * invNorm1;
  if (!Number.isFinite(condNum) || condNum > 1e4) {
    return { condNum: Number.isFinite(condNum) ? condNum : Infinity, conditioning: "ill-conditioned" };
  }
  return { condNum, conditioning: "well-conditioned" };
}

interface AffineSolveResult {
  weightsX: [number, number, number];
  weightsY: [number, number, number];
  gains: { x: number; y: number };
  crossAxis: { xFromY: number; yFromX: number };
  conditioning: "well-conditioned" | "ill-conditioned" | "degenerate";
  conditionNumber: number;
}

function solveAffineModel(
  pts: readonly CornerSample[],
  lamMain = 1e-4,
  lamCross = 1e-2
): AffineSolveResult | null {
  const N = pts.length;
  if (N < 3) return null;

  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let s_u2 = 0, s_uv = 0, s_u = 0, s_v2 = 0, s_v = 0;
  let s_utx = 0, s_vtx = 0, s_tx = 0;
  let s_uty = 0, s_vty = 0, s_ty = 0;

  for (const { raw, target } of pts) {
    const u = raw[0] - 0.5;
    const v = raw[1] - 0.5;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;

    s_u2 += u * u;
    s_uv += u * v;
    s_u += u;
    s_v2 += v * v;
    s_v += v;
    s_utx += u * target.x;
    s_vtx += v * target.x;
    s_tx += target.x;
    s_uty += u * target.y;
    s_vty += v * target.y;
    s_ty += target.y;
  }

  // Degenerate spread check: if spread in either dimension is < 0.01, cannot fit 2D plane
  if (maxU - minU < 0.01 || maxV - minV < 0.01) {
    return {
      weightsX: [0, 0, 0.5],
      weightsY: [0, 0, 0.5],
      gains: { x: 0, y: 0 },
      crossAxis: { xFromY: 0, yFromX: 0 },
      conditioning: "degenerate",
      conditionNumber: Infinity,
    };
  }

  const Ax = [
    [s_u2 + lamMain, s_uv, s_u],
    [s_uv, s_v2 + lamCross, s_v],
    [s_u, s_v, N],
  ];
  const bx = [s_utx, s_vtx, s_tx];
  const wx = solve3x3(Ax, bx);

  const Ay = [
    [s_u2 + lamCross, s_uv, s_u],
    [s_uv, s_v2 + lamMain, s_v],
    [s_u, s_v, N],
  ];
  const by = [s_uty, s_vty, s_ty];
  const wy = solve3x3(Ay, by);

  if (!wx || !wy) return null;

  const condX = estimateConditionNumber3x3(Ax);
  const condY = estimateConditionNumber3x3(Ay);
  const maxCond = Math.max(condX.condNum, condY.condNum);
  const conditioning =
    condX.conditioning === "degenerate" || condY.conditioning === "degenerate"
      ? "degenerate"
      : condX.conditioning === "ill-conditioned" || condY.conditioning === "ill-conditioned"
        ? "ill-conditioned"
        : "well-conditioned";

  return {
    weightsX: wx,
    weightsY: wy,
    gains: {
      x: Number(wx[0].toFixed(3)),
      y: Number(wy[1].toFixed(3)),
    },
    crossAxis: {
      xFromY: Number(wx[1].toFixed(3)),
      yFromX: Number(wy[0].toFixed(3)),
    },
    conditioning,
    conditionNumber: Number(maxCond.toFixed(1)),
  };
}

/** Phase 16.3/T3: median of a small sample (≤30 values — per-point raws). */
function medianOf(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Phase 16.3/T3: median absolute deviation — robust spread of raw outputs. */
function madOf(values: readonly number[], med: number): number {
  if (values.length === 0) return Number.NaN;
  return medianOf(values.map((v) => Math.abs(v - med)));
}

/**
 * Phase 16.2 (D-B): upstream Peekr parity (src/index.js @ d3ea61e) — a JOINT
 * multi-start gradient descent over (distToScreen, xIntercept, yIntercept)
 * in NORMALIZED space. The previous closed-form fit computed intercepts from
 * free least-squares slopes and then reused them with grid-searched
 * coef(dist) values: a slope/intercept basis mismatch (upstream co-adapts
 * all three parameters — the intercept must shift when the slope moves).
 *
 * Two documented additions over the verbatim upstream walk (PFVB has no
 * user-entered distance input — upstream's first start IS that input):
 *  1. Mid-walk best tracking and the forward-difference gradients are kept
 *     exactly as upstream (basin location).
 *  2. A final exact 1-D refine: for a FIXED dist the intercepts have a
 *     closed-form least-squares optimum (mean residual after the slope), so
 *     only dist needs search — a golden-section pass over [best±20]cm
 *     minimizes the true normalized error to high precision. Without it the
 *     walk crawls (~1.5cm per 1000 iterations on the shallow dist valley)
 *     and a consistent calibration tens of cm from every start lands tens
 *     of px off.
 *
 * Deterministic: fixed starts, iteration budget, learning rates, and search
 * tolerance. The returned residualPx is measured in the LIVE selection basis
 * (mapped px converted from the mapping's screen basis, vs viewport
 * targets) — the same numbers the dwell path normalizes by, so the
 * advisory/failure thresholds track actual selection error (N4).
 */
export function fitCalibration(
  samples: CornerSample[],
  calibrationMath: PeekrCalibrationMathLike,
  viewport: { width: number; height: number }
): FitParams {
  const START_DISTS = [60, 40, 80, 120, 160, 200];
  const ITERS = 1000;
  const DIST_DELTA = 1.0;
  const INT_DELTA = 0.01;
  const LR_DIST = 0.5;
  const LR_INT = 0.1;
  const MIN_DIST = 5;
  const MAX_DIST = 200;
  const TOL = 1e-8;

  if (samples.length === 0) {
    return {
      distToScreen: 60,
      xIntercept: 0,
      yIntercept: 0,
      residualPx: Infinity,
      heldOut: null,
      modelType: "separable",
      gains: { x: -4.5, y: 5.833 },
      crossAxis: { xFromY: 0, yFromX: 0 },
      conditioning: "degenerate",
      conditionNumber: Infinity,
      outOfViewportCount: 0,
    };
  }

  /** Phase 17.3: the upstream-parity joint walk + exact refine, extracted so
   *  the leave-one-target-out evaluation can REFIT on a subset of the
   *  samples — identical math, identical constants, identical determinism
   *  (the main fit's result is bit-for-bit what it was before the
   *  extraction: same closures, same start order, same early stops). */
  const solveFit = (
    pts: readonly CornerSample[]
  ): { distToScreen: number; xIntercept: number; yIntercept: number; error: number } => {
    // Normalized-space squared error (upstream calculateError): the intercepts
    // live in the same normalized units as the targets, so the objective does
    // not depend on the screen-vs-viewport basis of any pixel space.
    const normalizedError = (
      distToScreen: number,
      xIntercept: number,
      yIntercept: number
    ): number => {
      const { coef_x, coef_y } = calibrationMath.calculateCoefficients(distToScreen);
      let e = 0;
      for (const { raw, target } of pts) {
        const ex = coef_x * (raw[0] - 0.5) + xIntercept - target.x;
        const ey = coef_y * raw[1] + yIntercept - target.y;
        e += ex * ex + ey * ey;
      }
      return e;
    };

    // Exact per-axis LS intercepts for a FIXED dist (closed form: the
    // intercept that best fits given the slope this dist implies).
    const lsIntercepts = (distToScreen: number): [number, number] => {
      const { coef_x, coef_y } = calibrationMath.calculateCoefficients(distToScreen);
      let sx = 0;
      let sy = 0;
      for (const { raw, target } of pts) {
        sx += target.x - coef_x * (raw[0] - 0.5);
        sy += target.y - coef_y * raw[1];
      }
      return [sx / pts.length, sy / pts.length];
    };

    // Upstream multi-start walk (forward differences, per-start best, early
    // stops) — locates the basin of the joint optimum.
    let globalBest = { distToScreen: 60, xIntercept: 0, yIntercept: 0 };
    let globalBestError = Infinity;
    for (const startDist of START_DISTS) {
      let dist = startDist;
      let xi = 0;
      let yi = 0;
      let err = normalizedError(dist, xi, yi);
      let best = { distToScreen: dist, xIntercept: xi, yIntercept: yi };
      let bestErr = err;
      for (let iter = 0; iter < ITERS; iter++) {
        const prev = err;
        const dDist =
          (normalizedError(dist + DIST_DELTA, xi, yi) - err) / DIST_DELTA;
        const dXi = (normalizedError(dist, xi + INT_DELTA, yi) - err) / INT_DELTA;
        const dYi = (normalizedError(dist, xi, yi + INT_DELTA) - err) / INT_DELTA;
        if (![dDist, dXi, dYi].every(Number.isFinite)) break;
        dist = Math.min(MAX_DIST, Math.max(MIN_DIST, dist - LR_DIST * dDist));
        xi -= LR_INT * dXi;
        yi -= LR_INT * dYi;
        err = normalizedError(dist, xi, yi);
        if (!Number.isFinite(err)) break;
        if (err < bestErr) {
          bestErr = err;
          best = { distToScreen: dist, xIntercept: xi, yIntercept: yi };
        }
        if (Math.abs(prev - err) < TOL || err < 1e-6) break;
      }
      if (Number.isFinite(bestErr) && bestErr < globalBestError) {
        globalBestError = bestErr;
        globalBest = best;
      }
    }

    // Exact 1-D refine around the basin: golden-section on dist with the
    // closed-form intercepts (see header). Skipped when the walk's error is
    // non-finite (degenerate math → the residual path reports honestly).
    if (Number.isFinite(globalBestError)) {
      const errAtDist = (d: number): number => {
        const [xi, yi] = lsIntercepts(d);
        return normalizedError(d, xi, yi);
      };
      let lo = Math.max(MIN_DIST, globalBest.distToScreen - 20);
      let hi = Math.min(MAX_DIST, globalBest.distToScreen + 20);
      const INV_PHI = (Math.sqrt(5) - 1) / 2;
      let c = hi - INV_PHI * (hi - lo);
      let d = lo + INV_PHI * (hi - lo);
      let fc = errAtDist(c);
      let fd = errAtDist(d);
      for (let i = 0; i < 60 && hi - lo > 1e-4; i++) {
        if (!Number.isFinite(fc) || !Number.isFinite(fd)) break;
        if (fc < fd) {
          hi = d;
          d = c;
          fd = fc;
          c = hi - INV_PHI * (hi - lo);
          fc = errAtDist(c);
        } else {
          lo = c;
          c = d;
          fc = fd;
          d = lo + INV_PHI * (hi - lo);
          fd = errAtDist(d);
        }
      }
      const distFinal = (lo + hi) / 2;
      const [xiFinal, yiFinal] = lsIntercepts(distFinal);
      const finalErr = normalizedError(distFinal, xiFinal, yiFinal);
      if (Number.isFinite(finalErr) && finalErr < globalBestError) {
        globalBest = { distToScreen: distFinal, xIntercept: xiFinal, yIntercept: yiFinal };
        globalBestError = finalErr;
      }
    }

    return { ...globalBest, error: globalBestError };
  };

  const solved = solveFit(samples);

  // Separable candidate evaluation
  let sepResidual = 0;
  let sepOffCount = 0;
  for (const { raw, target } of samples) {
    const px = calibrationMath.moveCalibratedDot(
      raw[0],
      raw[1],
      solved.distToScreen,
      solved.xIntercept,
      solved.yIntercept
    );
    const [vx, vy] = screenPxToViewportPx(px ?? [], viewport);
    sepResidual += Math.hypot(vx - target.x * viewport.width, vy - target.y * viewport.height);
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx < 0 || vx > viewport.width || vy < 0 || vy > viewport.height) {
      sepOffCount++;
    }
  }

  let sepHeldOut: FitParams["heldOut"] = null;
  let sepLotoOffCount = 0;
  if (samples.length >= 4) {
    let sum = 0;
    let max = 0;
    let finite = true;
    for (let i = 0; i < samples.length; i++) {
      const foldPts = samples.filter((_, j) => j !== i);
      const fold = solveFit(foldPts);
      const held = samples[i];
      const px = calibrationMath.moveCalibratedDot(
        held.raw[0],
        held.raw[1],
        fold.distToScreen,
        fold.xIntercept,
        fold.yIntercept
      );
      const [vx, vy] = screenPxToViewportPx(px ?? [], viewport);
      const r = Math.hypot(
        vx - held.target.x * viewport.width,
        vy - held.target.y * viewport.height
      );
      if (!Number.isFinite(r)) {
        finite = false;
        break;
      }
      sum += r;
      if (r > max) max = r;
      if (vx < 0 || vx > viewport.width || vy < 0 || vy > viewport.height) {
        sepLotoOffCount++;
      }
    }
    sepHeldOut = finite ? { meanPx: sum / samples.length, maxPx: max } : null;
  }

  const { coef_x, coef_y } = calibrationMath.calculateCoefficients(solved.distToScreen);
  const sepGains = { x: Number(coef_x.toFixed(3)), y: Number(coef_y.toFixed(3)) };

  // 2D Affine candidate evaluation
  let affineCandidate: FitParams | null = null;
  if (samples.length >= 8 && calibrationMath.moveCalibratedDot.length >= 6) {
    const aff = solveAffineModel(samples, 1e-4, 1e-2);
    if (
      aff &&
      aff.conditioning === "well-conditioned" &&
      aff.weightsX[0] < 0 && // Looking right -> rawX decreases -> gain negative
      aff.weightsY[1] > 0 && // Looking down -> rawY increases -> gain positive
      Math.abs(aff.weightsX[0]) >= 0.5 &&
      Math.abs(aff.weightsX[0]) <= 30 &&
      Math.abs(aff.weightsY[1]) >= 0.5 &&
      Math.abs(aff.weightsY[1]) <= 30 &&
      Math.abs(aff.weightsX[1]) < Math.abs(aff.weightsX[0]) &&
      Math.abs(aff.weightsY[0]) < Math.abs(aff.weightsY[1])
    ) {
      let affResidual = 0;
      let affOffCount = 0;
      for (const { raw, target } of samples) {
        const px = calibrationMath.moveCalibratedDot(
          raw[0],
          raw[1],
          solved.distToScreen,
          solved.xIntercept,
          solved.yIntercept,
          { weightsX: aff.weightsX, weightsY: aff.weightsY }
        );
        const [vx, vy] = screenPxToViewportPx(px ?? [], viewport);
        affResidual += Math.hypot(vx - target.x * viewport.width, vy - target.y * viewport.height);
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx < 0 || vx > viewport.width || vy < 0 || vy > viewport.height) {
          affOffCount++;
        }
      }

      let affHeldOut: FitParams["heldOut"] = null;
      let affLotoOffCount = 0;
      let affFinite = true;
      let affSum = 0;
      let affMax = 0;

      for (let i = 0; i < samples.length; i++) {
        const foldPts = samples.filter((_, j) => j !== i);
        const foldAff = solveAffineModel(foldPts, 1e-4, 1e-2);
        if (!foldAff || foldAff.conditioning === "degenerate") {
          affFinite = false;
          break;
        }
        const held = samples[i];
        const px = calibrationMath.moveCalibratedDot(
          held.raw[0],
          held.raw[1],
          solved.distToScreen,
          solved.xIntercept,
          solved.yIntercept,
          { weightsX: foldAff.weightsX, weightsY: foldAff.weightsY }
        );
        const [vx, vy] = screenPxToViewportPx(px ?? [], viewport);
        const r = Math.hypot(
          vx - held.target.x * viewport.width,
          vy - held.target.y * viewport.height
        );
        if (!Number.isFinite(r)) {
          affFinite = false;
          break;
        }
        affSum += r;
        if (r > affMax) affMax = r;
        if (vx < 0 || vx > viewport.width || vy < 0 || vy > viewport.height) {
          affLotoOffCount++;
        }
      }

      if (affFinite) {
        affHeldOut = { meanPx: affSum / samples.length, maxPx: affMax };
        const diag = Math.hypot(viewport.width, viewport.height);
        const failBand = diag * RESIDUAL_FAIL_RATIO;
        const sepMean = sepResidual / samples.length;
        const affMean = affResidual / samples.length;
        const sepLotoMean = sepHeldOut ? sepHeldOut.meanPx : Infinity;
        const affLotoMean = affHeldOut.meanPx;

        const earnsReplacement =
          affOffCount === 0 &&
          affLotoOffCount === 0 &&
          affMean <= sepMean &&
          affLotoMean < sepLotoMean * 0.90 &&
          affHeldOut.maxPx <= failBand;

        if (earnsReplacement) {
          const dx = -270 / aff.weightsX[0];
          const dy = 350 / aff.weightsY[1];
          const effDist = Math.max(5, Math.min(200, Math.round(0.5 * (dx + dy))));

          affineCandidate = {
            distToScreen: effDist,
            xIntercept: aff.weightsX[2],
            yIntercept: aff.weightsY[2],
            residualPx: affMean,
            heldOut: affHeldOut,
            modelType: "affine",
            affine: {
              weightsX: aff.weightsX,
              weightsY: aff.weightsY,
            },
            gains: aff.gains,
            crossAxis: aff.crossAxis,
            conditioning: aff.conditioning,
            conditionNumber: aff.conditionNumber,
            outOfViewportCount: affOffCount,
          };
        }
      }
    }
  }

  if (affineCandidate) {
    return affineCandidate;
  }

  return {
    distToScreen: solved.distToScreen,
    xIntercept: solved.xIntercept,
    yIntercept: solved.yIntercept,
    residualPx: sepResidual / samples.length,
    heldOut: sepHeldOut,
    modelType: "separable",
    gains: sepGains,
    crossAxis: { xFromY: 0, yFromX: 0 },
    conditioning: "well-conditioned",
    conditionNumber: 1.0,
    outOfViewportCount: sepOffCount,
  };
}

export function createPeekrGazeController(
  opts: PeekrGazeControllerOptions
): PeekrGazeController {
  const GAZE_OWNER = "peekr-gaze";

  let state: PeekrGazeState = "off";
  let engine: GazeEngine | null = null;
  let disposed = false;
  let userPaused = false;
  let autoPaused = false;
  // Monotonic start() token — fences out in-flight predecessors (see start()).
  let startRunId = 0;
  /** The stream owned by the CURRENT successful run (Phase 8/L4): never
   *  stopped by an obsolete run, and restored if a late attach overwrites it. */
  let liveStream: MediaStream | null = null;
  /** Per-run stream attribution (Phase 12/T5): which MediaStream each
   *  in-flight initEyeTracking actually acquired (via core's onStream).
   *  Lets an abandoned start stop ONLY its own camera — never a newer run's
   *  in-flight stream. Entries pruned on release/abandon/start. */
  let streamsByRun = new Map<number, MediaStream>();
  /** One camera-lost notification per run, no matter how many tracks report. */
  let cameraLostHandled = false;
  let lastGazeAt = 0;
  // Phase 11/12: freshness of the frames behind onGaze.
  let lastGazeVideoTime = Number.NaN; // fallback: video.currentTime at last fresh frame
  let lastGazeFrameFreshAt = 0;
  /** PRIMARY freshness evidence (Phase 12/T3): Date.now() of the last frame
   *  PRESENTED (rVFC fired) — written only by the presented-frame watcher.
   *  Unlike currentTime, this cannot advance while the camera picture is
   *  frozen. Used when the element supports rVFC; otherwise the currentTime
   *  fallback above applies. */
  let lastFramePresentedAt = 0;
  let presentedWatchHandle: number | null = null;
  /** The in-flight 30s init timeout (Phase 12/T5): owned by the run that
   *  created it, cleared the moment it settles OR its run stops — a stop
   *  during initialization must not leave a live timer whose rejection can
   *  later re-enter start()'s catch. */
  let pendingInitTimeout: ReturnType<typeof setTimeout> | null = null;
  // Phase 12/T5: stop() mid-init aborts the in-flight init promise PROMPTLY
  // (instead of waiting out the 30s timer) so start() can fence, abandon
  // late resources and resolve — never a hung caller, never a late reject.
  let pendingInitAbort: (() => void) | null = null;
  let lastTarget: string | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let fit: FitParams | null = null;
  // calibration sampling state (lives on the closure — one controller per page)
  let calibrationStep = 0;
  let calibrationRawSamples: Array<[number, number]> = [];
  let calibrationFitSamples: CornerSample[] = [];
  /** Phase 16.2: settle window end (Date.now()) — fresh frames before this
   *  instant belong to the user's transition to the current target and are
   *  dropped (upstream's calibrationDotReady parity). */
  let calibrationSettleUntil = 0;
  /** Phase 17.1/T3: earliest instant a sample may be ACCEPTED for the current
   *  target (speech completion + reaction delay). Independent of the settle
   *  window so speech pacing works even with calibrationSettleMs: 0. Legacy
   *  flow leaves it 0 → gate inert. */
  let acceptFrom = 0;
  /**
   * Phase 17.1: slow-calibration pacing state. Everything here is inert when
   * `slowCfg` is null (legacy flow). One target at a time; the watchdog
   * interval drives all pacing transitions (no extra timers accumulate).
   */
  let slowCfg: Required<
    Omit<SlowCalibrationOptions, "validation" | "independentValidation">
  > & {
    validation: {
      enabled: boolean;
      radiusRatio: number;
      hitsRequired: number;
      minHoldMs: number;
      pointTimeoutMs: number;
      maxRetriesPerPoint: number;
    } | null;
    /** Phase 17.5: resolved independent held-out pass (null = off). */
    independentValidation: { enabled: boolean } | null;
  } | null = null;
  /** Sub-stage within calibrating (absent = legacy flow). */
  let calStage:
    | "positioning"
    | "collecting"
    | "fitting"
    | "validating"
    | "independent-validating"
    | null = null;
  /** Generation token: stale speech/timeout callbacks from a previous point,
   *  pause, recalibrate or stop can never advance the current one (T6). */
  let pacingGeneration = 0;
  /** True while the current point waits for its speech-completion signal. */
  let awaitingSpeech = false;
  let speechDeadlineAt = 0;
  /** Chained step to run when the current paced announcement finishes. */
  let afterSpeech: (() => void) | null = null;
  /** When the current white target was shown (min-display pacing). */
  let pointShownAt = 0;
  /** Non-zero → the point has its samples but min-display has not elapsed. */
  let pendingAdvanceAt = 0;
  let lastNudgeAt = 0;
  /** Face-positioning stage evidence (Phase 17.1/T2). */
  let positioningStartedAt = 0;
  let faceEventsSeen = 0;
  let faceReadySince = 0;
  /** Phase 17.1/T4: bootstrap mapping once ≥4 points can support a fit. */
  let provisionalFit: FitParams | null = null;
  /** Phase 17.1/T5: validation-pass state (over the ACCEPTED final fit). */
  let validationStep = 0;
  let validationHits = 0;
  let validationStreakSince = 0;
  let validationDeadlineAt = 0;
  let validationRetries = 0;
  /** Phase 17.1/T6: pause bookkeeping — a paused validation clock resumes
   *  with its REMAINING time (pause time never counts as verification), and
   *  a speech that was in flight at pause is re-announced on resume. */
  let pausedAt = 0;
  let resumeAnnounceAfterPause = false;
  /** Phase 16.3/T3: per-point session-local summaries (raws discarded at
   *  each completion; the summaries clear on start/recalibrate/stop). */
  let calibrationPointSummaries: PeekrCalibrationPointDiagnostic[] = [];
  /** Phase 16.3/T3: the last fit's parameters + verdict for the evidence
   *  bundle — retained even when the fit was REJECTED (its per-point
   *  predictions are the classification evidence), cleared with the summaries. */
  let lastCalibrationFitDiagnostic: {
    distToScreen: number;
    xIntercept: number;
    yIntercept: number;
    meanResidualPx: number | null;
    heldOut: { meanPx: number; maxPx: number } | null;
    rejected: boolean;
    rejectionReason?: string | null;
    modelType?: "separable" | "affine";
    gains?: { x: number; y: number };
    crossAxis?: { xFromY: number; yFromX: number };
    conditioning?: "well-conditioned" | "ill-conditioned" | "degenerate";
    conditionNumber?: number;
    outOfViewportCount?: number;
  } | null = null;
  /** Phase 17.2: the ACCEPTED fit's verification outcome for the evidence
   *  bundle — null until validation concludes (pending while verifying,
   *  and permanently null in the legacy flow, which never verifies).
   *  Reset with the fit evidence on start/recalibrate. */
  let validationOutcome: boolean | null = null;
  /** Phase 17.5/T3: independent four-point held-out validation state (over
   *  the SAME accepted fit — never refit from held-out points). Inert when
   *  `slowCfg.independentValidation` is null. */
  let independentValidationStep = 0;
  let independentValidationHits = 0;
  let independentValidationStreakSince = 0;
  let independentValidationDeadlineAt = 0;
  let independentValidationRetries = 0;
  /** Last accepted in-viewport mapped measurement for the CURRENT attempt
   *  (diagnostics — never fabricated; null until real data arrives). */
  let independentValidationMeasured: { x: number; y: number } | null = null;
  let independentValidationOutcome: boolean | null = null;
  let independentValidationPointSummaries: IndependentValidationPointDiagnostic[] = [];
  /** Phase 16.2/T6: last emitted gazePoint (opt-in diagnostic) — cleared on
   *  stale/invalid frames and lifecycle transitions so the cursor never
   *  lingers over a dead pipeline. */
  let lastGazePoint: PeekrGazeStatus["gazePoint"] = null;
  let lastGazePointAt = 0;
  /** Post-activation lockout: prevents accidental repeated activations on the
   *  same target until the user has genuinely looked away (resisting micro-saccade/jitter). */
  let activatedTargetId: string | null = null;
  let nonTargetFramesSinceActivation = 0;
  const REQUIRED_LEAVE_FRAMES = 5;
  let isProgrammaticActivation = false;

  const blinkDetector = new BlinkDetector();

  const onUserDirectInput = () => {
    if (isProgrammaticActivation) return;
    // Physical mouse click or keyboard stroke cancels any in-progress gaze dwell and resets blink detector
    blinkDetector.reset();
    engine?.updateDwell(null, 0, Date.now());
  };
  // Phase 16.1: stage counters — always counted (cheap), surfaced opt-in.
  const diagnostics: PeekrGazeDiagnostics = {
    framesReceived: 0,
    samplesAccepted: 0,
    droppedStaleFrame: 0,
    droppedInvalidCoord: 0,
    droppedSettle: 0,
  };
  let lastDiagnosticsAt = 0;
  const pipelineDiagnostics: PeekrPipelineDiagnostics = {
    cameraActive: false,
    cameraFramesReceived: 0,
    faceMeshFrames: 0,
    faceDetectedFrames: 0,
    faceCondition: "no-face",
    faceStabilityMs: 0,
    confidence: 0,
    faceDetected: false,
    eyeLandmarksDetected: false,
    inferenceRequests: 0,
    inferenceResponses: 0,
    inferenceSuccesses: 0,
    inferenceErrors: 0,
    validGazeOutputs: 0,
    invalidGazeOutputs: 0,
    gazeCallbacksEmitted: 0,
    cursorUpdatesCount: 0,
    blinkEventsCount: 0,
    blinkClicksCount: 0,
    rejectedNaturalBlinksCount: 0,
    targetStepTimeMs: 0,
    gazeCoordsProduced: false,
    calibratedCoordsProduced: false,
    cursorRendered: false,
    cursorMovementUpdated: false,
  };

  const resetDiagnostics = () => {
    diagnostics.framesReceived = 0;
    diagnostics.samplesAccepted = 0;
    diagnostics.droppedStaleFrame = 0;
    diagnostics.droppedInvalidCoord = 0;
    diagnostics.droppedSettle = 0;
    pipelineDiagnostics.cameraActive = false;
    pipelineDiagnostics.cameraFramesReceived = 0;
    pipelineDiagnostics.faceMeshFrames = 0;
    pipelineDiagnostics.faceDetectedFrames = 0;
    pipelineDiagnostics.faceCondition = "no-face";
    pipelineDiagnostics.faceStabilityMs = 0;
    pipelineDiagnostics.confidence = 0;
    pipelineDiagnostics.faceDetected = false;
    pipelineDiagnostics.eyeLandmarksDetected = false;
    pipelineDiagnostics.inferenceRequests = 0;
    pipelineDiagnostics.inferenceResponses = 0;
    pipelineDiagnostics.inferenceSuccesses = 0;
    pipelineDiagnostics.inferenceErrors = 0;
    pipelineDiagnostics.validGazeOutputs = 0;
    pipelineDiagnostics.invalidGazeOutputs = 0;
    pipelineDiagnostics.gazeCallbacksEmitted = 0;
    pipelineDiagnostics.cursorUpdatesCount = 0;
    pipelineDiagnostics.blinkEventsCount = 0;
    pipelineDiagnostics.blinkClicksCount = 0;
    pipelineDiagnostics.rejectedNaturalBlinksCount = 0;
    pipelineDiagnostics.targetStepTimeMs = 0;
    pipelineDiagnostics.workerError = undefined;
    pipelineDiagnostics.gazeCoordsProduced = false;
    pipelineDiagnostics.calibratedCoordsProduced = false;
    pipelineDiagnostics.cursorRendered = false;
    pipelineDiagnostics.cursorMovementUpdated = false;
    blinkDetector.reset();
    lastDiagnosticsAt = 0;
  };

  const settleMs = () => opts.calibrationSettleMs ?? CALIBRATION_SETTLE_MS_DEFAULT;

  // Phase 17.1: resolve the slow-calibration config once (null = legacy flow).
  if (opts.slowCalibration) {
    const sc = opts.slowCalibration;
    const v = sc.validation;
    slowCfg = {
      faceStage: sc.faceStage ?? true,
      faceStableMs: sc.faceStableMs ?? 1000,
      faceSignalTimeoutMs: sc.faceSignalTimeoutMs ?? 8000,
      reactionMs: sc.reactionMs ?? 1500,
      minDisplayMs: sc.minDisplayMs ?? 3500,
      speechTimeoutMs: sc.speechTimeoutMs ?? 8000,
      nudgeAfterMs: sc.nudgeAfterMs ?? 12000,
      provisionalCursor: sc.provisionalCursor ?? true,
      validation:
        v && v.enabled === false
          ? null
          : {
              enabled: true,
              radiusRatio: v?.radiusRatio ?? 0.08,
              hitsRequired: v?.hitsRequired ?? 8,
              minHoldMs: v?.minHoldMs ?? 800,
              pointTimeoutMs: v?.pointTimeoutMs ?? 12000,
              maxRetriesPerPoint: v?.maxRetriesPerPoint ?? 1,
            },
      // Phase 17.5: the independent held-out pass requires the verification
      // suite (it reuses the SAME resolved limits) and defaults to ON.
      independentValidation:
        (v && v.enabled === false) || sc.independentValidation?.enabled === false
          ? null
          : { enabled: true },
      // Phase 18/T3: experimental dense grid — OFF by default; when ON the
      // slow flow collects/verifies the 16-point grid, never the held-out set.
      experimentalDenseGrid: sc.experimentalDenseGrid === true,
    };
  }

  /**
   * Phase 18/T3: the ACTIVE fitting grid for the slow flow — the production
   * nine points, or the experimental 16-point grid when opted in. Every
   * slow-flow collection/verification index resolves through this single
   * seam so the two grids can never silently diverge; the legacy (non-slow)
   * flow keeps its direct PEEKR_CALIBRATION_TARGETS references untouched.
   * The INDEPENDENT held-out pass never reads this — it stays on
   * PEEKR_INDEPENDENT_VALIDATION_TARGETS in both modes (no leakage).
   */
  const fitTargets = (): readonly { name: string; x: number; y: number }[] =>
    slowCfg?.experimentalDenseGrid
      ? PEEKR_EXPERIMENTAL_DENSE_FIT_TARGETS
      : PEEKR_CALIBRATION_TARGETS;

  /**
   * Phase 18/T3: guidance events stay BYTE-IDENTICAL in the production
   * nine-point flow (no `total` key at all — pinned deep-equality tests);
   * the experimental dense flow attaches the explicit 16 so speech can
   * never lie about "N of …".
   */
  const fitTotalProp = (): { total?: number } => {
    const n = fitTargets().length;
    return n === PEEKR_CALIBRATION_TARGETS.length ? {} : { total: n };
  };

  /**
   * Phase 17.1/T6: emit guidance with a speech-completion signal. The
   * generation token fences stale callbacks: if the point/pause/recalibrate
   * changed before the utterance finished, the callback is a no-op. A
   * watchdog deadline ALWAYS exists alongside — speech can never stall the
   * flow (T6: "do not wait forever"). `after` (optional) runs once the
   * announcement finished (or timed out) — it chains the NEXT paced step
   * (e.g. face-ready-hold → point 1) without overlapping utterances.
   */
  const emitSpeechPaced = (event: GuidanceEvent, after?: () => void) => {
    if (!slowCfg) {
      emitGuidance(event);
      after?.();
      return;
    }
    const gen = ++pacingGeneration;
    awaitingSpeech = true;
    speechDeadlineAt = Date.now() + slowCfg.speechTimeoutMs;
    afterSpeech = after ?? null;
    emitGuidance(event, () => {
      if (gen !== pacingGeneration) return; // stale (pause/stop/point change)
      if (!awaitingSpeech) return;
      onSpeechComplete();
    });
  };

  /** Speech finished (or timeout fired): arm reaction + settle + accept gate. */
  const onSpeechComplete = () => {
    if (!slowCfg) return;
    awaitingSpeech = false;
    speechDeadlineAt = 0;
    const now = Date.now();
    acceptFrom = now + slowCfg.reactionMs;
    calibrationSettleUntil = Math.max(
      calibrationSettleUntil,
      acceptFrom + settleMs()
    );
    // Phase 17.1/T5: the validation attempt clock starts once the current
    // validation target's collection can actually begin.
    if (calStage === "validating" && slowCfg.validation) {
      validationDeadlineAt =
        calibrationSettleUntil + slowCfg.validation.pointTimeoutMs;
    }
    // Phase 17.5/T3: same armed-deadline contract for held-out attempts
    // (the SAME documented pointTimeoutMs — never lowered).
    if (calStage === "independent-validating" && slowCfg.validation) {
      independentValidationDeadlineAt =
        calibrationSettleUntil + slowCfg.validation.pointTimeoutMs;
    }
    const after = afterSpeech;
    afterSpeech = null;
    after?.(); // chain the next paced step AFTER the gates are armed
  };

  /** Watchdog-side speech timeout: TTS never called back → proceed anyway. */
  const checkSpeechDeadline = () => {
    if (!slowCfg || !awaitingSpeech) return;
    if (Date.now() >= speechDeadlineAt) onSpeechComplete();
  };

  /**
   * Phase 17.1/T2: reset every pacing field for a fresh calibration session
   * (start, recalibrate, stop). A new session never inherits a previous
   * session's target, speech wait, or provisional mapping.
   */
  const resetSlowPacing = () => {
    calStage = slowCfg && slowCfg.faceStage ? "positioning" : slowCfg ? "collecting" : null;
    pacingGeneration += 1;
    awaitingSpeech = false;
    speechDeadlineAt = 0;
    afterSpeech = null;
    acceptFrom = 0;
    pointShownAt = 0;
    pendingAdvanceAt = 0;
    lastNudgeAt = 0;
    positioningStartedAt = 0;
    faceEventsSeen = 0;
    faceReadySince = 0;
    provisionalFit = null;
    validationStep = 0;
    validationHits = 0;
    validationStreakSince = 0;
    validationDeadlineAt = 0;
    validationRetries = 0;
    independentValidationStep = 0;
    independentValidationHits = 0;
    independentValidationStreakSince = 0;
    independentValidationDeadlineAt = 0;
    independentValidationRetries = 0;
    independentValidationMeasured = null;
    pausedAt = 0;
    resumeAnnounceAfterPause = false;
  };

  /** Phase 16.3/T3: the calibration evidence bundle is session-local — a
   *  fresh run or recalibration starts with none (cleared, never carried). */
  const resetCalibrationEvidence = () => {
    calibrationPointSummaries = [];
    lastCalibrationFitDiagnostic = null;
    validationOutcome = null;
    independentValidationOutcome = null;
    independentValidationPointSummaries = [];
  };

  /**
   * Phase 16.3/T7: the one honest calibration-status shape — real accepted
   * progress for the CURRENT point, and whether the settle window is still
   * holding frames back. Emitted on every accepted sample so the panel's
   * progress always corresponds to actual accepted calibration work.
   */
  const currentCalibrationStatus = () => {
    // While fitting, calibrationStep has advanced past the last target —
    // clamp the corner lookup and report full progress (all grid points done).
    const grid = fitTargets();
    const allDone = calibrationStep >= grid.length;
    const idx = allDone ? grid.length - 1 : calibrationStep;
    const vCfg = slowCfg?.validation ?? null;
    const independent =
      calStage === "independent-validating" && independentValidationStep < PEEKR_INDEPENDENT_VALIDATION_TARGETS.length
        ? PEEKR_INDEPENDENT_VALIDATION_TARGETS[independentValidationStep]
        : null;
    return {
      step:
        calStage === "validating"
          ? validationStep
          : calStage === "independent-validating"
            ? independentValidationStep
            : calibrationStep,
      corner: independent
        ? independent.name
        : grid[
            calStage === "validating"
              ? Math.min(validationStep, grid.length - 1)
              : idx
          ].name,
      // Phase 18/T3: the explicit fitting-grid length (9 production / 16
      // experimental) so speech and the panel never lie about "N of …".
      fitGridTotal: grid.length,
      progress:
        calStage === "validating"
          ? Math.min(1, validationHits / (vCfg?.hitsRequired ?? 1))
          : calStage === "independent-validating"
            ? Math.min(1, independentValidationHits / (vCfg?.hitsRequired ?? 1))
            : allDone
              ? 1
              : calibrationRawSamples.length / SAMPLES_PER_POINT,
      phase: settleMs() > 0 && Date.now() < calibrationSettleUntil ? ("settling" as const) : ("collecting" as const),
      setupStep: (() => {
        if (calStage === "positioning") {
          const cond = pipelineDiagnostics.faceCondition;
          if (!cond || cond === "no-face") return 1;
          if (cond === "face-centered") return 3;
          if (cond === "face-ready") return faceReadySince > 0 && Date.now() - faceReadySince >= (slowCfg?.faceStableMs ?? 1000) ? 5 : 4;
          return 2;
        }
        return 6;
      })(),
      setupStepLabel: (() => {
        if (calStage === "positioning") {
          const cond = pipelineDiagnostics.faceCondition;
          if (!cond || cond === "no-face") return "1. Detecting face...";
          if (cond === "face-centered") return "3. Hold still...";
          if (cond === "face-ready") return faceReadySince > 0 && Date.now() - faceReadySince >= (slowCfg?.faceStableMs ?? 1000) ? "5. Starting calibration..." : "4. Face ready.";
          return "2. Center your face.";
        }
        return "6. Follow the calibration targets.";
      })(),
      // Phase 17.1: absent entirely in the legacy flow (byte-identical).
      ...(calStage
        ? {
            stage: calStage,
            ...(calStage === "validating"
              ? {
                  validationHits,
                  validationHitsRequired: vCfg?.hitsRequired ?? 1,
                }
              : calStage === "independent-validating"
                ? {
                    validationHits: independentValidationHits,
                    validationHitsRequired: vCfg?.hitsRequired ?? 1,
                  }
                : {}),
          }
        : {}),
    };
  };

  /** Phase 16.3/T3: the opt-in evidence bundle (absent until a point exists). */
  const buildCalibrationDiagnostics = (): PeekrCalibrationDiagnostics | undefined => {
    if (!opts.collectCalibrationDiagnostics || calibrationPointSummaries.length === 0) {
      return undefined;
    }
    return {
      points: calibrationPointSummaries.map((p) => ({ ...p })),
      fit: lastCalibrationFitDiagnostic
        ? {
            distToScreen: lastCalibrationFitDiagnostic.distToScreen,
            xIntercept: lastCalibrationFitDiagnostic.xIntercept,
            yIntercept: lastCalibrationFitDiagnostic.yIntercept,
            meanResidualPx: lastCalibrationFitDiagnostic.meanResidualPx,
            heldOut: lastCalibrationFitDiagnostic.heldOut,
            modelType: lastCalibrationFitDiagnostic.modelType,
            gains: lastCalibrationFitDiagnostic.gains,
            crossAxis: lastCalibrationFitDiagnostic.crossAxis,
            conditioning: lastCalibrationFitDiagnostic.conditioning,
            conditionNumber: lastCalibrationFitDiagnostic.conditionNumber,
            outOfViewportCount: lastCalibrationFitDiagnostic.outOfViewportCount,
          }
        : null,
      rejected: lastCalibrationFitDiagnostic?.rejected ?? null,
      rejectionReason: lastCalibrationFitDiagnostic?.rejectionReason ?? null,
      validated: validationOutcome,
      independentValidated: independentValidationOutcome,
      independentValidation:
        independentValidationPointSummaries.length > 0
          ? { points: independentValidationPointSummaries.map((p) => ({ ...p })) }
          : null,
      rejectedDuringCalibration: {
        settling: diagnostics.droppedSettle,
        staleFrame: diagnostics.droppedStaleFrame,
        invalidCoord: diagnostics.droppedInvalidCoord,
      },
    };
  };

  /** Clears the opt-in gazePoint (emitting one clearing status if a point
   *  was previously shown) — used wherever the pipeline stops delivering. */
  const clearGazePoint = (emit: boolean) => {
    if (!opts.emitGazePoint || lastGazePoint === null) return;
    lastGazePoint = null;
    if (emit && (state === "running" || state === "calibrating")) {
      setStatus({
        state,
        target: lastTarget,
        // Phase 17.1: a provisional/validation cursor clearing mid-calibration
        // must not also wipe the calibration progress line (legacy never had
        // a calibrating gazePoint, so this branch is slow-flow-only).
        ...(state === "calibrating"
          ? { calibration: currentCalibrationStatus() }
          : {}),
        gazePoint: null,
      });
    }
  };

  const core = () => opts.peekrCore;
  const calibrationMath = () =>
    opts.peekrCalibration ?? peekrCalibrationMath;

  const setStatus = (status: PeekrGazeStatus) => {
    if (status.target !== undefined) lastTarget = status.target;
    opts.onStatus(status);
  };

  // Phase 17: audio-first guidance — evidence-gated events only. The
  // evaluator is pure (bbox history in memory, nothing persisted); it is
  // reset per calibration session so a restart never guides from old data.
  const faceEvaluator: FacePositionEvaluator = createFacePositionEvaluator();
  /** Last target the dwell guidance announced (transition-only speech). */
  let lastGuidanceTargetId: string | null = null;
  const emitGuidance = (event: GuidanceEvent, onSpoken?: () => void) => {
    // Phase 17.1: a gated or absent consumer completes speech-paced callers
    // IMMEDIATELY so pacing can never stall behind a silent event.
    if (!opts.onGuidance || disposed || userPaused || autoPaused) {
      onSpoken?.();
      return;
    }
    // Phase 17/T9: a guidance consumer failure (speech engine error, bad
    // callback) must NEVER break calibration, dwell, or the status pipeline
    // — guidance is an accessory channel; the gaze pipeline is not.
    try {
      // Legacy events stay single-argument (byte-identical call shape for
      // every pre-17.1 consumer and test).
      if (onSpoken) opts.onGuidance(event, onSpoken);
      else opts.onGuidance(event);
    } catch {
      onSpoken?.(); // never stall pacing behind a throwing consumer
    }
  };
  const FACE_CONDITION_MESSAGES: Record<FaceCondition, string> = {
    "no-face": "Face not detected.",
    "face-detected": "Center your face.",
    "face-too-far": "Move closer",
    "face-too-close": "Move farther away",
    "face-left": "Move slightly right",
    "face-right": "Move slightly left",
    "face-top": "Move slightly down",
    "face-bottom": "Move slightly up",
    "face-not-frontal": "Keep your face straight",
    "face-centered": "Hold still.",
    "face-ready": "Starting calibration.",
    "face-unstable": "Hold still.",
    "tracking-lost": "Face not detected.",
  };

  const executeBlinkClick = (point: { x: number; y: number }) => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const clientX = Math.round(point.x * window.innerWidth);
    const clientY = Math.round(point.y * window.innerHeight);
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return;

    const controlEl = el.closest("[data-pfvb-control]") as HTMLElement | null;
    const targetId = controlEl?.getAttribute("data-pfvb-control");

    if (targetId) {
      const regTarget = getControlTarget(targetId);
      if (regTarget) {
        dispatchControlEvent(
          makeControlEvent("gaze", "dwell", { target: { id: targetId }, confidence: 1.0 }),
          { execute: true }
        );
      } else {
        activateDomControlTarget(targetId);
      }
    } else {
      (el as HTMLElement).click?.();
    }

    try {
      const evt = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        view: window,
      });
      el.dispatchEvent(evt);
    } catch {
      /* best-effort synthetic click */
    }

    setStatus({
      state: "running",
      target: targetId ?? lastTarget,
      lastEvent: `Blink clicked at (${Math.round(point.x * 100)}%, ${Math.round(point.y * 100)}%)`,
      ...(opts.emitGazePoint && lastGazePoint ? { gazePoint: lastGazePoint } : {}),
      pipeline: { ...pipelineDiagnostics },
    });
  };

  const onFace = (box: FaceBox | null) => {
    // Face positioning guides SETUP/CALIBRATION only: during running, dwell
    // speech owns the audio channel (never fight target announcements).
    if (disposed || userPaused || autoPaused) return;

    if (state === "running") {
      if (box && (box.confidence === undefined || box.confidence >= 0.5)) {
        pipelineDiagnostics.faceDetected = true;
      } else if (!box) {
        pipelineDiagnostics.faceDetected = false;
        blinkDetector.reset();
      }

      if (box?.eyeOpenness !== undefined) {
        pipelineDiagnostics.eyeLandmarksDetected = true;
      }

      const ear = (box?.earLeft !== undefined && box?.earRight !== undefined)
        ? { left: box.earLeft, right: box.earRight }
        : (box?.eyeOpenness ?? null);
      const clickEvent = blinkDetector.observe(ear, Date.now(), lastGazePoint ?? null);
      const bDiag = blinkDetector.getDiagnostics();
      pipelineDiagnostics.blinkEventsCount = bDiag.blinkEventsCount;
      pipelineDiagnostics.rejectedNaturalBlinksCount = bDiag.naturalBlinksRejected;
      pipelineDiagnostics.blinkClicksCount = bDiag.totalClicks;
      if (clickEvent && clickEvent.clicked) {
        executeBlinkClick(clickEvent.position);
      }
      return;
    }

    if (state !== "calibrating") return;
    const condition = faceEvaluator.observe(box);
    pipelineDiagnostics.faceCondition = condition;
    pipelineDiagnostics.faceDetected = condition !== "no-face";
    if (box?.eyeOpenness !== undefined) {
      pipelineDiagnostics.eyeLandmarksDetected = true;
    }
    pipelineDiagnostics.confidence =
      condition === "face-ready" ? 100 :
      condition === "face-centered" ? 85 :
      condition === "face-unstable" ? 60 :
      condition === "no-face" ? 0 : 40;
    if (faceReadySince > 0) {
      pipelineDiagnostics.faceStabilityMs = Date.now() - faceReadySince;
    } else {
      pipelineDiagnostics.faceStabilityMs = 0;
    }
    emitGuidance({ kind: "face", condition });
    // Phase 17.1/T2: the face-positioning stage timestamps the evaluator's
    // own ready evidence — the first target never appears before the
    // face-ready condition held continuously for faceStableMs. Any other
    // condition restarts the stability clock (no faking readiness).
    if (slowCfg && calStage === "positioning") {
      faceEventsSeen += 1;
      setStatus({
        state: "calibrating",
        message: FACE_CONDITION_MESSAGES[condition] ?? "Face not detected",
        calibration: currentCalibrationStatus(),
      });
      if (condition === "face-ready") {
        if (faceReadySince === 0) faceReadySince = Date.now();
        if (Date.now() - faceReadySince >= slowCfg.faceStableMs) {
          faceReadySince = 0;
          calStage = "collecting";
          setStatus({
            state: "calibrating",
            message: "Starting calibration...",
            calibration: currentCalibrationStatus(),
          });
          emitSpeechPaced({ kind: "face-ready-hold" }, beginPoint0);
        }
      } else {
        faceReadySince = 0; // any non-ready condition restarts stability
      }
    }
  };

  /**
   * Phase 17.1/T2+T3: slow-calibration flow helpers. Everything below is
   * inert unless `slowCfg` is set; one target at a time; speech always has
   * a watchdog deadline beside it (never wait forever).
   */

  /** Point 1 appears immediately; its instruction plays; samples are gated. */
  const beginPoint0 = () => {
    if (disposed || state !== "calibrating") return;
    calStage = "collecting";
    pointShownAt = Date.now();
    lastNudgeAt = pointShownAt;
    pendingAdvanceAt = 0;
    setStatus({
      state: "calibrating",
      message: "Follow the calibration targets.",
      calibration: currentCalibrationStatus(),
    });
    emitSpeechPaced({
      kind: "point",
      index: 0,
      name: fitTargets()[0].name,
      ...fitTotalProp(),
    });
  };

  /** Phase 17.1/T6: re-announce the UNFINISHED point/validation target that
   *  a pause interrupted — resume never skips a point, and samples stay
   *  gated until the re-announcement completes. */
  const reannounceCurrentSlowPoint = () => {
    if (!slowCfg || disposed || state !== "calibrating") return;
    if (calStage === "collecting") {
      if (calibrationRawSamples.length >= SAMPLES_PER_POINT) return; // complete
      const grid = fitTargets();
      const def =
        grid[Math.min(calibrationStep, grid.length - 1)];
      emitSpeechPaced(
        calibrationStep === 0
          ? { kind: "point", index: 0, name: def.name, ...fitTotalProp() }
          : {
              kind: "point-advance",
              completedIndex: calibrationStep - 1,
              nextName: def.name,
              ...fitTotalProp(),
            }
      );
    } else if (calStage === "validating") {
      if (!fit) return;
      const grid = fitTargets();
      const def =
        grid[Math.min(validationStep, grid.length - 1)];
      emitSpeechPaced({
        kind: "validation-point",
        index: validationStep,
        name: def.name,
        ...fitTotalProp(),
      });
    } else if (calStage === "independent-validating") {
      if (!fit) return;
      const def =
        PEEKR_INDEPENDENT_VALIDATION_TARGETS[
          Math.min(
            independentValidationStep,
            PEEKR_INDEPENDENT_VALIDATION_TARGETS.length - 1
          )
        ];
      emitSpeechPaced({
        kind: "independent-validation-point",
        index: independentValidationStep,
        name: def.name,
      });
    }
    // positioning: face events re-establish stability on their own.
  };

  /** Phase 17.1/T4: bootstrap mapping for the provisional cursor. Uses ONLY
   *  the real fit math on the points collected so far; kept only when
   *  finite AND defensibly close (the same residual gate as a final fit).
   *  Never labeled calibrated or accurate — `provisional: true` only. */
  const updateProvisionalFit = () => {
    if (!slowCfg || !slowCfg.provisionalCursor) return;
    if (calibrationFitSamples.length < 4) return; // ≥4 completed points (T4)
    try {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const p = fitCalibration(calibrationFitSamples, calibrationMath(), viewport);
      const diag = Math.hypot(viewport.width, viewport.height);
      // Phase 17.2: a bootstrap mapping whose predictions for the points
      // collected SO FAR fall outside this window is not defensible — no
      // cursor is invented from it (same invariant as the final fit).
      const defensible = calibrationFitSamples.every(({ raw }) => {
        try {
          const px = calibrationMath().moveCalibratedDot(
            raw[0],
            raw[1],
            p.distToScreen,
            p.xIntercept,
            p.yIntercept,
            p.affine
          );
          if (!px || px.length < 2 || ![px[0], px[1]].every(Number.isFinite)) return false;
          const [vx, vy] = screenPxToViewportPx(px, viewport);
          return (
            [vx, vy].every(Number.isFinite) &&
            vx >= 0 &&
            vx <= viewport.width &&
            vy >= 0 &&
            vy <= viewport.height
          );
        } catch {
          return false;
        }
      });
      provisionalFit =
        Number.isFinite(p.residualPx) &&
        p.residualPx <= diag * RESIDUAL_FAIL_RATIO &&
        defensible
          ? p
          : null;
    } catch {
      provisionalFit = null;
    }
  };

  /** Commit the CURRENT point's samples and advance the flow. Legacy: called
   *  the instant the 30th sample arrives. Slow: also gated by min-display
   *  (pendingAdvanceAt, watchdog-fired). Extracted so both paths share the
   *  byte-identical evidence/fit/verdict logic. */
  const commitCompletedPoint = () => {
    // Phase 16.3/T3: compute the point's summary BEFORE the raws are
    // discarded — the mean is the exact fit input; median/MAD give the
    // robust view that distinguishes a responsive model from a stuck one.
    const meanX =
      calibrationRawSamples.reduce((s, d) => s + d[0], 0) / calibrationRawSamples.length;
    const meanY =
      calibrationRawSamples.reduce((s, d) => s + d[1], 0) / calibrationRawSamples.length;
    const medX = medianOf(calibrationRawSamples.map((d) => d[0]));
    const medY = medianOf(calibrationRawSamples.map((d) => d[1]));
    const targetDef = fitTargets()[calibrationStep];
    calibrationFitSamples.push({
      raw: [meanX, meanY],
      target: { ...targetDef },
    });
    calibrationPointSummaries.push({
      index: calibrationStep,
      name: targetDef.name,
      target: { x: targetDef.x, y: targetDef.y },
      targetViewportPx: {
        x: targetDef.x * window.innerWidth,
        y: targetDef.y * window.innerHeight,
      },
      acceptedSamples: calibrationRawSamples.length,
      meanRaw: { x: meanX, y: meanY },
      medianRaw: { x: medX, y: medY },
      madRaw: {
        x: madOf(calibrationRawSamples.map((d) => d[0]), medX),
        y: madOf(calibrationRawSamples.map((d) => d[1]), medY),
      },
      mappedViewportPx: null, // filled when the fit runs
      residualPx: null,
    });
    calibrationRawSamples = [];
    calibrationStep += 1;
    pendingAdvanceAt = 0;
    // the next target just appeared: arm its settle window
    calibrationSettleUntil = Date.now() + settleMs();
    const nextName = fitTargets()[calibrationStep]?.name ?? null;
    const advanceEvent: GuidanceEvent = {
      kind: "point-advance",
      completedIndex: calibrationStep - 1,
      nextName,
      ...fitTotalProp(),
    };
    if (slowCfg) {
      // Phase 17.1/T3: the NEXT point starts only after this announcement
      // finishes (or times out) — samples of the upcoming point stay gated.
      emitSpeechPaced(advanceEvent);
    } else {
      // Phase 17/T5: spoken advance — only AFTER this point's required
      // samples were actually accepted (never before the data exists).
      emitGuidance(advanceEvent);
    }
    if (calibrationStep >= fitTargets().length) {
      // Phase 16.3/T7: "fitting" is a real (if brief) stage — surface it
      // before the synchronous fit runs so the state machine is honest.
      calStage = slowCfg ? "fitting" : calStage;
      setStatus({
        state: "calibrating",
        message: "Fitting calibration…",
        calibration: currentCalibrationStatus(),
      });
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      fit = fitCalibration(calibrationFitSamples, calibrationMath(), viewport);
      // Phase 16.3/T3: map EVERY point's fit input through the REAL
      // mapping path (moveCalibratedDot + screen→viewport conversion) —
      // this per-point predicted-vs-expected table is the evidence that
      // classifies a failed calibration, and it is recorded even when
      // the fit is about to be rejected.
      for (const point of calibrationPointSummaries) {
        const sample = calibrationFitSamples[point.index];
        try {
          const px = calibrationMath().moveCalibratedDot(
            sample.raw[0],
            sample.raw[1],
            fit.distToScreen,
            fit.xIntercept,
            fit.yIntercept,
            fit.affine
          );
          const [vx, vy] = screenPxToViewportPx(px ?? [], viewport);
          if ([vx, vy].every(Number.isFinite)) {
            point.mappedViewportPx = { x: vx, y: vy };
            point.residualPx = Math.hypot(
              vx - point.targetViewportPx.x,
              vy - point.targetViewportPx.y
            );
          }
        } catch {
          /* mapping threw for this point — leave the values absent */
        }
      }
      // Honest post-fit classification (Phase 16.2/D-D): the residual is
      // the LIVE selection-path error (viewport basis, via the real
      // mapping) — a non-finite or over-threshold residual means the
      // mapping cannot aim at any control, so calibration FAILS with a
      // recovery instruction instead of claiming ON.
      // Phase 17.2: a fit is ALSO unusable when its own predictions for
      // the calibration targets land OUTSIDE this window — such a mapping
      // cannot aim at anything the user can see (the field evidence: an
      // "accepted" fit mapping top-left to −144px). The mean residual
      // alone admitted it (244px < 15%·diag on a 1530×730 viewport);
      // in-viewport predictions are a correctness invariant, not a tuned
      // threshold.
      const outOfViewportPoints = calibrationPointSummaries.filter(
        (p) =>
          p.mappedViewportPx !== null &&
          (p.mappedViewportPx.x < 0 ||
            p.mappedViewportPx.x > viewport.width ||
            p.mappedViewportPx.y < 0 ||
            p.mappedViewportPx.y > viewport.height)
      );
      const diag = Math.hypot(window.innerWidth, window.innerHeight);
      const residualOk = Number.isFinite(fit.residualPx);
      const residualPx = residualOk ? Math.round(fit.residualPx) : null;
      if (
        !residualOk ||
        fit.residualPx > diag * RESIDUAL_FAIL_RATIO ||
        outOfViewportPoints.length > 0
      ) {
        const cause =
          outOfViewportPoints.length > 0
            ? `${outOfViewportPoints.length} of ${calibrationPointSummaries.length} target positions map outside this window${
                residualPx !== null ? ` (~${residualPx}px mean error)` : ""
              }`
            : residualPx !== null
              ? `~${residualPx}px mean error`
              : "";
        lastCalibrationFitDiagnostic = {
          distToScreen: fit.distToScreen,
          xIntercept: fit.xIntercept,
          yIntercept: fit.yIntercept,
          meanResidualPx: residualPx,
          heldOut: fit.heldOut,
          rejected: true,
          rejectionReason: cause || "residual over threshold",
          modelType: fit.modelType,
          gains: fit.gains,
          crossAxis: fit.crossAxis,
          conditioning: fit.conditioning,
          conditionNumber: fit.conditionNumber,
          outOfViewportCount: outOfViewportPoints.length,
        };
        fit = null; // an unusable mapping is never used for gaze
        provisionalFit = null;
        calStage = null;
        state = "invalid";
        setStatus({
          state: "invalid",
          message: `Calibration could not produce a usable mapping${
            cause ? ` (${cause})` : ""
          }. Improve lighting, sit steady facing the camera, then press Recalibrate to try again.`,
          target: null,
          ...(buildCalibrationDiagnostics()
            ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
            : {}),
        });
        // Phase 17/T6: honest failure speech AFTER the real verdict —
        // never a success claim over an unusable mapping. Generic phrase
        // (no raw pixel diagnostics spoken to end users).
        emitGuidance({ kind: "calibration-failed" });
        return;
      }
      lastCalibrationFitDiagnostic = {
        distToScreen: fit.distToScreen,
        xIntercept: fit.xIntercept,
        yIntercept: fit.yIntercept,
        meanResidualPx: residualPx,
        heldOut: fit.heldOut,
        rejected: false,
        rejectionReason: null,
        modelType: fit.modelType,
        gains: fit.gains,
        crossAxis: fit.crossAxis,
        conditioning: fit.conditioning,
        conditionNumber: fit.conditionNumber,
        outOfViewportCount: 0,
      };
      // Phase 17.2: the fit is accepted but NOT yet verified — the outcome
      // stays null until the validation pass concludes (legacy: null forever).
      validationOutcome = null;
      // Phase 17.1/T5: the slow flow VERIFIES the accepted mapping against
      // the real screen positions before enabling gaze interaction.
      if (slowCfg?.validation) {
        beginValidation();
        return;
      }
      state = "running";
      calStage = null;
      lastGazePointAt = 0;
      // Honest residual advisory — a genuinely poor-but-usable fit is
      // surfaced as a warning the user can act on (Recalibrate).
      const imprecise = residualOk && fit.residualPx > diag * RESIDUAL_WARN_RATIO;
      setStatus({
        state: "running",
        message: imprecise
          ? `Gaze Control is on — but calibration was imprecise (~${residualPx ?? "∞"}px off). Selections may miss; consider Recalibrate.`
          : "Gaze Control is on. Calibration complete.",
        target: null,
        ...(buildCalibrationDiagnostics()
          ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
          : {}),
      });
      // Phase 17/T6: success is spoken only here — the production fit
      // accepted the mapping (residual gate passed). The imprecise
      // variant is a different, honest phrase (never a clean "success").
      emitGuidance({ kind: "calibration-success", imprecise });
      return;
    }
    if (slowCfg) {
      pointShownAt = Date.now();
      lastNudgeAt = pointShownAt;
    }
    setStatus({
      state: "calibrating",
      calibration: currentCalibrationStatus(),
    });
    // Phase 17.1/T4: the bootstrap cursor can only improve with each point.
    if (slowCfg) updateProvisionalFit();
  };

  /** Phase 17.1/T5: verification stage entry (residual gate already passed). */
  const beginValidation = () => {
    calStage = "validating";
    validationStep = 0;
    validationHits = 0;
    validationStreakSince = 0;
    validationRetries = 0;
    validationDeadlineAt = 0;
    setStatus({
      state: "calibrating",
      message: "Verifying calibration…",
      calibration: currentCalibrationStatus(),
      // Phase 17.2: the accepted fit stays on the record while it is being
      // verified (validated: null = pending) — the panel must never lose
      // the "accepted, not yet verified" distinction mid-flow.
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    // Intro announcement, then the first validation target (speech-paced).
    emitSpeechPaced({ kind: "validation-start" }, () => startValidationPoint(0));
  };

  /** Announce + arm one validation target (speech → reaction → settle). */
  const startValidationPoint = (index: number) => {
    if (disposed || state !== "calibrating") return;
    validationStep = index;
    validationHits = 0;
    validationStreakSince = 0;
    validationDeadlineAt = 0;
    pointShownAt = Date.now();
    lastNudgeAt = pointShownAt;
    const def = fitTargets()[index];
    setStatus({
      state: "calibrating",
      message: `Verifying point ${index + 1} of ${fitTargets().length}…`,
      calibration: currentCalibrationStatus(),
      // Phase 17.2: keep the accepted (still unverified) fit on the record
      // through every verification step.
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    emitSpeechPaced({ kind: "validation-point", index, name: def.name, ...fitTotalProp() });
  };

  /** One validation attempt ran out of time: honest retry on the SAME
   *  target, or overall failure once retries are exhausted (T5). */
  const failValidationAttempt = () => {
    const v = slowCfg?.validation;
    if (!v) return;
    validationDeadlineAt = 0;
    validationRetries += 1;
    if (validationRetries > v.maxRetriesPerPoint) {
      // The mapping could not be verified — gaze interaction stays
      // unavailable and the fit is discarded (same recovery message as a
      // residual-gated failure; never a success claim).
      validationOutcome = false; // accepted fit, FAILED verification
      fit = null;
      provisionalFit = null;
      calStage = null;
      state = "invalid";
      setStatus({
        state: "invalid",
        message:
          "Calibration could not be verified against the screen targets. Improve lighting, sit steady facing the camera, then press Recalibrate to try again.",
        target: null,
        ...(buildCalibrationDiagnostics()
          ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
          : {}),
      });
      emitGuidance({ kind: "calibration-failed" });
      return;
    }
    // Honest retry announcement, then the SAME target again (never skip).
    emitSpeechPaced({ kind: "validation-point-failed", index: validationStep }, () =>
      startValidationPoint(validationStep)
    );
  };

  /** All 9 calibration-position targets verified: hand off to the
   *  independent held-out pass (Phase 17.5) or — when it is disabled —
   *  enable gaze over the accepted mapping (17.4-era terminal success). */
  const finalizeValidationSuccess = () => {
    validationOutcome = true; // every CALIBRATION-POSITION target verified
    if (slowCfg?.independentValidation && fit) {
      beginIndependentValidation();
      return;
    }
    const diag = Math.hypot(window.innerWidth, window.innerHeight);
    const imprecise =
      !!fit && Number.isFinite(fit.residualPx) && fit.residualPx > diag * RESIDUAL_WARN_RATIO;
    state = "running";
    calStage = null;
    provisionalFit = null;
    awaitingSpeech = false;
    validationDeadlineAt = 0;
    acceptFrom = 0;
    lastGazePointAt = 0;
    const residualPx = fit && Number.isFinite(fit.residualPx) ? Math.round(fit.residualPx) : null;
    setStatus({
      state: "running",
      message: imprecise
        ? `Gaze Control is on — but calibration was imprecise (~${residualPx ?? "∞"}px off). Selections may miss; consider Recalibrate.`
        : "Gaze Control is on. Calibration verified.",
      target: null,
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    emitGuidance(
      imprecise
        ? { kind: "calibration-success", imprecise: true }
        : { kind: "validation-success" }
    );
  };

  /** Phase 17.5/T3: independent held-out validation entry. Runs AFTER the
   *  fit-quality gates and the calibration-position verification, over the
   *  SAME accepted fit (never refit from held-out points). Gaze interaction
   *  stays disabled until all four held-out positions pass. */
  const beginIndependentValidation = () => {
    calStage = "independent-validating";
    independentValidationStep = 0;
    independentValidationHits = 0;
    independentValidationStreakSince = 0;
    independentValidationRetries = 0;
    independentValidationDeadlineAt = 0;
    independentValidationMeasured = null;
    setStatus({
      state: "calibrating",
      message: "Checking the calibration at four new positions the fit did not use…",
      calibration: currentCalibrationStatus(),
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    emitSpeechPaced({ kind: "independent-validation-start" }, () =>
      startIndependentValidationPoint(0)
    );
  };

  /** Announce + arm one held-out target (speech → reaction → settle). */
  const startIndependentValidationPoint = (index: number) => {
    if (disposed || state !== "calibrating") return;
    independentValidationStep = index;
    independentValidationHits = 0;
    independentValidationStreakSince = 0;
    independentValidationDeadlineAt = 0;
    independentValidationMeasured = null;
    pointShownAt = Date.now();
    lastNudgeAt = pointShownAt;
    const def = PEEKR_INDEPENDENT_VALIDATION_TARGETS[index];
    setStatus({
      state: "calibrating",
      message: `Checking held-out target ${index + 1} of ${PEEKR_INDEPENDENT_VALIDATION_TARGETS.length}…`,
      calibration: currentCalibrationStatus(),
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    emitSpeechPaced({ kind: "independent-validation-point", index, name: def.name });
  };

  /** Record the current held-out attempt's outcome evidence (never fabricated
   *  — measured values stay null when no fresh in-viewport data arrived). */
  const recordIndependentPointSummary = (passed: boolean) => {
    const index = Math.min(
      independentValidationStep,
      PEEKR_INDEPENDENT_VALIDATION_TARGETS.length - 1
    );
    const def = PEEKR_INDEPENDENT_VALIDATION_TARGETS[index];
    independentValidationPointSummaries[index] = {
      index,
      name: def.name,
      target: { x: def.x, y: def.y },
      targetViewportPx: { x: def.x * window.innerWidth, y: def.y * window.innerHeight },
      measuredViewportPx: independentValidationMeasured
        ? { x: independentValidationMeasured.x, y: independentValidationMeasured.y }
        : null,
      residualPx: independentValidationMeasured
        ? Math.hypot(
            independentValidationMeasured.x - def.x * window.innerWidth,
            independentValidationMeasured.y - def.y * window.innerHeight
          )
        : null,
      passed,
    };
  };

  /** One held-out attempt ran out of time: honest retry on the SAME target,
   *  or overall failure once retries are exhausted (same documented limits
   *  as the calibration-position verification — never lowered). */
  const failIndependentValidationAttempt = () => {
    const v = slowCfg?.validation;
    if (!v) return;
    independentValidationDeadlineAt = 0;
    independentValidationRetries += 1;
    if (independentValidationRetries > v.maxRetriesPerPoint) {
      // The ACCEPTED mapping did not generalize to a held-out position —
      // gaze interaction stays unavailable and the fit is discarded
      // (honest failure; never a success claim over unverified generalization).
      recordIndependentPointSummary(false);
      independentValidationOutcome = false;
      fit = null;
      provisionalFit = null;
      calStage = null;
      state = "invalid";
      setStatus({
        state: "invalid",
        message:
          "Calibration did not pass the held-out check at the new targets. Improve lighting, sit steady facing the camera, then press Recalibrate to try again.",
        target: null,
        ...(buildCalibrationDiagnostics()
          ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
          : {}),
      });
      emitGuidance({ kind: "independent-validation-failed" });
      return;
    }
    // Honest retry announcement, then the SAME target again (never skip).
    emitSpeechPaced(
      { kind: "independent-validation-point-failed", index: independentValidationStep },
      () => startIndependentValidationPoint(independentValidationStep)
    );
  };

  /** All four held-out positions passed under the accepted fit: enable
   *  gaze. This is the LAST success state — only here does normal gaze
   *  interaction turn on. */
  const finalizeIndependentValidationSuccess = () => {
    const diag = Math.hypot(window.innerWidth, window.innerHeight);
    const imprecise =
      !!fit && Number.isFinite(fit.residualPx) && fit.residualPx > diag * RESIDUAL_WARN_RATIO;
    independentValidationOutcome = true;
    state = "running";
    calStage = null;
    provisionalFit = null;
    awaitingSpeech = false;
    independentValidationDeadlineAt = 0;
    acceptFrom = 0;
    lastGazePointAt = 0;
    const residualPx = fit && Number.isFinite(fit.residualPx) ? Math.round(fit.residualPx) : null;
    setStatus({
      state: "running",
      message: imprecise
        ? `Gaze Control is on — but calibration was imprecise (~${residualPx ?? "∞"}px off). Selections may miss; consider Recalibrate.`
        : "Gaze Control is on. Calibration verified.",
      target: null,
      ...(buildCalibrationDiagnostics()
        ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
        : {}),
    });
    // Held-out pass first (the new evidence), then the existing terminal
    // announcement the UI/tests key on (both honest — success is claimed
    // only now, after ALL required conditions passed).
    emitGuidance({ kind: "independent-validation-success" });
    emitGuidance(
      imprecise
        ? { kind: "calibration-success", imprecise: true }
        : { kind: "validation-success" }
    );
  };

  /** Phase 17.1: the single pacing heartbeat (250ms watchdog). Speech
   *  timeouts, min-display advances, stuck-target nudges, the face-stage
   *  signal-absent fallback and validation timeouts ALL live here — no
   *  extra timers accumulate, and a pause freezes the clock via the
   *  watchdog's own pause gate. */
  const tickSlowPacing = () => {
    if (!slowCfg || state !== "calibrating" || disposed) return;
    const now = Date.now();
    checkSpeechDeadline(); // TTS never called back → proceed on deadline
    if (calStage === "positioning") {
      // T2: no face signal AT ALL within the timeout (e.g. a core without
      // onFace) → proceed with the generic instruction that already played
      // (camera-started + face-instructions; no directional claim invented).
      // Signal present but never ready → keep guiding; never auto-start.
      if (
        faceEventsSeen === 0 &&
        positioningStartedAt !== 0 &&
        now - positioningStartedAt >= slowCfg.faceSignalTimeoutMs
      ) {
        beginPoint0();
      }
      return;
    }
    if (calStage === "collecting") {
      if (pendingAdvanceAt !== 0 && now >= pendingAdvanceAt) {
        pendingAdvanceAt = 0;
        commitCompletedPoint();
        return;
      }
      // T3: stuck-target nudge — only while the current point is short of
      // its samples and actually collecting (never during speech waits).
      if (
        pendingAdvanceAt === 0 &&
        !awaitingSpeech &&
        now >= acceptFrom &&
        calibrationRawSamples.length > 0 &&
        calibrationRawSamples.length < SAMPLES_PER_POINT &&
        now - pointShownAt >= slowCfg.nudgeAfterMs &&
        now - lastNudgeAt >= slowCfg.nudgeAfterMs
      ) {
        lastNudgeAt = now;
        emitGuidance({ kind: "point-nudge", index: calibrationStep });
      }
      return;
    }
    if (calStage === "validating") {
      if (validationDeadlineAt !== 0 && now >= validationDeadlineAt) {
        failValidationAttempt();
      }
      return;
    }
    if (calStage === "independent-validating") {
      if (independentValidationDeadlineAt !== 0 && now >= independentValidationDeadlineAt) {
        failIndependentValidationAttempt();
      }
    }
  };

  const effectivePaused = () => userPaused || autoPaused;

  /**
   * Status emitted when leaving a pause: restores the pre-pause state AS IS
   * (pause never modified it), keeping calibration progress so the panel's
   * corner target stays visible. Recomputing the state from
   * engine.isCalibrating would strand Peekr's ADAPTER-level calibration —
   * the dwell engine never calibrates — and every remaining sample would be
   * dropped at the state gate (gaze dead until a manual recalibration).
   */
  const statusAfterPause = (): PeekrGazeStatus => ({
    state,
    target: lastTarget,
    ...(state === "calibrating"
      ? {
          calibration: currentCalibrationStatus(),
        }
      : {}),
  });

  const resolveTargetId = (point: { x: number; y: number }): string | null => {
    if (opts.getFocusedGazeTargetId) return opts.getFocusedGazeTargetId(point);
    if (typeof document === "undefined") return null;
    const el = document.elementFromPoint(
      point.x * window.innerWidth,
      point.y * window.innerHeight
    ) as HTMLElement | null;
    return el?.closest<HTMLElement>("[data-pfvb-control]")?.dataset.pfvbControl ?? null;
  };

  const onGaze = (gaze: any) => {
    if (!engine || disposed || userPaused || autoPaused) return;
    diagnostics.framesReceived += 1; // Phase 16.1: a result reached us (post-settle)
    // Phase 12/T3: frame-freshness gate. PRIMARY evidence is a presented
    // frame (rVFC fired → lastFramePresentedAt): Peekr's rAF pump re-sends
    // the SAME decoded picture when the camera stalls, so worker output can
    // keep arriving with no new frame — repetition is not evidence of
    // looking, and currentTime may even advance while no frame is presented
    // (browser-dependent), which is why the media clock is only the
    // fallback for elements without rVFC. A stale frame cancels (never
    // completes) the dwell and refreshes NOTHING — no calibration samples,
    // no lastGazeAt (the 600ms stale-gaze watchdog then reports honestly).
    const video = opts.video as RVFCVideo | undefined;
    if (video && typeof video.requestVideoFrameCallback === "function") {
      if (Date.now() - lastFramePresentedAt > FROZEN_GAZE_FRAME_MS) {
        diagnostics.droppedStaleFrame += 1;
        engine.updateDwell(null, 0, Date.now());
        clearGazePoint(true);
        return;
      }
    } else {
      // Fallback: only a finite media clock can be checked — a video element
      // with no clock (test fakes) leaves the gate inert rather than
      // dropping frames.
      const ct = video?.currentTime;
      if (typeof ct === "number" && Number.isFinite(ct)) {
        if (ct !== lastGazeVideoTime) {
          lastGazeVideoTime = ct;
          lastGazeFrameFreshAt = Date.now();
        } else if (Date.now() - lastGazeFrameFreshAt > FROZEN_GAZE_FRAME_MS) {
          diagnostics.droppedStaleFrame += 1;
          engine.updateDwell(null, 0, Date.now());
          clearGazePoint(true);
          return;
        }
      }
    }
    if (state === "calibrating") {
      // Phase 17.1/T2: while positioning there is no target and no sample
      // collection at all — face evidence flows through onFace only.
      if (slowCfg && calStage === "positioning") return;
      // Phase 16.2 (D-C): settle window — frames arriving while the user is
      // still moving toward the CURRENT target are transition contamination,
      // not evidence about that target (upstream's 1s calibrationDotReady).
      // settleMs 0 disables the window entirely (test drivers; also immune
      // to clock rewinds). Dropped frames refresh nothing (not even
      // lastGazeAt): only accepted samples are calibration evidence.
      if (settleMs() > 0 && Date.now() < calibrationSettleUntil) {
        diagnostics.droppedSettle += 1;
        return;
      }
      // Phase 17.1/T3: speech/reaction gate — samples may only be accepted
      // after the current point's instruction FINISHED plus the reaction
      // delay (counted as settle drops: pre-acceptance transition frames).
      if (slowCfg && (awaitingSpeech || Date.now() < acceptFrom)) {
        diagnostics.droppedSettle += 1;
        return;
      }
      // calibration sampling: the adapter collects Peekr's RAW output while
      // the panel shows the target; the fit runs after all 9 corners.
      const cpu = gaze?.output?.cpuData ?? gaze?.output?.data;
      if (!cpu || cpu.length < 2 || ![cpu[0], cpu[1]].every(Number.isFinite)) {
        diagnostics.droppedInvalidCoord += 1;
        return;
      }
      if (slowCfg && calStage === "validating" && fit) {
        // Phase 17.1/T5: verification sampling — map through the ACCEPTED
        // fit and measure the distance to the current validation target.
        // Freshness gates above still apply; frames do NOT count toward
        // collection evidence (validationHits only).
        const v = slowCfg.validation;
        if (!v) return;
        const grid = fitTargets();
        const def =
          grid[Math.min(validationStep, grid.length - 1)];
        const targetPx = {
          x: def.x * window.innerWidth,
          y: def.y * window.innerHeight,
        };
        let vpx: number[];
        try {
          vpx = calibrationMath().moveCalibratedDot(
            cpu[0],
            cpu[1],
            fit.distToScreen,
            fit.xIntercept,
            fit.yIntercept,
            fit.affine
          );
        } catch {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        if (!vpx || vpx.length < 2 || ![vpx[0], vpx[1]].every(Number.isFinite)) {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        const [vvx, vvy] = screenPxToViewportPx(vpx, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        if (![vvx, vvy].every(Number.isFinite)) {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        lastGazeAt = Date.now(); // fresh verification frame
        // The ACCEPTED mapping (not provisional) — honest `provisional` flag.
        if (opts.emitGazePoint && Date.now() - lastGazePointAt >= GAZE_POINT_EMIT_MS) {
          lastGazePointAt = Date.now();
          lastGazePoint = {
            x: vvx / window.innerWidth,
            y: vvy / window.innerHeight,
            outOfViewport:
              vvx < 0 ||
              vvx > window.innerWidth ||
              vvy < 0 ||
              vvy > window.innerHeight,
          };
        }
        const radius =
          v.radiusRatio * Math.hypot(window.innerWidth, window.innerHeight);
        const dist = Math.hypot(vvx - targetPx.x, vvy - targetPx.y);
        if (dist <= radius) {
          if (validationHits === 0) validationStreakSince = Date.now();
          validationHits += 1;
        } else {
          validationHits = 0; // consecutive-only (a miss breaks the streak)
          validationStreakSince = 0;
        }
        const verified =
          validationHits >= v.hitsRequired &&
          Date.now() - validationStreakSince >= v.minHoldMs;
        setStatus({
          state: "calibrating",
          message: `Verifying point ${validationStep + 1} of ${grid.length}…`,
          calibration: currentCalibrationStatus(),
          ...(lastGazePoint ? { gazePoint: lastGazePoint } : {}),
        });
        if (verified) {
          validationDeadlineAt = 0;
          validationRetries = 0; // a passed target never inherits retries
          const passedIndex = validationStep;
          emitSpeechPaced({ kind: "validation-point-ok", index: passedIndex }, () => {
            if (passedIndex + 1 >= grid.length) {
              finalizeValidationSuccess();
            } else {
              startValidationPoint(passedIndex + 1);
            }
          });
        }
        return;
      }
      if (slowCfg && calStage === "independent-validating" && fit) {
        // Phase 17.5/T3: held-out verification sampling — map through the
        // ACCEPTED fit (NEVER refit from held-out points) and measure the
        // distance to the current INDEPENDENT target. Freshness gates above
        // still apply; off-viewport mapped coordinates can never count as
        // alignment (T3/T4). Frames do NOT count toward collection evidence.
        const v = slowCfg.validation;
        if (!v) return;
        const def =
          PEEKR_INDEPENDENT_VALIDATION_TARGETS[
            Math.min(independentValidationStep, PEEKR_INDEPENDENT_VALIDATION_TARGETS.length - 1)
          ];
        const targetPx = {
          x: def.x * window.innerWidth,
          y: def.y * window.innerHeight,
        };
        let vpx: number[];
        try {
          vpx = calibrationMath().moveCalibratedDot(
            cpu[0],
            cpu[1],
            fit.distToScreen,
            fit.xIntercept,
            fit.yIntercept,
            fit.affine
          );
        } catch {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        if (!vpx || vpx.length < 2 || ![vpx[0], vpx[1]].every(Number.isFinite)) {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        const [vvx, vvy] = screenPxToViewportPx(vpx, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        if (![vvx, vvy].every(Number.isFinite)) {
          diagnostics.droppedInvalidCoord += 1;
          return;
        }
        // T3: an off-viewport mapped position is not alignment evidence —
        // it cannot count toward the hold streak (and never fabricates a
        // hit on an interior held-out target).
        if (vvx < 0 || vvx > window.innerWidth || vvy < 0 || vvy > window.innerHeight) {
          diagnostics.droppedInvalidCoord += 1;
          independentValidationHits = 0;
          independentValidationStreakSince = 0;
          return;
        }
        lastGazeAt = Date.now(); // fresh held-out frame
        independentValidationMeasured = { x: vvx, y: vvy };
        // The ACCEPTED mapping (not provisional) — honest `provisional` flag.
        if (opts.emitGazePoint && Date.now() - lastGazePointAt >= GAZE_POINT_EMIT_MS) {
          lastGazePointAt = Date.now();
          lastGazePoint = {
            x: vvx / window.innerWidth,
            y: vvy / window.innerHeight,
            outOfViewport: false,
          };
        }
        const radius =
          v.radiusRatio * Math.hypot(window.innerWidth, window.innerHeight);
        const dist = Math.hypot(vvx - targetPx.x, vvy - targetPx.y);
        if (dist <= radius) {
          if (independentValidationHits === 0) independentValidationStreakSince = Date.now();
          independentValidationHits += 1;
        } else {
          independentValidationHits = 0; // consecutive-only (a miss breaks the streak)
          independentValidationStreakSince = 0;
        }
        const verified =
          independentValidationHits >= v.hitsRequired &&
          Date.now() - independentValidationStreakSince >= v.minHoldMs;
        setStatus({
          state: "calibrating",
          message: `Checking held-out target ${independentValidationStep + 1} of ${PEEKR_INDEPENDENT_VALIDATION_TARGETS.length}…`,
          calibration: currentCalibrationStatus(),
          ...(lastGazePoint ? { gazePoint: lastGazePoint } : {}),
        });
        if (verified) {
          independentValidationDeadlineAt = 0;
          independentValidationRetries = 0; // a passed target never inherits retries
          recordIndependentPointSummary(true);
          const passedIndex = independentValidationStep;
          emitSpeechPaced(
            { kind: "independent-validation-point-ok", index: passedIndex },
            () => {
              if (passedIndex + 1 >= PEEKR_INDEPENDENT_VALIDATION_TARGETS.length) {
                finalizeIndependentValidationSuccess();
              } else {
                startIndependentValidationPoint(passedIndex + 1);
              }
            }
          );
        }
        return;
      }
      // Phase 17.1/T4: provisional cursor while collecting (real mapping
      // math over the partial fit, honest flag, throttled — never labeled
      // calibrated or accurate; disappears the moment the fit is unusable).
      if (
        slowCfg &&
        calStage === "collecting" &&
        opts.emitGazePoint &&
        slowCfg.provisionalCursor &&
        provisionalFit &&
        Date.now() - lastGazePointAt >= GAZE_POINT_EMIT_MS
      ) {
        lastGazePointAt = Date.now();
        try {
          const ppx = calibrationMath().moveCalibratedDot(
            cpu[0],
            cpu[1],
            provisionalFit.distToScreen,
            provisionalFit.xIntercept,
            provisionalFit.yIntercept,
            provisionalFit.affine
          );
          if (ppx && ppx.length >= 2 && [ppx[0], ppx[1]].every(Number.isFinite)) {
            const [pvx, pvy] = screenPxToViewportPx(ppx, {
              width: window.innerWidth,
              height: window.innerHeight,
            });
            if ([pvx, pvy].every(Number.isFinite)) {
              lastGazePoint = {
                x: pvx / window.innerWidth,
                y: pvy / window.innerHeight,
                outOfViewport:
                  pvx < 0 ||
                  pvx > window.innerWidth ||
                  pvy < 0 ||
                  pvy > window.innerHeight,
                provisional: true,
              };
            }
          }
        } catch {
          /* provisional cursor is best-effort diagnostics only */
        }
      }
      // Completed but held by min-display: no more samples; just refresh.
      if (slowCfg && pendingAdvanceAt !== 0) {
        setStatus({
          state: "calibrating",
          calibration: currentCalibrationStatus(),
          ...(lastGazePoint ? { gazePoint: lastGazePoint } : {}),
        });
        return;
      }
      calibrationRawSamples.push([cpu[0], cpu[1]]);
      diagnostics.samplesAccepted += 1;
      lastGazeAt = Date.now(); // fresh frame → the stale-gaze watchdog must not fire
      if (calibrationRawSamples.length >= SAMPLES_PER_POINT) {
        // Phase 17.1/T3: the completed point keeps its target on screen
        // until minDisplayMs elapsed — the watchdog commits it at the
        // deadline (one active target, held honestly).
        if (slowCfg && Date.now() - pointShownAt < slowCfg.minDisplayMs) {
          pendingAdvanceAt = pointShownAt + slowCfg.minDisplayMs;
          setStatus({
            state: "calibrating",
            calibration: currentCalibrationStatus(),
            ...(lastGazePoint ? { gazePoint: lastGazePoint } : {}),
          });
          return;
        }
        commitCompletedPoint();
        return;
      }
      // Phase 16.3/T7: progress must always correspond to accepted work —
      // emit the live per-point status on every accepted sample (settling
      // shows as its own phase until the window expires).
      setStatus({
        state: "calibrating",
        calibration: currentCalibrationStatus(),
        ...(slowCfg && lastGazePoint ? { gazePoint: lastGazePoint } : {}),
      });
      return;
    }
    if (state !== "running" || !fit) return;

    // calibrated screen point (px), clamped to the viewport
    const raw = gaze?.output?.cpuData ?? gaze?.output?.data;
    if (!raw || raw.length < 2 || ![raw[0], raw[1]].every(Number.isFinite)) {
      diagnostics.droppedInvalidCoord += 1;
      engine.updateDwell(null, 0, Date.now()); // invalid frame → cancel dwell
      clearGazePoint(true);
      return;
    }
    pipelineDiagnostics.gazeCoordsProduced = true;
    let px: number[];
    try {
      px = calibrationMath().moveCalibratedDot(
        raw[0],
        raw[1],
        fit.distToScreen,
        fit.xIntercept,
        fit.yIntercept,
        fit.affine
      );
    } catch {
      // One bad mapping is one INVALID frame: cancel the dwell (never freeze
      // it) and do NOT refresh the watchdog — a frozen dwell must never be
      // able to complete across a stretch of unusable frames (Phase 9/D1).
      diagnostics.droppedInvalidCoord += 1;
      engine.updateDwell(null, 0, Date.now());
      return;
    }
    if (!px || px.length < 2 || ![px[0], px[1]].every(Number.isFinite)) {
      // The mapping produced a non-finite point (e.g. degenerate viewport):
      // it cannot aim a dwell either — same treatment as an invalid frame.
      diagnostics.droppedInvalidCoord += 1;
      engine.updateDwell(null, 0, Date.now());
      clearGazePoint(true);
      return;
    }
    pipelineDiagnostics.calibratedCoordsProduced = true;
    lastGazeAt = Date.now(); // ONLY a valid, finite, mapped frame refreshes the watchdog
    // Phase 16.2 (D-A): the vendored mapping emits SCREEN px; everything
    // downstream (hit-testing, dwell, the panel) lives in the VIEWPORT.
    // Convert here — the single boundary where the two bases meet.
    const [vx, vy] = screenPxToViewportPx(px, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    if (![vx, vy].every(Number.isFinite)) {
      diagnostics.droppedInvalidCoord += 1;
      engine.updateDwell(null, 0, Date.now());
      clearGazePoint(true);
      return;
    }
    const nx = Math.min(0.99, Math.max(0.01, vx / window.innerWidth));
    const ny = Math.min(0.99, Math.max(0.01, vy / window.innerHeight));
    // Phase 17.2: an off-viewport prediction is still RESOLVED (through the
    // clamp, keeping the bounded-coordinate contract G5 pins) so the
    // diagnostic recorder sees it — but it can never enter the dwell or
    // announce a target below: clamping must not turn a wrong mapping into
    // a plausible edge hit ("Looking at:" stays honest; no false selection).
    const offViewport =
      vx < 0 || vx > window.innerWidth || vy < 0 || vy > window.innerHeight;
    // Phase 16.2/T6: opt-in local diagnostic — the UNCLAMPED mapped point
    // (viewport fractions), throttled, never invented or smoothed. The
    // dwell path above still uses the clamped point (absurd model output
    // can never reach the DOM).
    let gazePointEmitted = false;
    if (opts.emitGazePoint && Date.now() - lastGazePointAt >= GAZE_POINT_EMIT_MS) {
      lastGazePointAt = Date.now();
      lastGazePoint = {
        x: vx / window.innerWidth,
        y: vy / window.innerHeight,
        outOfViewport: offViewport,
      };
      gazePointEmitted = true;
      pipelineDiagnostics.cursorRendered = !offViewport;
      pipelineDiagnostics.cursorMovementUpdated = true;
      pipelineDiagnostics.cursorUpdatesCount = (pipelineDiagnostics.cursorUpdatesCount ?? 0) + 1;
    }
    const resolvedId = resolveTargetId({ x: nx, y: ny });
    const rawTargetId = offViewport ? null : resolvedId;

    // Post-activation lockout: the target that just fired cannot re-arm until
    // the user has genuinely looked away (preventing single-frame jitter from re-arming).
    if (activatedTargetId !== null) {
      if (rawTargetId === activatedTargetId) {
        nonTargetFramesSinceActivation = 0;
      } else {
        nonTargetFramesSinceActivation += 1;
        if (nonTargetFramesSinceActivation >= REQUIRED_LEAVE_FRAMES) {
          activatedTargetId = null;
          nonTargetFramesSinceActivation = 0;
        }
      }
    }

    const targetId = (activatedTargetId !== null && rawTargetId === activatedTargetId)
      ? null
      : rawTargetId;

    // Phase 9/L2: 0.9 is a PLACEHOLDER, not a measured probability. Peekr's
    // core emits only raw [x, y] — no confidence head, no quality score (see
    // docs L2). It exists solely to pass the engine's minConfidence gate for
    // every frame that reached here; invalid frames never arrive (they are
    // cancelled above). Never treat it as evidence of prediction quality.
    // Phase 17/T7: spoken target feedback is TRANSITION-only — announced
    // when gaze ENTERS a target (never re-spoken while it stays there).
    if (targetId !== null && targetId !== lastGuidanceTargetId) {
      emitGuidance({ kind: "dwell-target" });
    }
    lastGuidanceTargetId = targetId;
    const intent = engine.updateDwell(targetId, 0.9, Date.now());
    if (intent) {
      isProgrammaticActivation = true;
      let outcome: ReturnType<typeof handlePeekrDwellIntent>;
      try {
        outcome = handlePeekrDwellIntent(intent, {
          getFocusedGazeTargetId: () => intent.targetId,
          dispatch: (event) => dispatchControlEvent(event, { execute: true }),
          activateDomTarget: activateDomControlTarget,
        });
      } finally {
        isProgrammaticActivation = false;
      }
      // Phase 17/T7: selection speech ONLY after the dwell completed and
      // the pipeline actually decided — success after dispatch, an honest
      // "not selected" after a refusal (never before validation).
      emitGuidance({ kind: "dwell-done", success: outcome.action === "dispatched" });
      if (outcome.action === "dispatched") {
        activatedTargetId = intent.targetId;
        nonTargetFramesSinceActivation = 0;
        setStatus({
          state: "running",
          target: intent.targetId,
          lastEvent: outcome.reason,
          ...(opts.emitGazePoint ? { gazePoint: lastGazePoint } : {}),
        });
      } else {
        setStatus({
          state: "running",
          target: null,
          message: outcome.reason,
          lastEvent: outcome.reason,
          ...(opts.emitGazePoint ? { gazePoint: lastGazePoint } : {}),
        });
      }
    } else if (targetId !== lastTarget || gazePointEmitted) {
      setStatus({
        state: "running",
        target: targetId,
        ...(opts.emitGazePoint ? { gazePoint: lastGazePoint } : {}),
      });
    }
  };

  // stale-gaze watchdog: no fresh gaze → cancel dwell honestly
  const startWatchdog = () => {
    if (watchdog !== null) return;
    watchdog = setInterval(() => {
      if (!engine || disposed || userPaused || autoPaused) return;
      if (Date.now() - lastGazeAt > STALE_GAZE_MS) {
        engine.updateDwell(null, 0, Date.now());
        clearGazePoint(true); // stale pipeline → the cursor must not linger
      }
      // Phase 17.1: the single pacing heartbeat — speech timeouts, min-display
      // advances, nudges, face-stage fallback, validation timeouts. Inert
      // (and pause-gated above) when the slow flow is off.
      tickSlowPacing();
      // Phase 16.1: opt-in throttled stage diagnostics (~500ms) so a stuck
      // calibration visibly shows WHERE the pipeline died (e.g. all-zero
      // counters = results never reached onGaze). Carries calibration +
      // target so the panel's existing lines never flicker.
      if (
        opts.collectDiagnostics &&
        (state === "calibrating" || state === "running") &&
        Date.now() - lastDiagnosticsAt >= 500
      ) {
        lastDiagnosticsAt = Date.now();
        setStatus({
          state,
          target: lastTarget,
          ...(state === "calibrating"
            ? {
                calibration: currentCalibrationStatus(),
              }
            : {}),
          ...(opts.emitGazePoint && lastGazePoint ? { gazePoint: lastGazePoint } : {}),
          diagnostics: { ...diagnostics },
          pipeline: { ...pipelineDiagnostics },
          ...(buildCalibrationDiagnostics()
            ? { calibrationDiagnostics: buildCalibrationDiagnostics() }
            : {}),
        });
      }
    }, 250);
  };

  const stopWatchdog = () => {
    if (watchdog !== null) {
      clearInterval(watchdog);
      watchdog = null;
    }
  };

  /**
   * PRIMARY freshness evidence (Phase 12/T3): while the camera delivers new
   * frames, rVFC fires per presented frame and stamps `lastFramePresentedAt`.
   * When the picture freezes the callback simply stops — the stamp goes
   * stale no matter what `currentTime` does. Fenced by run + disposed (no
   * re-arm after stop/camera loss/restart); canceled in releaseAll.
   */
  const startPresentedFrameWatch = (runId: number) => {
    const video = opts.video as RVFCVideo;
    if (typeof video.requestVideoFrameCallback !== "function") return; // fallback mode
    lastFramePresentedAt = Date.now(); // grace: frames already presenting keep flowing
    const cb = () => {
      if (disposed || runId !== startRunId) return; // consumed — never re-armed
      presentedWatchHandle = null;
      lastFramePresentedAt = Date.now();
      presentedWatchHandle = video.requestVideoFrameCallback!(cb);
    };
    presentedWatchHandle = video.requestVideoFrameCallback(cb);
  };

  const cancelPresentedFrameWatch = () => {
    const video = opts.video as RVFCVideo;
    if (
      presentedWatchHandle !== null &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      video.cancelVideoFrameCallback(presentedWatchHandle);
    }
    presentedWatchHandle = null;
  };

  const releaseAll = () => {
    cancelPresentedFrameWatch(); // no frame callback may outlive this run
    // Peekr attached its own stream to OUR video element — release it here.
    const video = opts.video;
    if (video && video.srcObject) {
      (video.srcObject as MediaStream).getTracks().forEach((track) => {
        track.onended = null; // intentional release — never reports an unexpected failure
        track.stop();
      });
      video.srcObject = null;
    }
    liveStream = null;
    streamsByRun.delete(startRunId); // this run's attribution ends here
    releaseCameraOwnership(GAZE_OWNER);
    disableRemoteModality("gaze"); // never clears another modality's entry
    if (typeof document !== "undefined") {
      document.removeEventListener("mousedown", onUserDirectInput, true);
      document.removeEventListener("keydown", onUserDirectInput, true);
      document.removeEventListener("mousemove", onUserDirectInput, true);
    }
  };

  const onVisibility = () => {
    if (typeof document === "undefined" || disposed || state === "off") return;
    if (document.hidden && !userPaused && (state === "running" || state === "calibrating")) {
      autoPaused = true;
      engine?.updateDwell(null, 0, Date.now()); // discard any partial dwell
      core()?.stopEyeTracking();
      setStatus({ state: "paused", message: "Paused automatically (page hidden)" });
    } else if (!document.hidden && autoPaused && !userPaused) {
      autoPaused = false;
      lastGazeVideoTime = Number.NaN; // freshness gate re-arms (Phase 11)
      lastGazeFrameFreshAt = 0;
      lastFramePresentedAt = Date.now(); // grace: first presented frames post-restore
      core()?.runEyeTracking();
      setStatus(statusAfterPause());
    }
  };

  /**
   * Camera disconnection (Phase 8): Peekr's inference stops delivering gaze
   * frames when the track dies, so no timeout or counter would notice — the
   * track's OWN `ended` event is the only reliable signal. Fences: `disposed`
   * covers intentional stop (and this handler's own teardown); the runId
   * bound at attach time means an OLDER run's track can never report against
   * a newer run. Teardown mirrors stop() but ends in an honest error state.
   */
  const onCameraLost = (runId: number) => {
    if (disposed || cameraLostHandled || runId !== startRunId) return;
    cameraLostHandled = true;
    // Phase 17: announce the loss while the guidance gate still allows it
    // (interrupt phrase — supersedes any queued setup instruction).
    emitGuidance({ kind: "camera-lost" });
    disposed = true; // teardown: no gaze, no watchdog, no stale dwell
    userPaused = false;
    autoPaused = false;
    stopWatchdog();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
    try {
      core()?.stopEyeTracking();
    } catch {
      /* best-effort */
    }
    releaseAll(); // stops tracks, releases ownership, disables the modality
    engine = null;
    fit = null;
    lastGazePoint = null;
    state = "error";
    setStatus({ state: "error", message: CAMERA_LOST_MESSAGE });
  };

  return {
    async start() {
      if (state === "running" || state === "starting" || state === "calibrating") return;
      // Monotonic run token. stop() alone cannot fence an in-flight start():
      // a restart resets `disposed`, so a resumed predecessor would pass every
      // disposed-check and resurrect itself over the newer run — re-enabling
      // the gaze modality, jumping to "calibrating", leaking a watchdog
      // interval, and overwriting status after stop. Every await below is
      // followed by this check; the loser releases only what it still owns.
      const runId = ++startRunId;
      disposed = false;
      userPaused = false;
      autoPaused = false;
      cameraLostHandled = false;
      streamsByRun = new Map(); // prune dead runs; in-flight attaches re-add
      calibrationStep = 0;
      calibrationRawSamples = [];
      calibrationFitSamples = [];
      calibrationSettleUntil = Date.now() + settleMs(); // first target also settles
      resetCalibrationEvidence(); // Phase 16.3: fresh run → no prior evidence
      lastGazePoint = null; // a fresh run never shows a predecessor's point
      lastGazePointAt = 0;
      activatedTargetId = null;
      nonTargetFramesSinceActivation = 0;
      isProgrammaticActivation = false;
      resetDiagnostics(); // Phase 16.1: fresh pipeline for a fresh run
      faceEvaluator.reset(); // Phase 17: fresh run → no prior face history
      lastGuidanceTargetId = null;

      // Settings gate FIRST — disabled gaze mode never touches the camera.
      if (!opts.getEnabled()) {
        state = "error";
        setStatus({
          state: "error",
          message: "Gaze Control is turned off in settings. Turn it on to start.",
        });
        return;
      }

      // Explicit ownership handoff — never steal PathFinder's/Gesture's camera.
      if (!acquireCameraOwnership(GAZE_OWNER, "front")) {
        const owner = getCameraOwner();
        state = "error";
        setStatus({
          state: "error",
          message: `Camera is in use by ${owner?.owner ?? "another feature"}. Stop it, then start Gaze Control.`,
        });
        return;
      }

      // Ownership is exclusive from here: a stream still attached to our
      // element is stale (a predecessor's late attach) — release it so this
      // run initializes from a clean element.
      if (opts.video.srcObject) {
        (opts.video.srcObject as MediaStream).getTracks().forEach((track) => track.stop());
        opts.video.srcObject = null;
      }

      state = "starting";
      setStatus({ state: "starting", message: "Loading gaze engine and camera…" });

      let loadedCore: PeekrCoreLike | null = null;
      /**
       * Cleanup for a start() that LOST ITS RACE (stopped mid-flight, or
       * superseded by a newer start()). Three fences, all required:
       *  - A DIFFERENT feature owning the camera → touch nothing at all.
       *  - ATTRIBUTED (core reported onStream): stop ONLY the stream this
       *    run acquired — a newer run's in-flight stream can never be
       *    mistaken for ours (Phase 12/T5 defect: the old heuristic stopped
       *    whatever sat on the element, killing the NEWER run's camera when
       *    it had not yet recorded its liveStream).
       *  - UNATTRIBUTED (legacy heuristic, test fakes without onStream): the
       *    element's stream belongs to no live run — unless we are
       *    superseded with no liveStream, i.e. a newer run is still
       *    initializing and its stream must be left alone.
       * The superseded run stops there: core, engine and status belong to
       * the newer run. Never touches state/status: stop() reported "off".
       */
      const abandonIfUnowned = () => {
        const owner = getCameraOwner();
        if (owner && owner.owner !== GAZE_OWNER) return;
        const mine = streamsByRun.get(runId) ?? null;
        const stale = opts.video.srcObject as MediaStream | null;
        if (mine) {
          if (stale === mine) {
            // Our late attach sits on the element: restore whichever stream
            // actually owns it now (live run's, or the newer run's recorded
            // in-flight stream), else clear for the newer run to attach.
            opts.video.srcObject =
              liveStream ??
              (runId !== startRunId ? (streamsByRun.get(startRunId) ?? null) : null);
          }
          mine.getTracks().forEach((track) => track.stop());
          streamsByRun.delete(runId);
        } else if (!(runId !== startRunId && !liveStream)) {
          if (stale && stale !== liveStream) {
            stale.getTracks().forEach((track) => track.stop());
            opts.video.srcObject = liveStream; // restore the live run's stream (or clear)
          }
        }
        if (runId !== startRunId) return; // superseded: newer run owns core/engine
        if (loadedCore) {
          try {
            loadedCore.stopEyeTracking();
          } catch {
            /* best-effort */
          }
        }
        engine = null;
      };

      try {
        if (opts.loadFaceMeshScript) {
          await opts.loadFaceMeshScript();
        } else {
          await loadFaceMeshScript();
        }
        if (disposed || runId !== startRunId) return; // stopped pre-engine: nothing loaded, nothing to release
        loadedCore = await loadPeekrModules();
        if (disposed || runId !== startRunId) return; // stopped pre-init: Peekr never ran, nothing to release
        const coreModule = loadedCore;

        const canvas = document.createElement("canvas");
        const leftEyeCanvas = document.createElement("canvas");
        leftEyeCanvas.width = 128;
        leftEyeCanvas.height = 128;
        const rightEyeCanvas = document.createElement("canvas");
        rightEyeCanvas.width = 128;
        rightEyeCanvas.height = 128;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const settleTimer = () => {
            if (pendingInitTimeout !== null) {
              clearTimeout(pendingInitTimeout);
              pendingInitTimeout = null;
            }
          };
          const settleOnce = (finish: () => void) => {
            if (settled) return;
            settled = true;
            settleTimer();
            pendingInitAbort = null;
            finish();
          };
          const timeout = setTimeout(() => {
            if (!settled) {
              pendingInitTimeout = null; // it just fired — nothing left to clear
              settleOnce(() => reject(new Error("Peekr init timed out")));
            }
          }, INIT_TIMEOUT_MS);
          pendingInitTimeout = timeout;
          // stop() hook: resolve now so start() reaches its fence and
          // abandons; the 30s timer is cleared by settleOnce above.
          pendingInitAbort = () => settleOnce(resolve);
          coreModule.initEyeTracking({
            video: opts.video,
            canvas,
            leftEyeCanvas,
            rightEyeCanvas,
            onReady: () => {
              settleOnce(resolve);
            },
            onError: (err) => {
              // Prompt camera-failure propagation: the vendored core reports
              // the real gUM rejection here — no 30-second timeout wait.
              if (disposed || runId !== startRunId) return; // dead run: stop() already reported
              settleOnce(() => reject(err as Error));
            },
            onGaze,
            onFace, // Phase 17: local face-positioning evidence (bbox only)
            onDiagnostic: (diag: { kind: string; count?: number; error?: string }) => {
              if (diag.kind === "camera-frame") {
                pipelineDiagnostics.cameraFramesReceived = (pipelineDiagnostics.cameraFramesReceived ?? 0) + 1;
              } else if (diag.kind === "mesh-frame") {
                pipelineDiagnostics.faceMeshFrames += 1;
              } else if (diag.kind === "face-detected") {
                if ((diag.count ?? 0) > 0) {
                  pipelineDiagnostics.faceDetectedFrames += 1;
                  pipelineDiagnostics.faceDetected = true;
                }
              } else if (diag.kind === "eye-landmarks") {
                if ((diag.count ?? 0) > 0) {
                  pipelineDiagnostics.eyeLandmarksDetected = true;
                }
              } else if (diag.kind === "inference-request") {
                pipelineDiagnostics.inferenceRequests = (pipelineDiagnostics.inferenceRequests ?? 0) + 1;
              } else if (diag.kind === "inference-response") {
                pipelineDiagnostics.inferenceResponses = (pipelineDiagnostics.inferenceResponses ?? 0) + 1;
              } else if (diag.kind === "inference-success") {
                pipelineDiagnostics.inferenceSuccesses = (pipelineDiagnostics.inferenceSuccesses ?? 0) + 1;
                pipelineDiagnostics.inferenceResponses = (pipelineDiagnostics.inferenceResponses ?? 0) + 1;
              } else if (diag.kind === "inference-error") {
                pipelineDiagnostics.inferenceErrors = (pipelineDiagnostics.inferenceErrors ?? 0) + 1;
                pipelineDiagnostics.inferenceResponses = (pipelineDiagnostics.inferenceResponses ?? 0) + 1;
                pipelineDiagnostics.workerError = diag.error;
              } else if (diag.kind === "valid-gaze-output") {
                pipelineDiagnostics.validGazeOutputs = (pipelineDiagnostics.validGazeOutputs ?? 0) + 1;
                pipelineDiagnostics.gazeCoordsProduced = true;
              } else if (diag.kind === "invalid-gaze-output") {
                pipelineDiagnostics.invalidGazeOutputs = (pipelineDiagnostics.invalidGazeOutputs ?? 0) + 1;
              } else if (diag.kind === "gaze-callback-emitted") {
                pipelineDiagnostics.gazeCallbacksEmitted = (pipelineDiagnostics.gazeCallbacksEmitted ?? 0) + 1;
              } else if (diag.kind === "gaze-frame") {
                pipelineDiagnostics.gazeCoordsProduced = true;
              } else if (diag.kind === "worker-error") {
                pipelineDiagnostics.workerError = diag.error;
              }
            },
            onStream: (s: MediaStream) => {
              // Attribution: record while THIS run is live. A DEAD run's
              // late stream is stopped on arrival — nothing waits to abandon
              // it (stop() may have already resolved the init promise).
              if (runId === startRunId && !disposed) {
                streamsByRun.set(runId, s);
                return;
              }
              if ((opts.video.srcObject as MediaStream | null) === s) {
                opts.video.srcObject =
                  liveStream ??
                  (runId !== startRunId ? (streamsByRun.get(startRunId) ?? null) : null);
              }
              s.getTracks().forEach((track) => track.stop());
            },
          });
        });

        if (disposed || runId !== startRunId) {
          // Stopped or superseded during init — Peekr may have attached its
          // camera stream after stop(): release it before bowing out.
          abandonIfUnowned();
          return;
        }
        // This run is now live: remember ITS stream (Phase 8/L4 fence) and
        // watch every track for unexpected termination (Phase 8/L3).
        liveStream = (opts.video.srcObject as MediaStream | null) ?? null;
        pipelineDiagnostics.cameraActive = liveStream != null && liveStream.active;
        try {
          const p = opts.video.play();
          if (p && typeof p.catch === "function") p.catch(() => {});
        } catch {
          /* best-effort */
        }
        liveStream?.getTracks().forEach((track) => {
          track.onended = () => onCameraLost(runId);
          // The track may have died while Peekr's init was still running —
          // the event fired before we could listen; catch it at attach time.
          if (track.readyState === "ended") onCameraLost(runId);
        });
        if (disposed || runId !== startRunId) {
          // Died exactly as we attached: onCameraLost already tore everything
          // down (state "error") — never enable the modality over it.
          return;
        }
        engine = opts.dwellEngine ?? new GazeEngine(opts.tuning);

        enableRemoteModality("gaze");
        coreModule.runEyeTracking();

        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVisibility);
          document.addEventListener("mousedown", onUserDirectInput, true);
          document.addEventListener("keydown", onUserDirectInput, true);
          document.addEventListener("mousemove", onUserDirectInput, true);
        }
        state = "calibrating";
        setStatus({
          state: "calibrating",
          message: "Look at each highlighted target until it advances.",
          calibration: currentCalibrationStatus(),
        });
        // Phase 17/T5: audio-first session start — camera-ready announcement
        // then point 1 in the REAL target order (PEEKR_CALIBRATION_TARGETS).
        emitGuidance({ kind: "camera-started" });
        if (slowCfg) {
          // Phase 17.1/T2: the slow flow starts at the face-positioning
          // stage (or straight to speech-paced collection when faceStage is
          // off). A fresh session never inherits the previous one's pacing.
          resetSlowPacing();
          if (calStage === "positioning") {
            positioningStartedAt = Date.now();
            faceEventsSeen = 0;
            faceReadySince = 0;
            setStatus({
              state: "calibrating",
              message: "Move into camera view",
              calibration: currentCalibrationStatus(),
            });
            emitGuidance({ kind: "face-instructions" });
          } else {
            beginPoint0();
          }
        } else {
          emitGuidance({
            kind: "point",
            index: 0,
            name: PEEKR_CALIBRATION_TARGETS[0].name,
          });
        }
        lastGazeAt = Date.now();
        lastGazeVideoTime = Number.NaN; // freshness gate re-arms with this run
        lastGazeFrameFreshAt = 0;
        startWatchdog();
        startPresentedFrameWatch(runId); // Phase 12: presented-frame evidence
      } catch (err) {
        if (disposed || runId !== startRunId) {
          // Abandoned start: stop() already reported "off" — a late init
          // timeout or load failure must never overwrite it with "error",
          // and any stream Peekr attached after stop is ours to release.
          abandonIfUnowned();
          return;
        }
        releaseAll();
        stopWatchdog();
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
        }
        state = "error";
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission denied. Gaze Control needs the camera — allow access and try again."
            : err instanceof DOMException && err.name === "NotFoundError"
              ? "No camera found. Connect a camera, then start Gaze Control again."
              : `Could not start Gaze Control: ${String((err as Error)?.message ?? err).slice(0, 140)}`;
        setStatus({ state: "error", message });
      }
    },

    pause() {
      if (state !== "running" && state !== "calibrating") return;
      // Phase 17: announce BEFORE userPaused gates emitGuidance — the pause
      // itself is the transition (the panel cancels any stale queued speech).
      emitGuidance({ kind: "paused" });
      // Phase 17.1/T6: freeze speech pacing BEFORE flipping the flag — any
      // in-flight utterance's completion callback goes stale (generation
      // bump) so a late onend can never advance the flow behind a paused
      // UI. The unfinished point itself is preserved (raws + step); resume
      // re-announces a mid-speech pause and shifts the validation clock.
      if (slowCfg) {
        resumeAnnounceAfterPause = awaitingSpeech;
        pacingGeneration += 1;
        awaitingSpeech = false;
        speechDeadlineAt = 0;
        afterSpeech = null; // a chained step dies with its announcement
        pausedAt = Date.now();
        if (calStage === "positioning") faceReadySince = 0;
      }
      userPaused = true;
      activatedTargetId = null;
      nonTargetFramesSinceActivation = 0;
      isProgrammaticActivation = false;
      engine?.updateDwell(null, 0, Date.now()); // discard any partial dwell
      lastGazePoint = null; // paused pipeline shows no cursor (no emission —
      // the paused status below hides the running-only cursor anyway)
      core()?.stopEyeTracking();
      setStatus({ state: "paused", message: "Gaze Control paused" });
    },

    resume() {
      // pause()/auto-pause never assign the internal state machine ("paused"
      // lives only in the emitted STATUS) — gate on the pause flags, or the
      // panel's Resume button is a permanent no-op. The state itself is
      // untouched by pause, so restore it as-is (running OR calibrating).
      if (!effectivePaused()) return;
      userPaused = false;
      autoPaused = false;
      lastGazePointAt = 0;
      activatedTargetId = null;
      nonTargetFramesSinceActivation = 0;
      isProgrammaticActivation = false;
      lastGazeVideoTime = Number.NaN; // freshness gate re-arms (Phase 11)
      lastGazeFrameFreshAt = 0;
      lastFramePresentedAt = Date.now(); // grace: first presented frames post-resume
      // Phase 17.1/T6: pause time never counts as work — the validation
      // clock resumes with its remaining time, and the settle window is
      // conservatively re-armed (a stale window would otherwise have been
      // "spent" while paused).
      if (slowCfg && state === "calibrating") {
        if (pausedAt !== 0) {
          const pausedFor = Date.now() - pausedAt;
          if (validationDeadlineAt !== 0) validationDeadlineAt += pausedFor;
          if (calibrationSettleUntil > pausedAt) {
            calibrationSettleUntil = Math.max(calibrationSettleUntil, Date.now() + settleMs());
          }
          pausedAt = 0;
        }
        // A speech that was mid-flight at pause is re-announced — the
        // unfinished point is never skipped (samples stay gated until the
        // re-announcement completes).
        if (resumeAnnounceAfterPause) {
          resumeAnnounceAfterPause = false;
          reannounceCurrentSlowPoint();
        }
      }
      core()?.runEyeTracking();
      setStatus(statusAfterPause());
    },

    stop() {
      if (disposed && state === "off") return;
      // Phase 17: honest stop announcement while the gate still allows it
      // (disposed below gates all further guidance; the panel then cancels
      // any queue belonging to this session on unmount/modality change).
      if (state !== "off") emitGuidance({ kind: "stopped" });
      disposed = true;
      userPaused = false;
      autoPaused = false;
      // Phase 12/T5: a stop during initialization kills the pending 30s
      // timer AND resolves the in-flight init promise — start() then fences,
      // abandons late resources (onStream attribution) and returns. No hung
      // caller, no 30s lingering closure, no late catch re-entering teardown.
      if (pendingInitTimeout !== null) {
        clearTimeout(pendingInitTimeout);
        pendingInitTimeout = null;
      }
      if (pendingInitAbort !== null) {
        const abortInit = pendingInitAbort;
        pendingInitAbort = null;
        abortInit();
      }
      stopWatchdog();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
        document.removeEventListener("mousedown", onUserDirectInput, true);
        document.removeEventListener("keydown", onUserDirectInput, true);
        document.removeEventListener("mousemove", onUserDirectInput, true);
      }
      try {
        core()?.stopEyeTracking();
      } catch {
        /* best-effort */
      }
      releaseAll();
      engine = null;
      fit = null;
      resetCalibrationEvidence(); // Phase 16.3: stop clears session-local evidence
      lastGazePoint = null;
      activatedTargetId = null;
      nonTargetFramesSinceActivation = 0;
      isProgrammaticActivation = false;
      faceEvaluator.reset(); // Phase 17: stop clears the face history too
      // Phase 17.1/T6: stop discards every pacing/point/validation field —
      // a later start() builds a completely fresh session.
      if (slowCfg) resetSlowPacing();
      calStage = null;
      lastGuidanceTargetId = null;
      state = "off";
      setStatus({ state: "off", target: null });
    },

    recalibrate() {
      // Phase 16.2: "invalid" may recalibrate — that IS the recovery path
      // advertised in its message.
      if (state !== "running" && state !== "calibrating" && state !== "invalid") return;
      state = "calibrating";
      activatedTargetId = null;
      nonTargetFramesSinceActivation = 0;
      isProgrammaticActivation = false;
      engine?.updateDwell(null, 0, Date.now()); // discard any partial dwell
      calibrationStep = 0;
      calibrationRawSamples = [];
      calibrationFitSamples = [];
      calibrationSettleUntil = Date.now() + settleMs();
      resetCalibrationEvidence(); // Phase 16.3: a recalibration is a NEW session
      lastGazePoint = null;
      lastGazePointAt = 0;
      resetDiagnostics(); // Phase 16.1: a recalibration restarts the pipeline counts
      faceEvaluator.reset(); // Phase 17: recalibration = fresh face history
      // Phase 17.1/T6: a recalibration restarts the WHOLE slow session —
      // no pacing, speech wait, provisional mapping or validation state is
      // inherited (T6: "a recalibration must behave like a fresh start").
      if (slowCfg) resetSlowPacing();
      lastGuidanceTargetId = null;
      fit = null;
      setStatus({
        state: "calibrating",
        message: "Look at each highlighted target until it advances.",
        calibration: currentCalibrationStatus(),
      });
      // Phase 17/T5: spoken restart — point 1 again in the real target order.
      emitGuidance({ kind: "calibration-restarted" });
      if (slowCfg) {
        if (calStage === "positioning") {
          positioningStartedAt = Date.now();
          faceEventsSeen = 0;
          faceReadySince = 0;
          setStatus({
            state: "calibrating",
            message: "Position your face in the center of the camera view.",
            calibration: currentCalibrationStatus(),
          });
          emitGuidance({ kind: "face-instructions" });
        } else {
          beginPoint0();
        }
        return;
      }
      emitGuidance({
        kind: "point",
        index: 0,
        name: PEEKR_CALIBRATION_TARGETS[0].name,
      });
    },

    isRunning: () => (state === "running" || state === "calibrating") && !effectivePaused(),

    // Phase 16.1: stage-counter snapshot (counts survive stop() so a failed
    // run's evidence remains readable; start()/recalibrate() reset them).
    getDiagnostics: () => ({ ...diagnostics }),
  };

  function loadFaceMeshScript(): Promise<void> {
    if (typeof document === "undefined") return Promise.resolve();
    if (typeof (globalThis as any).FaceMesh !== "undefined") return Promise.resolve();
    const existing = document.querySelector(`script[src="${FACE_MESH_SCRIPT_URL}"]`) as HTMLScriptElement | null;
    if (existing) {
      if ((globalThis as any).FaceMesh) return Promise.resolve();
      return new Promise((resolve, reject) => {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("Failed to load the MediaPipe FaceMesh script")), { once: true });
      });
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = FACE_MESH_SCRIPT_URL;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load the MediaPipe FaceMesh script"));
      document.head.appendChild(script);
    });
  }

  function loadPeekrModules(): Promise<PeekrCoreLike> {
    if (opts.peekrCore) return Promise.resolve(opts.peekrCore);
    return import("./peekr/core.js").then((m) => m as unknown as PeekrCoreLike);
  }
}

// Vendored Peekr calibration math (thin re-export used by the adapter above).
import * as peekrCalibrationMath from "./peekr/calibration.js";
