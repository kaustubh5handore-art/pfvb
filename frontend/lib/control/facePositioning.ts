/**
 * facePositioning.ts — pure, evidence-driven face-positioning evaluator
 * with hysteresis and temporal smoothing.
 *
 * INPUT EVIDENCE:
 *  - A face bounding box in NORMALIZED SELFIE coordinates (MediaPipe
 *    FaceMesh with `selfieMode: true`), or `null` when no face is present.
 *  - Bbox semantics: x/y = face CENTER in [0,1], width/height = face size
 *    in [0,1] of the video frame. Selfie-mode x is MIRRORED relative to the
 *    raw camera image: small x = the face sits on the USER'S OWN LEFT side
 *    (moving your head to your left decreases x). Therefore "face-left"
 *    below means "user displaced to their own left" and the correct
 *    instruction is to move RIGHT — directions are always given in the
 *    user's own body frame, never in the raw image frame.
 *  - Face distance is derived from normalized bbox dimensions (width/height).
 *  - Face orientation/frontal check is derived from aspect ratio or isFrontal.
 *  - Detection confidence is gated when available: low confidence never claims
 *    "face-centered" or "face-ready".
 *
 * STABILITY & HYSTERESIS:
 *  - Hysteresis band: enter tolerances are stricter than leave tolerances.
 *    Once centered, small boundary jitter does not cause rapid flipping
 *    between "Face centered" and "Adjust your position".
 *  - Temporal smoothing: transitions away from centered require consecutive
 *    confirmed frames to ignore single-frame tracking glitches.
 *  - Tracking loss resilience: 1-2 dropped frames report unstable rather
 *    than immediately wiping all streak history; sustained loss resets.
 */

export interface FaceBox {
  /** Face-center x in [0,1] of the video frame (selfie/selfieMode basis). */
  x: number;
  /** Face-center y in [0,1] of the video frame (selfie/selfieMode basis). */
  y: number;
  /** Face width in [0,1] of the video frame. */
  width: number;
  /** Face height in [0,1] of the video frame. */
  height: number;
  /** Detection confidence in [0,1], if available. */
  confidence?: number;
  /** Frontal orientation indicator, if available. */
  isFrontal?: boolean;
  /** Bilateral Eye Aspect Ratio (EAR) for blink detection, if available. */
  eyeOpenness?: number;
  /** Left Eye Aspect Ratio, if available. */
  earLeft?: number;
  /** Right Eye Aspect Ratio, if available. */
  earRight?: number;
}

/**
 * Measured conditions describing user position relative to the camera frame.
 * Instructions derived from conditions provide corrective directions.
 */
export type FaceCondition =
  | "no-face"
  | "face-detected"
  | "face-too-far"
  | "face-too-close"
  | "face-left"
  | "face-right"
  | "face-top"
  | "face-bottom"
  | "face-not-frontal"
  | "face-centered"
  | "face-unstable"
  | "face-ready"
  | "tracking-lost";

export interface FacePositioningOptions {
  /** Horizontal half-tolerance around frame center to enter centered state (default 0.10). */
  centerTolX?: number;
  /** Vertical half-tolerance around frame center to enter centered state (default 0.12). */
  centerTolY?: number;
  /** Horizontal half-tolerance to leave centered state (hysteresis band; default centerTolX * 1.35). */
  leaveTolX?: number;
  /** Vertical half-tolerance to leave centered state (hysteresis band; default centerTolY * 1.35). */
  leaveTolY?: number;
  /** Minimum face width to be considered adequately close (default 0.18). */
  minFaceWidth?: number;
  /** Maximum face width to be considered adequately far (default 0.60). */
  maxFaceWidth?: number;
  /** Minimum confidence threshold for valid detection (default 0.50). */
  minConfidence?: number;
  /** Minimum aspect ratio (width/height) for frontal face (default 0.55). */
  minAspectRatio?: number;
  /** Maximum aspect ratio (width/height) for frontal face (default 1.45). */
  maxAspectRatio?: number;
  /** Recent-center window size in observations (default 8). */
  stabilityWindow?: number;
  /** Max center spread (max-min) within the window to call it stable (0.05). */
  stabilityTol?: number;
  /** Consecutive stable, centered observations required for "ready" (default 3). */
  readyStreak?: number;
  /** Consecutive frames required to confirm a state transition away from centered (default 2). */
  confirmFrames?: number;
  /** Consecutive frames of tracking loss before declaring sustained no-face (default 2). */
  maxTrackingLossFrames?: number;
}

export interface FacePositionEvaluator {
  /** Feed one observation (bbox or null) and get the current condition. */
  observe: (box: FaceBox | null) => FaceCondition;
  /** Clear history/streak (start, recalibrate, restart). */
  reset: () => void;
}

function isValidBox(box: FaceBox): boolean {
  return (
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.width) &&
    Number.isFinite(box.height) &&
    box.width > 0 &&
    box.height > 0
  );
}

