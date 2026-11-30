/**
 * dispatch.ts — the SINGLE orchestrator dispatch gateway (Phase 1).
 *
 * Every ControlEvent funnels through dispatchControlEvent():
 *   normalize → resolve target → safety gate → (optionally) execute through
 *   the EXISTING Dora typed-action seam.
 *
 * Executor seam: DoraChat registers its existing runAction (which wraps
 * runDoraAction + task continuity) via setControlActionExecutor. When no
 * Dora instance is mounted, route targets are deferred honestly — the
 * control layer never builds a second execution path.
 *
 * Exactly-once: event ids are deduped (bounded memory) so one interaction
 * can never execute twice.
 */

import type { DoraAction } from "@/lib/dora/actions";
import { doraActions } from "@/lib/dora/actions";
import type { ControlEvent, ControlModality } from "./types";
import type { ControlTarget } from "./targets";
import { classifySafety } from "./safety";
import { getActiveTask } from "@/lib/dora/activeTask";

export interface ControlActionExecutor {
  /** Existing Dora execution seam (useDora.runAction → runDoraAction). */
  runAction: (action: DoraAction) => void;
}

let executor: ControlActionExecutor | null = null;

export function setControlActionExecutor(exec: ControlActionExecutor | null): void {
  executor = exec;
}

export function getControlActionExecutor(): ControlActionExecutor | null {
  return executor;
}

export type ControlDispatchStatus =
  | "executed"
  | "observed"
  | "blocked"
  | "deferred"
  | "duplicate"
  | "no-op";

export interface ControlDispatchResult {
  status: ControlDispatchStatus;
  reason: string;
  target: ControlTarget | null;
}

const PROCESSED_LIMIT = 100;
const processedIds = new Set<string>();

/**
 * Remote modalities (gaze/gesture/voice/head) currently ENABLED by the
 * user. Phase 1 ships with none (all camera/voice control OFF) — direct
 * modalities (mouse/touch/keyboard) are inherent user intent and always
 * allowed through the gate. Future phases add entries here behind
 * settings + permission prompts.
 */
let enabledRemoteModalities: ControlModality[] = [];

export function setEnabledRemoteModalities(list: ControlModality[]): void {
  enabledRemoteModalities = [...list];
}

/**
 * Phase 16: ADDITIVE modality lifecycle. The adapters previously each called
 * `setEnabledRemoteModalities([theirModality])` on start — a full REPLACE —
 * so starting Gesture Control while Gaze was running silently DISABLED gaze
 * at the safety gate ("modality disabled: gaze") even though its panel still
 * showed ON. Adapters now enable/disable their OWN modality only; the
 * replace-style setter remains for tests and full resets.
 */
export function enableRemoteModality(modality: ControlModality): void {
  if (!enabledRemoteModalities.includes(modality)) {
    enabledRemoteModalities = [...enabledRemoteModalities, modality];
  }
}

export function disableRemoteModality(modality: ControlModality): void {
  enabledRemoteModalities = enabledRemoteModalities.filter((m) => m !== modality);
}

export function getEnabledRemoteModalities(): ControlModality[] {
  return [...enabledRemoteModalities];
}

function markProcessed(id: string): boolean {
  if (processedIds.has(id)) return false;
  processedIds.add(id);
  if (processedIds.size > PROCESSED_LIMIT) {
    const oldest = processedIds.values().next().value;
    if (oldest !== undefined) processedIds.delete(oldest);
  }
  return true;
}

function routeActionFor(target: ControlTarget): DoraAction {
  if (target.action.kind === "dora") return target.action.build();
  return doraActions.openFeature(target.action.href);
}

/**
 * Dispatch one normalized ControlEvent.
 *
 * @param event      normalized ControlEvent (types.normalizeControlEvent)
 * @param opts.execute  false → observe/classify only (native semantics
 *                       already handled the activation; never double-fire)
 */
export function dispatchControlEvent(
  event: ControlEvent,
  opts: { execute?: boolean } = {}
): ControlDispatchResult {
  if (!markProcessed(event.id)) {
    return { status: "duplicate", reason: "event already dispatched", target: null };
  }

  // Target-less task commands (Escape→cancel, ArrowRight→next) route to the
  // ACTIVE TASK's own feature-owned handlers — the same trust model as the
  // Phase B active-task registry. LOW-risk by the Phase 0 safety map; the
  // handlers are honest per phase and never perform secure writes.
  if (!event.target) {
    const task = getActiveTask();
    if (!task) {
      return { status: "no-op", reason: "no active task for task command", target: null };
    }
    const handlerId =
      event.type === "cancel"
        ? "stopNavigation"
        : event.type === "next"
          ? "nextInstruction"
          : null;
    if (!handlerId) {
      return { status: "blocked", reason: "unsupported task command", target: null };
    }
    const handler = task.handlers.find((h) => h.id === handlerId);
    if (!handler) {
      return { status: "no-op", reason: "active task has no such handler", target: null };
    }
    handler.run();
    return {
      status: "executed",
      reason: `active task handler (${handlerId})`,
      target: null,
    };
  }

  const decision = classifySafety(event, {
    // Direct modalities (mouse/touch/keyboard) are inherent user intent and
    // always allowed; remote modalities only when enabled (Phase 1: none).
    enabledModalities: ["mouse", "touch", "keyboard", ...enabledRemoteModalities],
  });

  if (decision.safety === "blocked") {
    return { status: "blocked", reason: decision.reason, target: decision.target };
  }

  const execute = opts.execute !== false;
  if (!execute) {
    return {
      status: "observed",
      reason: decision.reason,
      target: decision.target,
    };
  }

  if (!executor) {
    return {
      status: "deferred",
      reason: "no Dora instance mounted — event recorded, not executed",
      target: decision.target,
    };
  }

  const target = decision.target;
  if (!target) {
    return { status: "no-op", reason: "targetless event has no execution mapping", target: null };
  }

  executor.runAction(routeActionFor(target));
  return {
    status: "executed",
    reason: `executed via existing Dora action seam (${target.id})`,
    target,
  };
}

/** Test/reset helper — clears the exactly-once ledger and executor. */
export function resetControlDispatch(): void {
  processedIds.clear();
  executor = null;
  enabledRemoteModalities = [];
}
