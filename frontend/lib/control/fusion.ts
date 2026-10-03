/**
 * fusion.ts — deterministic control-event fusion (Phase 1 foundation).
 *
 * When multiple modalities produce candidate events inside one fusion
 * window, exactly one winner is chosen by PRECEDENCE — never by ML, never
 * probabilistically:
 *
 *   1. direct mouse/touch/keyboard  (explicit user intent, rank 0)
 *   2. explicit voice               (rank 1)
 *   3. confirmed gesture            (rank 2)
 *   4. gaze dwell                   (rank 3)
 *
 * Conflict rules:
 *   - A lower-priority event never overrides a higher-priority one.
 *   - Two conflicting same-priority events with different targets → NO
 *     winner (execute neither; the UI asks the user to be explicit).
 *   - Same priority, same target → earliest event wins.
 *   - Events outside the fusion window are not competitors.
 */

import type { ControlEvent, ControlModality } from "./types";

export const FUSION_WINDOW_MS = 500;

/** Lower rank = higher precedence (direct input first). */
const MODALITY_PRECEDENCE: Record<ControlModality, number> = {
  mouse: 0,
  touch: 0,
  keyboard: 0,
  voice: 1,
  gesture: 2,
  head: 3,
  gaze: 3,
};

export function modalityPrecedence(modality: ControlModality): number {
  return MODALITY_PRECEDENCE[modality] ?? 3;
}

export interface FusionResult {
  winner: ControlEvent | null;
  /** Rejected competitors (same window, lower precedence or conflicts). */
  rejected: ControlEvent[];
  conflict: boolean;
}

/**
 * Fuse candidate events into at most one winner. Pure function — fully
 * unit-testable, no DOM, no time source (caller supplies `now`).
 */
export function fuseEvents(
  candidates: ControlEvent[],
  now: number,
  windowMs: number = FUSION_WINDOW_MS
): FusionResult {
  const inWindow = candidates
    .filter((e) => now - e.ts <= windowMs)
    .sort((a, b) => a.ts - b.ts);
  if (inWindow.length === 0) return { winner: null, rejected: [], conflict: false };

  const rejected: ControlEvent[] = [];
  let winner = inWindow[0];
  let conflict = false;

  for (const candidate of inWindow.slice(1)) {
    const winnerRank = modalityPrecedence(winner.modality);
    const candidateRank = modalityPrecedence(candidate.modality);

    if (candidateRank < winnerRank) {
      // Strictly higher precedence → candidate wins, old winner rejected.
      rejected.push(winner);
      winner = candidate;
    } else if (
      candidateRank === winnerRank &&
      candidate.target?.id !== winner.target?.id
    ) {
      // Same precedence, different intent → deterministic conflict:
      // execute neither, let the user be explicit.
      conflict = true;
      rejected.push(candidate);
      continue;
    } else {
      rejected.push(candidate);
    }
  }

  if (conflict) return { winner: null, rejected, conflict };
  return { winner, rejected, conflict };
}
