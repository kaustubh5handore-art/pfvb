/**
 * gestures.ts — deterministic hand-gesture recognition (Phase 2).
 *
 * PURE module: no DOM, no MediaPipe, no React. The MediaPipe adapter
 * (lib/control/gestureAdapter.ts) feeds normalized hand-landmark frames in;
 * this engine emits edge-triggered GestureIntents that the adapter maps to
 * the EXISTING Phase 1 ControlEvent pipeline (makeControlEvent →
 * dispatchControlEvent). It never navigates routes, clicks DOM, or calls
 * backend APIs.
 *
 * Gestures (V1, one hand):
 *   OPEN_PALM  → cancel/stop   (stable hold)
 *   THUMB_UP   → confirm       (stable hold; ONLY while a gesture-confirmable
 *                               confirmation is pending — see resolveIntentAction)
 *   PINCH      → select        (thumb-tip/index-tip distance normalized by
 *                               hand size, engage/release hysteresis,
 *                               deliberate hold, one fire per engagement)
 *   SWIPE_LEFT / SWIPE_RIGHT   → previous / next (wrist trajectory with
 *                               travel, dominance, speed, window gates)
 *
 * Camera mirroring: the front camera's RAW frame is NOT mirrored (the user's
 * left side appears on the raw image's right). The user-facing preview IS
 * mirrored, so "screen left" = the user's own left. With
 * tuning.mirroredCamera = true (front camera), a raw-frame +x movement is
 * the user's hand moving to THEIR left = SWIPE_LEFT. One consistent rule,
 * pinned by tests.
 *
 * All timing/threshold values are starting points only — everything lives in
 * GestureTuning so real-device tuning never touches logic.
 */

import type { ControlEventType } from "./types";

export interface GesturePoint {
  x: number;
  y: number;
  z?: number;
}

/** MediaPipe hand landmarks: 21 points, normalized [0..1] image coords. */
export type GestureLandmarks = GesturePoint[];

export const LM = {
  WRIST: 0,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_TIP: 12,
  RING_PIP: 14,
  RING_TIP: 16,
  PINKY_PIP: 18,
  PINKY_TIP: 20,
} as const;

export type StaticPose = "OPEN_PALM" | "THUMB_UP" | "NEUTRAL";

export interface PoseFrame {
  pose: StaticPose;
  /** 0..1 geometric confidence; below tuning.minHandConfidence → ignored. */
  confidence: number;
}

export interface GestureTuning {
  /** Hand-detection confidence below this → frame treated as no hand. */
  minHandConfidence: number;
  /** Consecutive frames of the same pose required before a hold may start. */
  poseStableFrames: number;
  /** ms the OPEN_PALM pose must stay stable before cancel fires. */
  openPalmHoldMs: number;
  /** ms the THUMB_UP pose must stay stable before confirm fires. */
  thumbUpHoldMs: number;
  /** Pinch engage: |thumbTip−indexTip|/handSize below this engages. */
  pinchEngageDist: number;
  /** Pinch release: above this disengages (hysteresis > engage). */
  pinchReleaseDist: number;
  /** ms the pinch must stay engaged before select fires. */
  pinchHoldMs: number;
  /** Swipe trajectory window (ms). */
  swipeWindowMs: number;
  /** Minimum normalized horizontal travel of the wrist within the window. */
  swipeMinTravel: number;
  /** |dx| must dominate |dy| by this factor. */
  swipeDominance: number;
  /** Minimum horizontal speed (normalized units per second). */
  swipeMinSpeed: number;
  /** Global cooldown between emitted intents (ms). */
  cooldownMs: number;
  /**
   * Front camera: raw frame is unmirrored, so raw +x = the user moving their
   * hand to THEIR left = screen-left in the mirrored preview = SWIPE_LEFT.
   */
  mirroredCamera: boolean;
}

