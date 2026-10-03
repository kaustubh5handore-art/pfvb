/**
 * keyboard.ts — keyboard control adapter (Phase 1).
 *
 * Uses NATIVE browser semantics wherever they already work:
 *  - Enter/Space on a focused registered control → native activation runs;
 *    the adapter only emits an observed ControlEvent (no re-dispatch, no
 *    double-fire).
 *  - Escape → dispatches cancel to the ACTIVE TASK's own handler (feature-
 *    owned closure, e.g. Journey "मार्गदर्शन बंद करें") when one exists —
 *    executed through the dispatch gateway, never run here directly.
 *  - ArrowRight → dispatches "next" to the active task when it supports it.
 *  - ArrowLeft → intentionally unmapped in Phase 1 (no safe "previous"
 *    context exists yet) — documented, not a bug.
 *
 * Never breaks typing: keydown inside input/textarea/select/contenteditable
 * is ignored entirely. Never overrides defaultPrevented events.
 */

import { getActiveTask } from "@/lib/dora/activeTask";
import { makeControlEvent, type ControlEvent } from "../types";

export interface KeyboardAdapterOptions {
  enabled: boolean;
  /** Dispatch gateway (lib/control/dispatch.ts). */
  onEvent: (event: ControlEvent, execute: boolean) => void;
  /** Focused registered target id, or null. */
  getFocusedTargetId: () => string | null;
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function focusedControlId(): string | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return null;
  const marked = el.closest<HTMLElement>("[data-pfvb-control]");
  return marked?.dataset.pfvbControl ?? null;
}

export function attachKeyboardAdapter(opts: KeyboardAdapterOptions): () => void {
  const handler = (event: KeyboardEvent) => {
    if (!opts.enabled || event.defaultPrevented) return;
    if (isTextEntry(event.target)) return;

    const task = getActiveTask();

    if (event.key === "Enter" || event.key === " ") {
      // Native activation handles the control; the adapter only normalizes
      // the interaction into an observed ControlEvent (no preventDefault).
      const targetId = focusedControlId();
      if (targetId) {
        opts.onEvent(
          makeControlEvent("keyboard", "select", {
            target: { id: targetId },
            confidence: 1,
          }),
          false
        );
      }
      return;
    }

    if (event.key === "Escape") {
      // Cancel belongs to the ACTIVE TASK (feature-owned handler, honest
      // per phase). No active task → nothing to cancel, no interception.
      // The gateway runs the feature-owned handler; the adapter never does.
      const stop = task?.handlers.find((h) => h.id === "stopNavigation");
      if (!stop) return;
      event.preventDefault();
      opts.onEvent(
        makeControlEvent("keyboard", "cancel", { confidence: 1 }),
        true
      );
      return;
    }

    if (event.key === "ArrowRight") {
      // "Next" only where the active task supports it (e.g. Journey's next
      // instruction). ArrowLeft is deliberately unmapped in Phase 1.
      const next = task?.handlers.find((h) => h.id === "nextInstruction");
      if (!next) return;
      event.preventDefault();
      opts.onEvent(
        makeControlEvent("keyboard", "next", { confidence: 1 }),
        true
      );
      return;
    }
    // ArrowLeft and everything else: native browser behavior, untouched.
  };

  document.addEventListener("keydown", handler);
  return () => document.removeEventListener("keydown", handler);
}
