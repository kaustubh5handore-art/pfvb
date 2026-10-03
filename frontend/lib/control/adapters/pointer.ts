/**
 * pointer.ts — pointer/touch control adapter (Phase 1).
 *
 * OBSERVES explicit activation of registered controls; it does NOT replace
 * or duplicate native click/touch behavior:
 *  - a click/tap on a registered control emits ONE observed select event
 *    (no preventDefault, no synthetic re-click, no double navigation);
 *  - unregistered clicks are ignored entirely;
 *  - the closest [data-pfvb-control] ancestor wins (icons inside cards).
 */

import { makeControlEvent, type ControlEvent } from "../types";

export interface PointerAdapterOptions {
  enabled: boolean;
  /** Dispatch gateway (lib/control/dispatch.ts). */
  onEvent: (event: ControlEvent, execute: boolean) => void;
}

function closestControl(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>("[data-pfvb-control]");
}

export function attachPointerAdapter(opts: PointerAdapterOptions): () => void {
  const handler = (event: MouseEvent) => {
    if (!opts.enabled || event.defaultPrevented) return;
    const control = closestControl(event.target);
    if (!control) return;
    const id = control.dataset.pfvbControl;
    if (!id) return;
    // Observe-only: native activation (navigation/panel) continues unchanged.
    opts.onEvent(
      makeControlEvent("mouse", "select", {
        target: { id },
        confidence: 1,
        phase: "commit",
      }),
      false
    );
  };

  document.addEventListener("click", handler, true); // capture: observe, never block
  return () => document.removeEventListener("click", handler, true);
}
