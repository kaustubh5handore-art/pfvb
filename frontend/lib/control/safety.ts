/**
 * safety.ts — centralized safety/risk gate for control events (Phase 1).
 *
 * Maps a resolved control target + event into:
 *   LOW      → safe to execute through the existing Dora action seam
 *   CONFIRM  → route toward the EXISTING safe workflow (the target's own
 *              page/flow performs its established confirmation — the control
 *              layer never performs secure writes directly)
 *   BLOCKED  → unregistered target, disabled modality, or any attempt to
 *              bypass the secure workflow
 *
 * Deterministic. No scores invented: classification derives from the
 * registry risk class + the caller's enabled-modality state.
 */

import type { ControlEvent, ControlModality } from "./types";
import { getControlTarget, type ControlTarget } from "./targets";

export type SafetyClass = "low" | "confirm" | "blocked";

export interface SafetyContext {
  /** Modalities currently enabled by the user (settings-gated). */
  enabledModalities: ControlModality[];
}

export interface SafetyDecision {
  safety: SafetyClass;
  reason: string;
  target: ControlTarget | null;
}

export function classifySafety(
  event: ControlEvent,
  ctx: SafetyContext
): SafetyDecision {
  if (event.modality !== "keyboard" && event.modality !== "mouse" && event.modality !== "touch") {
    if (!ctx.enabledModalities.includes(event.modality)) {
      return {
        safety: "blocked",
        reason: `modality disabled: ${event.modality}`,
        target: null,
      };
    }
  }

  if (!event.target) {
    return {
      safety: "blocked",
      reason: "event has no registered target",
      target: null,
    };
  }

  const target = getControlTarget(event.target.id);
  if (!target) {
    return {
      safety: "blocked",
      reason: `unregistered control target: ${event.target.id}`,
      target: null,
    };
  }

  if (target.risk === "confirm") {
    return {
      safety: "confirm",
      reason: "routes toward the existing safe workflow",
      target,
    };
  }
  return { safety: "low", reason: "low-risk registered control", target };
}

/**
 * Execution decision for a classified event:
 *  - BLOCKED                → never execute
 *  - CONFIRM                → route toward the existing safe workflow (SPA
 *                             navigation to the flow page, which performs
 *                             its own established confirmation)
 *  - LOW + native semantics → observe only (native click/Enter already
 *                             handled it; never double-fire)
 *  - LOW without native semantics (task commands, future modalities) →
 *                             execute through the Dora action seam
 */
export function shouldExecute(
  safety: SafetyClass,
  opts: { nativeHandled: boolean }
): boolean {
  if (safety === "blocked") return false;
  if (opts.nativeHandled) return false;
  return true;
}
