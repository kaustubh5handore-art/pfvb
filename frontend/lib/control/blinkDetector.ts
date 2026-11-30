/**
 * blinkDetector.ts — Intentional eye-blink detection for PFVB Gaze Mode (Part 5).
 *
 * Core Interaction:
 *   Move mouse cursor using eye gaze, and trigger intentional click via deliberate eye blink.
 *
 * Requirements:
 *  1. Natural ordinary blinking (100–200ms) MUST NOT accidentally click.
 *  2. Intentional deliberate blink (250–900ms) triggers exactly ONE click at the
 *     gaze location held when the blink began.
 *  3. A single blink cannot create repeated clicks (cooldown + one-shot trigger).
 *  4. Prolonged eye closure (>900ms, e.g. resting eyes or looking down) is disarmed
 *     and does not fire a click on reopen.
 *  5. Tracking loss or invalid landmarks resets the detector immediately.
 *  6. Physical mouse or keyboard override resets the state immediately.
 */

export interface LandmarkPoint {
  x: number;
  y: number;
  z?: number;
}

export interface BlinkDetectorOptions {
  /** Eye aspect ratio below which eye is considered closed (default: 0.16). */
  closedThreshold?: number;
  /** Eye aspect ratio above which eye is considered open (default: 0.20). */
  openThreshold?: number;
  /** Minimum closed-eye duration in ms for intentional blink (default: 250ms). */
  minIntentionalMs?: number;
  /** Maximum closed-eye duration in ms for intentional blink (default: 900ms). */
  maxIntentionalMs?: number;
  /** Cooldown in ms between successive clicks (default: 800ms). */
  cooldownMs?: number;
}

export interface BlinkClickEvent {
  clicked: true;
  position: { x: number; y: number };
  durationMs: number;
  timestamp: number;
}

export type EarInput = number | { left: number; right: number } | null;

export interface BlinkDetectorDiagnostics {
  state: "open" | "closed" | "cooldown";
  currentEar: number | null;
  closedDurationMs: number;
  intentionalArmed: boolean;
  disarmed: boolean;
  totalClicks: number;
  lastClickAt: number;
  blinkEventsCount: number;
  naturalBlinksRejected: number;
}

/**
 * Calculate Eye Aspect Ratio (EAR) for a single eye given MediaPipe FaceMesh landmarks.
 * Formula: (|p_top - p_bottom| + |p_top2 - p_bottom2|) / (2 * |p_corner1 - p_corner2|)
 */
export function calculateEyeAspectRatio(
  landmarks: LandmarkPoint[],
  topIdx: number,
  bottomIdx: number,
  top2Idx: number,
  bottom2Idx: number,
  corner1Idx: number,
  corner2Idx: number
): number | null {
  if (
    !landmarks ||
    landmarks.length <= Math.max(topIdx, bottomIdx, top2Idx, bottom2Idx, corner1Idx, corner2Idx)
  ) {
    return null;
  }

  const pTop = landmarks[topIdx];
  const pBottom = landmarks[bottomIdx];
  const pTop2 = landmarks[top2Idx];
  const pBottom2 = landmarks[bottom2Idx];
  const pC1 = landmarks[corner1Idx];
  const pC2 = landmarks[corner2Idx];

  if (!pTop || !pBottom || !pTop2 || !pBottom2 || !pC1 || !pC2) return null;

  const v1 = Math.hypot(pTop.x - pBottom.x, pTop.y - pBottom.y);
  const v2 = Math.hypot(pTop2.x - pBottom2.x, pTop2.y - pBottom2.y);
  const h = Math.hypot(pC1.x - pC2.x, pC1.y - pC2.y);

  if (h <= 1e-6) return null;
  return (v1 + v2) / (2.0 * h);
}

/**
 * Calculate average EAR across both eyes from MediaPipe 468-point FaceMesh landmarks.
 * Left eye: 159 (top), 145 (bottom), 160 (top2), 144 (bottom2), 33 (outer), 133 (inner)
 * Right eye: 386 (top), 374 (bottom), 385 (top2), 373 (bottom2), 263 (outer), 362 (inner)
 */
export function calculateBilateralEAR(landmarks: LandmarkPoint[]): number | null {
  if (!landmarks || landmarks.length < 468) return null;

  const earLeft = calculateEyeAspectRatio(landmarks, 159, 145, 160, 144, 33, 133);
  const earRight = calculateEyeAspectRatio(landmarks, 386, 374, 385, 373, 263, 362);

  if (earLeft === null || earRight === null) return null;
  return (earLeft + earRight) / 2.0;
}

export class BlinkDetector {
  private readonly closedThreshold: number;
  private readonly openThreshold: number;
  private readonly minIntentionalMs: number;
  private readonly maxIntentionalMs: number;
  private readonly cooldownMs: number;

  private state: "open" | "closed" = "open";
  private closedSince = 0;
  private lockedGazePosition: { x: number; y: number } | null = null;
  private intentionalArmed = false;
  private disarmed = false;
  private lastClickAt = 0;
  private totalClicks = 0;
  private blinkEventsCount = 0;
  private naturalBlinksRejected = 0;
  private lastEar: number | null = null;

