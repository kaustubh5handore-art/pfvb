/**
 * domTargets.ts — DOM-native control activation for remote modalities
 * (Phase 16).
 *
 * Root cause this exists to fix (user-validated on /settings): gaze hit-
 * testing resolves targets via `elementFromPoint(...).closest(
 * "[data-pfvb-control]")` and gesture PINCH resolves via the FOCUSED such
 * element — but the only elements that ever carried the attribute were the
 * home quick-action cards / header link. On the Accessibility Center
 * (`/settings`) there were ZERO targets, so gaze dwell could never
 * accumulate ("Looking at: —" forever) and pinch was always "no-target":
 * camera ON, recognition running, interaction impossible.
 *
 * The existing registry (`targets.ts`) maps ids to Dora route/action
 * execution and is deliberately NOT a DOM activator — it must not become
 * one. This module is the separate, narrow counterpart: an opt-in whitelist
 * of the control panels' OWN semantic buttons (Start/Pause/Resume/Stop/
 * Recalibrate). Activation uses the element's native `.click()` — the exact
 * path a mouse click or keyboard Enter already takes (React onClick
 * handlers, disabled guards, focus rules) — so remote modalities never
 * build a second execution path, never mutate component state directly,
 * and never bypass a control's own disabled state.
 *
 * Safety rules:
 *  - Only the fixed whitelist ids below can ever be activated — an unknown
 *    id is refused, never guessed.
 *  - The element must be a real interactive control (button/link/input/
 *    select/textarea or an equivalent ARIA role) and not disabled.
 *  - LOW-risk by the Phase 0 safety map: session lifecycle controls only
 *    (reversible, non-destructive — no SOS/grievance/secure writes).
 *  - Returns an honest result for every refusal; never throws, never
 *    fabricates success.
 */

export interface DomControlTarget {
  /** Stable `data-pfvb-control` id (must match the panel markup). */
  id: string;
  /** Human-readable label for status/diagnostics lines. */
  label: string;
}

/** The whitelist — session-lifecycle controls of the two panels. */
export const DOM_CONTROL_TARGETS: DomControlTarget[] = [
  { id: "gesture-start", label: "Start gesture control" },
  { id: "gesture-pause", label: "Pause gesture control" },
  { id: "gesture-resume", label: "Resume gesture control" },
  { id: "gesture-stop", label: "Stop gesture control" },
  { id: "gaze-start", label: "Start gaze control" },
  { id: "gaze-pause", label: "Pause gaze control" },
  { id: "gaze-resume", label: "Resume gaze control" },
  { id: "gaze-stop", label: "Stop gaze control" },
  { id: "gaze-recalibrate", label: "Recalibrate gaze" },
  { id: "gaze-voice", label: "Toggle voice guidance" },
  { id: "gaze-repeat-instruction", label: "Repeat instruction" },
];

export type DomActivationResult =
  | { activated: true; label: string }
  | { activated: false; reason: string };

/** Interactive elements a remote modality may natively activate. */
const INTERACTIVE_SELECTOR =
  'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="switch"], [role="tab"], [role="link"]';

export function getDomControlTarget(id: string): DomControlTarget | null {
  return DOM_CONTROL_TARGETS.find((t) => t.id === id) ?? null;
}

export function domControlTargetIds(): string[] {
  return DOM_CONTROL_TARGETS.map((t) => t.id);
}

/**
 * Natively activate one whitelisted DOM control (`.click()` — the same
 * semantics a real mouse click has). Every refusal is honest and specific;
 * success reports the control's label for diagnostics.
 */
export function activateDomControlTarget(id: string): DomActivationResult {
  const target = getDomControlTarget(id);
  if (!target) {
    return { activated: false, reason: `"${id}" is not in the DOM control whitelist` };
  }
  if (typeof document === "undefined") {
    return { activated: false, reason: "no document — cannot activate a DOM control" };
  }
  // `target.id` comes from the fixed whitelist above — never user input —
  // so it is safe to interpolate without CSS.escape.
  const el = document.querySelector<HTMLElement>(`[data-pfvb-control="${target.id}"]`);
  if (!el) {
    return { activated: false, reason: `no element marked "${target.id}" on this page` };
  }
  if (!el.matches(INTERACTIVE_SELECTOR)) {
    return { activated: false, reason: `element "${target.id}" is not an interactive control` };
  }
  const disabled =
    (el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)
      .disabled === true || el.getAttribute("aria-disabled") === "true";
  if (disabled) {
    return { activated: false, reason: `"${target.label}" is disabled right now` };
  }
  el.click(); // native semantics — never a second execution path
  return { activated: true, label: target.label };
}
