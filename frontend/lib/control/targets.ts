/**
 * targets.ts — declarative control target registry (Phase 1).
 *
 * Every entry maps a stable control id (`data-pfvb-control="<id>"`) to its
 * existing PFVB semantics. The registry NEVER executes anything itself:
 * execution goes through the existing Dora typed-action seam
 * (lib/control/dispatch.ts → registered executor → runDoraAction).
 *
 * Ground rules:
 *  - Only controls that already exist as semantic HTML/flows.
 *  - Risk classes follow the Phase 0 safety map:
 *      LOW    → navigate/ask/back/cancel (read-like, reversible)
 *      CONFIRM→ sos/grievance (routes toward the EXISTING safe workflow —
 *               the control layer never performs secure writes directly)
 *  - Duplicate ids are rejected at construction (first wins is NOT silent —
 *    buildRegistry reports them so tests can assert registry hygiene).
 */

import { doraActions, type DoraAction } from "@/lib/dora/actions";

export type ControlTargetId =
  | "navigate"
  | "ask"
  | "grievance"
  | "sos"
  | "back"
  | "cancel";

export type ControlRiskClass = "low" | "confirm";

export type ControlTargetAction =
  | { kind: "route"; href: string }
  | { kind: "dora"; build: () => DoraAction };

export interface ControlTarget {
  id: ControlTargetId;
  /** Human-readable label for status/feedback (localized by the caller). */
  label: string;
  risk: ControlRiskClass;
  action: ControlTargetAction;
}

export interface ControlRegistry {
  targets: ControlTarget[];
  byId: Record<string, ControlTarget>;
  duplicateIds: string[];
}

export function buildRegistry(entries: ControlTarget[]): ControlRegistry {
  const byId: Record<string, ControlTarget> = {};
  const duplicateIds: string[] = [];
  for (const entry of entries) {
    if (byId[entry.id]) {
      duplicateIds.push(entry.id);
      continue; // first wins; duplicates are reported, never silent
    }
    byId[entry.id] = entry;
  }
  return { targets: entries, byId, duplicateIds };
}

/** The registry: only controls that already exist in PFVB today. */
export const CONTROL_TARGETS: ControlTarget[] = [
  {
    id: "navigate",
    label: "Navigate",
    risk: "low",
    action: { kind: "route", href: "/navigate" },
  },
  {
    id: "ask",
    label: "Ask Dora",
    risk: "low",
    action: { kind: "route", href: "/ask" },
  },
  {
    id: "grievance",
    label: "File a complaint",
    risk: "confirm",
    action: { kind: "route", href: "/grievance" },
  },
  {
    id: "sos",
    label: "Emergency help",
    risk: "confirm",
    action: { kind: "route", href: "/sos" },
  },
  {
    id: "back",
    label: "Go back",
    risk: "low",
    action: { kind: "dora", build: () => doraActions.goBack() },
  },
  {
    id: "cancel",
    label: "Cancel current step",
    risk: "low",
    action: { kind: "dora", build: () => doraActions.cancelPending() },
  },
];

const REGISTRY = buildRegistry(CONTROL_TARGETS);

export function getControlTarget(id: string): ControlTarget | null {
  return REGISTRY.byId[id] ?? null;
}

export function controlRegistryStats(): { count: number; duplicateIds: string[] } {
  return { count: REGISTRY.targets.length, duplicateIds: REGISTRY.duplicateIds };
}
