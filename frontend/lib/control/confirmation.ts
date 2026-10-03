/**
 * confirmation.ts — pending-confirmation seam for gesture confirmation
 * (Phase 2, minimal).
 *
 * THUMB_UP may confirm an action ONLY while a confirmation is actually
 * pending AND that confirmation explicitly opted into gesture confirmation.
 * Existing PFVB flows (grievance submit, SOS armed button, Journey task
 * confirmations) keep owning their own confirm UI — this seam only lets
 * them EXPOSE an equivalent of "press the confirm button" to gestures.
 * Nothing here performs a secure write: onConfirm() is the flow's own
 * existing confirm routine.
 *
 * V1: no flow registers yet (documented seam) — so a thumb-up is always an
 * honest no-op today; tests pin the gating so wiring a flow later cannot
 * silently bypass it.
 */

export interface PendingConfirmation {
  /** Human-readable label for status feedback. */
  label: string;
  /** Only gesture-confirmable confirmations accept THUMB_UP. */
  gestureConfirmable: boolean;
  /** The flow's OWN confirm routine (never built by the control layer). */
  onConfirm: () => void;
}

let pending: PendingConfirmation | null = null;

export function setPendingConfirmation(c: PendingConfirmation | null): void {
  pending = c;
}

export function getPendingConfirmation(): PendingConfirmation | null {
  return pending ? { ...pending } : null;
}

/** Consume the pending confirmation (clears it) — one thumb-up, one action. */
export function consumePendingConfirmation(): PendingConfirmation | null {
  const c = pending;
  pending = null;
  return c;
}

/** Test-only reset. */
export function resetPendingConfirmationForTests(): void {
  pending = null;
}