export function createFacePositionEvaluator(
  options: FacePositioningOptions = {}
): FacePositionEvaluator {
  const centerTolX = options.centerTolX ?? 0.1;
  const centerTolY = options.centerTolY ?? 0.12;
  const leaveTolX = options.leaveTolX ?? centerTolX * 1.35;
  const leaveTolY = options.leaveTolY ?? centerTolY * 1.35;
  const minFaceWidth = options.minFaceWidth ?? 0.18;
  const maxFaceWidth = options.maxFaceWidth ?? 0.60;
  const minConfidence = options.minConfidence ?? 0.50;
  const minAspectRatio = options.minAspectRatio ?? 0.55;
  const maxAspectRatio = options.maxAspectRatio ?? 1.45;
  const stabilityWindow = Math.max(2, options.stabilityWindow ?? 8);
  const stabilityTol = options.stabilityTol ?? 0.05;
  const readyStreakNeeded = Math.max(1, options.readyStreak ?? 3);
  const confirmFramesNeeded = Math.max(1, options.confirmFrames ?? 2);
  const maxTrackingLossFrames = Math.max(1, options.maxTrackingLossFrames ?? 2);

  let recentX: number[] = [];
  let recentY: number[] = [];
  let readyStreak = 0;
  let currentCondition: FaceCondition = "no-face";
  let candidateCondition: FaceCondition | null = null;
  let candidateStreak = 0;
  let trackingLossCount = 0;

  const reset = () => {
    recentX = [];
    recentY = [];
    readyStreak = 0;
    currentCondition = "no-face";
    candidateCondition = null;
    candidateStreak = 0;
    trackingLossCount = 0;
  };

  const observe = (box: FaceBox | null): FaceCondition => {
    // Check for absence or invalid box
    if (!box || !isValidBox(box)) {
      if (currentCondition === "no-face" || recentX.length === 0) {
        reset();
        return "no-face";
      }
      trackingLossCount += 1;
      if (trackingLossCount > maxTrackingLossFrames) {
        // Sustained tracking loss
        reset();
        return "no-face";
      }
      // Temporary 1-2 frame loss (e.g. blink or momentary sensor drop):
      // Pause readiness streak but avoid immediate catastrophic reset
      readyStreak = 0;
      return "face-unstable";
    }

    trackingLossCount = 0;

    // Detection confidence gating: insufficient confidence must never claim "centered" or "ready"
    if (box.confidence !== undefined && (Number.isNaN(box.confidence) || box.confidence < minConfidence)) {
      readyStreak = 0;
      currentCondition = "face-unstable";
      candidateCondition = null;
      candidateStreak = 0;
      return "face-unstable";
    }

    // Determine the candidate condition for this frame
    let candidate: FaceCondition | "centered" | null = null;

    // 1. Orientation / Frontal Check
    if (box.isFrontal === false) {
      candidate = "face-not-frontal";
    } else {
      const aspect = box.width / box.height;
      if (aspect < minAspectRatio || aspect > maxAspectRatio) {
        candidate = "face-not-frontal";
      }
    }

    // 2. Distance Check (too far / too close) with hysteresis
    if (!candidate) {
      const isCurrentlyTooFar = currentCondition === "face-too-far";
      const isCurrentlyTooClose = currentCondition === "face-too-close";
      const farThreshold = isCurrentlyTooFar ? minFaceWidth * 1.15 : minFaceWidth;
      const closeThreshold = isCurrentlyTooClose ? maxFaceWidth * 0.90 : maxFaceWidth;

      if (box.width < farThreshold) {
        candidate = "face-too-far";
      } else if (box.width > closeThreshold) {
        candidate = "face-too-close";
      }
    }

    // 3. Position Check (horizontal & vertical) with hysteresis
    if (!candidate) {
      const isCenteredNow =
        currentCondition === "face-centered" ||
        currentCondition === "face-ready" ||
        currentCondition === "face-unstable";

      const currentTolX = isCenteredNow ? leaveTolX : centerTolX;
      const currentTolY = isCenteredNow ? leaveTolY : centerTolY;

      const devX = (box.x - 0.5) / currentTolX;
      const devY = (box.y - 0.5) / currentTolY;

      if (Math.abs(devX) >= 1 || Math.abs(devY) >= 1) {
        // Larger normalized deviation wins to provide clear, single guidance
        if (Math.abs(devX) >= Math.abs(devY)) {
          // Selfie basis: small x = user's own left -> instruction is move right
          candidate = box.x < 0.5 ? "face-left" : "face-right";
        } else {
          candidate = box.y < 0.5 ? "face-top" : "face-bottom";
        }
      } else {
        candidate = "centered";
      }
    }

    // 4. Temporal Smoothing & State Transition Confirmation
    const isCenteredNow =
      currentCondition === "face-centered" ||
      currentCondition === "face-ready" ||
      currentCondition === "face-unstable";

    if (candidate !== "centered") {
      if (candidate === candidateCondition) {
        candidateStreak += 1;
      } else {
        candidateCondition = candidate;
        candidateStreak = 1;
      }

      // If user was previously centered/ready, require consecutive confirmation frames
      // before switching away to a directional or distance instruction.
      // This prevents single-frame noise/spikes from flickering away from centered.
      if (isCenteredNow && candidateStreak < confirmFramesNeeded) {
        return currentCondition;
      }

      // Transition confirmed
      currentCondition = candidateCondition as FaceCondition;
      readyStreak = 0;
      recentX = [];
      recentY = [];
      return currentCondition;
    }

    // User is centered
    candidateCondition = null;
    candidateStreak = 0;

    // Track recent coordinates for jitter / stability measurement
    recentX.push(box.x);
    recentY.push(box.y);
    if (recentX.length > stabilityWindow) {
      recentX.shift();
      recentY.shift();
    }

    const spreadX = Math.max(...recentX) - Math.min(...recentX);
    const spreadY = Math.max(...recentY) - Math.min(...recentY);

    if (spreadX > stabilityTol || spreadY > stabilityTol) {
      // Centered, but moving too much (high jitter)
      readyStreak = 0;
      currentCondition = "face-unstable";
      return "face-unstable";
    }

    readyStreak += 1;
    if (readyStreak >= readyStreakNeeded) {
      // Face position stable and ready for calibration
      currentCondition = "face-ready";
      return "face-ready";
    }

    // Face correctly positioned, holding/stabilizing
    currentCondition = "face-centered";
    return "face-centered";
  };

  return { observe, reset };
}