export const DEFAULT_GESTURE_TUNING: GestureTuning = {
  minHandConfidence: 0.6,
  poseStableFrames: 3,
  openPalmHoldMs: 450,
  thumbUpHoldMs: 500,
  pinchEngageDist: 0.28,
  pinchReleaseDist: 0.42,
  pinchHoldMs: 300,
  swipeWindowMs: 400,
  swipeMinTravel: 0.18,
  swipeDominance: 1.6,
  swipeMinSpeed: 0.5,
  cooldownMs: 1500,
  mirroredCamera: true,
};

export function dist(a: GesturePoint, b: GesturePoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

/** Reference hand size: wrist → middle-finger MCP. Guarded against 0. */
export function handSize(lm: GestureLandmarks): number {
  const size = dist(lm[LM.WRIST], lm[LM.MIDDLE_MCP]);
  return size > 1e-6 ? size : 1e-6;
}

/** Pinch metric: thumb-tip ↔ index-tip distance normalized by hand size. */
export function pinchDistance(lm: GestureLandmarks): number {
  return dist(lm[LM.THUMB_TIP], lm[LM.INDEX_TIP]) / handSize(lm);
}

/**
 * Deterministic pose classification from landmarks.
 *  - OPEN_PALM: the four fingers extended (tip farther from wrist than its
 *    PIP) and the thumb held away from the palm.
 *  - THUMB_UP: thumb tip raised well above the wrist while the four
 *    fingertips stay curled near the palm.
 *  - NEUTRAL: anything else (never guessed into a gesture).
 */
export function classifyPose(
  lm: GestureLandmarks,
  tuning: GestureTuning = DEFAULT_GESTURE_TUNING
): PoseFrame {
  void tuning;
  if (lm.length < 21) return { pose: "NEUTRAL", confidence: 0 };
  const wrist = lm[LM.WRIST];
  const size = handSize(lm);

  const fingers: Array<{ tip: number; pip: number }> = [
    { tip: LM.INDEX_TIP, pip: LM.INDEX_PIP },
    { tip: LM.MIDDLE_TIP, pip: LM.MIDDLE_PIP },
    { tip: LM.RING_TIP, pip: LM.RING_PIP },
    { tip: LM.PINKY_TIP, pip: LM.PINKY_PIP },
  ];
  const ratios = fingers.map((f) => dist(lm[f.tip], wrist) / Math.max(dist(lm[f.pip], wrist), 1e-6));
  const extendedCount = ratios.filter((r) => r > 1.05).length;
  const minRatio = Math.min(...ratios);

  const thumbElevation = (wrist.y - lm[LM.THUMB_TIP].y) / size;
  const tipsCurled = fingers.every((f) => dist(lm[f.tip], wrist) < size * 1.1);
  const thumbAway = dist(lm[LM.THUMB_TIP], lm[LM.INDEX_MCP]) > size * 0.7;

  // THUMB_UP is checked FIRST: a thumbs-up also has an elevated thumb, but
  // its four fingertips are curled (an open palm's are not).
  if (thumbElevation >= 1.0 && tipsCurled) {
    const confidence = Math.min(1, thumbElevation / 1.3);
    return { pose: "THUMB_UP", confidence: 0.5 + 0.5 * confidence };
  }
  if (extendedCount === 4 && thumbAway) {
    // Confidence from the weakest finger's extension margin.
    const confidence = Math.min(1, Math.max(0, (minRatio - 1) / 0.3));
    return { pose: "OPEN_PALM", confidence: 0.5 + 0.5 * confidence };
  }
  return { pose: "NEUTRAL", confidence: 0 };
}

// ---------------------------------------------------------------------------
// Temporal engine (edge-triggered, one hand, cooldown + neutral re-arm)
// ---------------------------------------------------------------------------

export type GestureIntentKind = "cancel" | "confirm" | "select" | "next" | "previous";

export interface GestureIntent {
  kind: GestureIntentKind;
  gesture: "OPEN_PALM" | "THUMB_UP" | "PINCH" | "SWIPE_LEFT" | "SWIPE_RIGHT";
  confidence: number;
}

export interface GestureFrameInput {
  /** null → no hand detected this frame (re-arms + clears trajectory). */
  landmarks: GestureLandmarks | null;
  /** Hand detection confidence 0..1. */
  score: number;
  /** Monotonic frame timestamp (ms). */
  t: number;
}

interface TrajectorySample {
  t: number;
  x: number;
  y: number;
}

export class GestureEngine {
  readonly tuning: GestureTuning;

  private poseRing: StaticPose[] = [];
  private stablePose: StaticPose | null = null;
  private stableSince = 0;

  private pinchEngaged = false;
  private pinchEngagedAt = 0;
  private pinchFiredForEngagement = false;

  private trajectory: TrajectorySample[] = [];

  private lastEmitAt = -Infinity;
  /** After an emission, a stable NEUTRAL pose (or hand absence) re-arms. */
  private discharged = false;

  constructor(tuning: Partial<GestureTuning> = {}) {
    this.tuning = { ...DEFAULT_GESTURE_TUNING, ...tuning };
  }

  /**
   * Discard all IN-PROGRESS gesture state at a pause boundary: no hold,
   * pinch engagement, or wrist trajectory predating the pause may complete
   * after it. The cooldown (lastEmitAt) and the discharge gate deliberately
   * SURVIVE — pausing never re-arms a suppressed gesture.
   */
  resetInProgressState(): void {
    this.poseRing = [];
    this.stablePose = null;
    this.stableSince = 0;
    this.pinchEngaged = false;
    this.pinchEngagedAt = 0;
    this.pinchFiredForEngagement = false;
    this.trajectory = [];
  }

  /** True when an emission is allowed by the cooldown gate. */
  private cooldownOk(t: number): boolean {
    return t - this.lastEmitAt >= this.tuning.cooldownMs;
  }

  private emit(intent: GestureIntent, t: number): GestureIntent {
    this.lastEmitAt = t;
    this.discharged = true;
    this.trajectory = [];
    this.stablePose = null;
    this.stableSince = 0;
    this.poseRing = [];
    return intent;
  }

  /** Feed one frame; returns at most one intent (edge-triggered). */
  processFrame(input: GestureFrameInput): GestureIntent | null {
    const { t } = input;

    if (
      !input.landmarks ||
      input.landmarks.length < 21 ||
      input.score < this.tuning.minHandConfidence
    ) {
      // No hand / low confidence: clears all temporal state and re-arms
      // (hand absence is a neutral state).
      this.poseRing = [];
      this.stablePose = null;
      this.stableSince = 0;
      this.trajectory = [];
      this.pinchEngaged = false;
      this.pinchFiredForEngagement = false;
      this.discharged = false;
      return null;
    }

    const lm = input.landmarks;

    // --- pinch hysteresis state (updated every frame) -------------------
    const d = pinchDistance(lm);
    if (!this.pinchEngaged) {
      if (d <= this.tuning.pinchEngageDist) {
        this.pinchEngaged = true;
        this.pinchEngagedAt = t;
        this.pinchFiredForEngagement = false;
      }
    } else if (d >= this.tuning.pinchReleaseDist) {
      // Released before the deliberate hold completed → no fire.
      this.pinchEngaged = false;
      this.pinchFiredForEngagement = false;
    }

    // --- pose stability --------------------------------------------------
    const pose = classifyPose(lm, this.tuning);
    this.poseRing.push(pose.pose);
    if (this.poseRing.length > this.tuning.poseStableFrames) {
      this.poseRing.shift();
    }
    const ringStable =
      this.poseRing.length === this.tuning.poseStableFrames &&
      this.poseRing.every((p) => p === this.poseRing[0]);
    if (ringStable) {
      if (this.stablePose !== this.poseRing[0]) {
        this.stablePose = this.poseRing[0];
        this.stableSince = t;
      }
    } else {
      this.stablePose = null;
      this.stableSince = 0;
    }

    // --- neutral re-arm ---------------------------------------------------
    if (this.discharged && pose.pose === "NEUTRAL") {
      this.discharged = false;
    }

    // --- swipe (highest priority: movement outranks holds) ---------------
    const wrist = lm[LM.WRIST];
    this.trajectory.push({ t, x: wrist.x, y: wrist.y });
    while (this.trajectory.length > 0 && t - this.trajectory[0].t > this.tuning.swipeWindowMs) {
      this.trajectory.shift();
    }
    const swipe = this.detectSwipe(t);
    if (swipe) return this.emit(swipe, t);

    // --- pinch deliberate hold -------------------------------------------
    if (
      this.pinchEngaged &&
      !this.pinchFiredForEngagement &&
      t - this.pinchEngagedAt >= this.tuning.pinchHoldMs &&
      !this.discharged &&
      this.cooldownOk(t)
    ) {
      this.pinchFiredForEngagement = true;
      return this.emit(
        { kind: "select", gesture: "PINCH", confidence: Math.min(1, pose.confidence + 0.3) },
        t
      );
    }

    // --- stable pose holds -------------------------------------------------
    if (
      !this.discharged &&
      this.stablePose === "OPEN_PALM" &&
      t - this.stableSince >= this.tuning.openPalmHoldMs &&
      this.cooldownOk(t)
    ) {
      return this.emit(
        { kind: "cancel", gesture: "OPEN_PALM", confidence: pose.confidence },
        t
      );
    }
    if (
      !this.discharged &&
      this.stablePose === "THUMB_UP" &&
      t - this.stableSince >= this.tuning.thumbUpHoldMs &&
      this.cooldownOk(t)
    ) {
      return this.emit(
        { kind: "confirm", gesture: "THUMB_UP", confidence: pose.confidence },
        t
      );
    }

    return null;
  }

  private detectSwipe(t: number): GestureIntent | null {
    if (this.discharged || !this.cooldownOk(t)) return null;
    const traj = this.trajectory;
    if (traj.length < 2) return null;
    const oldest = traj[0];
    const newest = traj[traj.length - 1];
    const dt = (newest.t - oldest.t) / 1000;
    if (dt < 0.05) return null;
    const dx = newest.x - oldest.x;
    const dy = newest.y - oldest.y;
    if (
      Math.abs(dx) >= this.tuning.swipeMinTravel &&
      Math.abs(dx) >= this.tuning.swipeDominance * Math.abs(dy) &&
      Math.abs(dx) / dt >= this.tuning.swipeMinSpeed
    ) {
      const toUserLeft = this.tuning.mirroredCamera ? dx > 0 : dx < 0;
      return {
        kind: toUserLeft ? "previous" : "next",
        gesture: toUserLeft ? "SWIPE_LEFT" : "SWIPE_RIGHT",
        confidence: Math.min(1, Math.abs(dx) / (this.tuning.swipeMinTravel * 2)),
      };
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Intent → existing control vocabulary
// ---------------------------------------------------------------------------

export interface GestureIntentContext {
  /** A confirmation is pending AND it opted into gesture confirmation. */
  gestureConfirmPending: boolean;
}

/**
 * Maps a gesture intent onto the EXISTING ControlEventType vocabulary.
 * THUMB_UP ("confirm") is valid ONLY while a gesture-confirmable
 * confirmation is pending — otherwise it is ignored (never queued, never
 * guessed). All other kinds map 1:1 onto Phase 1 event types.
 */
export function resolveIntentAction(
  intent: GestureIntent,
  ctx: GestureIntentContext
): { type: ControlEventType | null; reason: string } {
  if (intent.kind === "confirm") {
    if (!ctx.gestureConfirmPending) {
      return {
        type: null,
        reason: "THUMB_UP ignored — no gesture-confirmable confirmation is pending",
      };
    }
    return { type: "confirm", reason: "confirmation pending — thumb up accepted" };
  }
  return { type: intent.kind, reason: "gesture intent maps to existing control type" };
}