  constructor(options: BlinkDetectorOptions = {}) {
    this.closedThreshold = options.closedThreshold ?? 0.16;
    this.openThreshold = options.openThreshold ?? 0.20;
    this.minIntentionalMs = options.minIntentionalMs ?? 250;
    this.maxIntentionalMs = options.maxIntentionalMs ?? 900;
    this.cooldownMs = options.cooldownMs ?? 800;
  }

  /**
   * Reset detector state immediately (on tracking loss, user input, or modality switch).
   */
  public reset(): void {
    this.state = "open";
    this.closedSince = 0;
    this.lockedGazePosition = null;
    this.intentionalArmed = false;
    this.disarmed = false;
    this.lastEar = null;
  }

  /**
   * Feed an observation frame into the blink detector.
   *
   * @param ear Eye Aspect Ratio (or null if face/landmarks missing, or {left, right} for strict bilateral check).
   * @param timestamp Current wall clock time in ms (e.g. Date.now()).
   * @param currentGazePoint Current normalized gaze point {x, y} in [0, 1].
   * @returns BlinkClickEvent if an intentional blink just completed, otherwise null.
   */
  public observe(
    ear: EarInput,
    timestamp: number,
    currentGazePoint: { x: number; y: number } | null
  ): BlinkClickEvent | null {
    let effectiveEar: number | null = null;
    let isClosed = false;
    let isOpen = false;

    if (typeof ear === "number") {
      if (Number.isFinite(ear) && ear > 0) {
        effectiveEar = ear;
        isClosed = ear <= this.closedThreshold;
        isOpen = ear >= this.openThreshold;
      }
    } else if (ear && typeof ear === "object") {
      if (
        Number.isFinite(ear.left) &&
        Number.isFinite(ear.right) &&
        ear.left > 0 &&
        ear.right > 0
      ) {
        effectiveEar = (ear.left + ear.right) / 2.0;
        // Strict bilateral requirement: BOTH eyes must close together
        isClosed = ear.left <= this.closedThreshold && ear.right <= this.closedThreshold;
        // Both eyes must be reopened
        isOpen = ear.left >= this.openThreshold && ear.right >= this.openThreshold;
      }
    }

    this.lastEar = effectiveEar;

    // Rule 5: Missing or invalid eye landmark data resets the detector
    if (effectiveEar === null) {
      this.reset();
      return null;
    }

    if (this.state === "open") {
      // Transition from open to closed (requires bilateral closure)
      if (isClosed) {
        this.state = "closed";
        this.closedSince = timestamp;
        this.blinkEventsCount += 1;
        // Lock in the gaze position held right before eyes closed
        this.lockedGazePosition = currentGazePoint ? { ...currentGazePoint } : null;
        this.intentionalArmed = false;
        this.disarmed = false;
      }
      return null;
    }

    // Currently in "closed" state
    const duration = timestamp - this.closedSince;

    // Check if eyes are still closed (not reopened yet)
    if (!isOpen) {
      if (duration >= this.minIntentionalMs && duration <= this.maxIntentionalMs) {
        this.intentionalArmed = true;
      } else if (duration > this.maxIntentionalMs) {
        // Rule 4: Eye closure exceeded intentional window (sleeping/resting eyes)
        this.disarmed = true;
        this.intentionalArmed = false;
      }
      return null;
    }

    // Eyes have reopened (isOpen === true)
    const wasArmed = this.intentionalArmed && !this.disarmed;
    const finalDuration = duration;
    const clickTarget = this.lockedGazePosition ?? currentGazePoint;

    // If closure duration was shorter than intentional threshold, count as rejected natural blink
    if (!wasArmed && duration < this.minIntentionalMs) {
      this.naturalBlinksRejected += 1;
    }

    // Reset back to open state
    this.state = "open";
    this.closedSince = 0;
    this.lockedGazePosition = null;
    this.intentionalArmed = false;
    this.disarmed = false;

    // Rule 1: Natural blinks (< minIntentionalMs) do NOT fire
    if (!wasArmed) {
      return null;
    }

    // Rule 3: Enforce cooldown
    if (timestamp - this.lastClickAt < this.cooldownMs) {
      return null;
    }

    // Must have a valid gaze position
    if (!clickTarget || !Number.isFinite(clickTarget.x) || !Number.isFinite(clickTarget.y)) {
      return null;
    }

    // Intentional blink satisfied: trigger exactly ONE click
    this.lastClickAt = timestamp;
    this.totalClicks += 1;

    return {
      clicked: true,
      position: { ...clickTarget },
      durationMs: Math.round(finalDuration),
      timestamp,
    };
  }

  public getDiagnostics(timestamp = Date.now()): BlinkDetectorDiagnostics {
    const closedDurationMs = this.state === "closed" && this.closedSince > 0
      ? timestamp - this.closedSince
      : 0;

    const inCooldown = timestamp - this.lastClickAt < this.cooldownMs;

    return {
      state: inCooldown ? "cooldown" : this.state,
      currentEar: this.lastEar !== null ? Number(this.lastEar.toFixed(3)) : null,
      closedDurationMs,
      intentionalArmed: this.intentionalArmed,
      disarmed: this.disarmed,
      totalClicks: this.totalClicks,
      lastClickAt: this.lastClickAt,
      blinkEventsCount: this.blinkEventsCount,
      naturalBlinksRejected: this.naturalBlinksRejected,
    };
  }
}
