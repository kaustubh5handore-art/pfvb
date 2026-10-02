/**
 * types.ts — PFVB Multimodal Control Orchestrator: core types (Phase 1).
 *
 * The control layer normalizes INPUT MODALITIES (mouse/touch/keyboard now;
 * voice/gaze/gesture/head later) into one deterministic ControlEvent shape,
 * resolves it against a declarative target registry, classifies it through
 * the safety gate, and dispatches it into the EXISTING Dora typed-action
 * execution path. It owns modality lifecycle and normalization — never
 * intent understanding, language, or spoken feedback (Dora's ownership).
 *
 * HARD RULES (Phase 0 audit):
 *  - A ControlEvent NEVER contains raw camera frames, landmarks, audio
 *    buffers, arbitrary DOM selectors, arbitrary URLs, or credentials.
 *  - Coordinates never become executable events by themselves — only
 *    registry-resolved targets do.
 */

export type ControlModality =
  | "voice"
  | "gaze"
  | "gesture"
  | "head"
  | "mouse"
  | "touch"
  | "keyboard";

export type ControlEventType =
  | "select"
  | "confirm"
  | "cancel"
  | "next"
  | "previous"
  | "dwell"
  | "move";

/** Phase 1 ships STANDARD only; the union exists so later phases need no
 *  breaking change. Camera-based modes stay OFF until their phases. */
export type ControlMode = "standard" | "voice" | "eye" | "gesture" | "hybrid";

export interface ControlTargetRef {
  /** Registered target id — see lib/control/targets.ts. */
  id: string;
}

export interface ControlEvent {
  id: string;
  modality: ControlModality;
  type: ControlEventType;
  target?: ControlTargetRef;
  /** 0..1 — real signal quality (deterministic 1 for direct pointer/keyboard). */
  confidence: number;
  ts: number;
  payload?: {
    /** Deterministic phrase text (e.g. matched voice command). No raw audio. */
    text?: string;
  };
  /** Lifecycle phase for multi-step modality gestures (future phases). */
  phase?: "start" | "progress" | "commit" | "cancel";
}

export const CONTROL_MODALITIES: ControlModality[] = [
  "voice",
  "gaze",
  "gesture",
  "head",
  "mouse",
  "touch",
  "keyboard",
];

export const CONTROL_EVENT_TYPES: ControlEventType[] = [
  "select",
  "confirm",
  "cancel",
  "next",
  "previous",
  "dwell",
  "move",
];

/** Validate + normalize an untrusted candidate event. Returns null when the
 *  shape is not a safe ControlEvent (never throws, never coerces junk). */
export function normalizeControlEvent(input: unknown): ControlEvent | null {
  if (typeof input !== "object" || input === null) return null;
  const e = input as Record<string, unknown>;
  if (typeof e.id !== "string" || !e.id) return null;
  if (typeof e.modality !== "string" || !CONTROL_MODALITIES.includes(e.modality as ControlModality)) {
    return null;
  }
  if (typeof e.type !== "string" || !CONTROL_EVENT_TYPES.includes(e.type as ControlEventType)) {
    return null;
  }
  const confidence = typeof e.confidence === "number" && Number.isFinite(e.confidence)
    ? Math.min(1, Math.max(0, e.confidence))
    : -1;
  if (confidence < 0) return null;
  if (typeof e.ts !== "number" || !Number.isFinite(e.ts)) return null;
  if (e.target !== undefined) {
    const t = e.target as Record<string, unknown>;
    if (typeof t !== "object" || t === null || typeof t.id !== "string" || !t.id) return null;
  }
  return {
    id: e.id,
    modality: e.modality as ControlModality,
    type: e.type as ControlEventType,
    confidence,
    ts: e.ts,
    ...(e.target !== undefined ? { target: e.target as ControlTargetRef } : {}),
    ...(e.payload !== undefined && typeof e.payload === "object" && e.payload !== null
      ? { payload: e.payload as { text?: string } }
      : {}),
    ...(e.phase !== undefined ? { phase: e.phase as ControlEvent["phase"] } : {}),
  };
}

let eventSeq = 0;

/** Deterministic factory for internal adapters (id = unique per event). */
export function makeControlEvent(
  modality: ControlModality,
  type: ControlEventType,
  opts: {
    target?: ControlTargetRef;
    confidence?: number;
    payload?: { text?: string };
    phase?: ControlEvent["phase"];
  } = {}
): ControlEvent {
  eventSeq += 1;
  return {
    id: `${modality}-${type}-${Date.now()}-${eventSeq}`,
    modality,
    type,
    confidence: opts.confidence ?? 1,
    ts: Date.now(),
    ...(opts.target ? { target: opts.target } : {}),
    ...(opts.payload ? { payload: opts.payload } : {}),
    ...(opts.phase ? { phase: opts.phase } : {}),
  };
}
