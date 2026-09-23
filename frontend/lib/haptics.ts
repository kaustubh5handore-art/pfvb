/**
 * haptics.ts — PFVB's vibration language for DeafBlind users and anyone
 * who benefits from multi-sensory feedback.
 *
 * Distinct, learnable patterns: a long buzz means DANGER, a double pulse
 * means "action confirmed", a single short tick means "OK / path clear".
 * Menu navigation uses counted pulses (1..N) so a DeafBlind user can feel
 * which item was selected. Patterns stay short — wearables truncate long
 * sequences.
 */

export type PatternName =
  | "confirm" // action accepted / page opening
  | "clear" // path clear / OK
  | "warning" // careful / attention
  | "critical" // STOP / danger
  | "menuTick" // one menu step
  | "sos"; // emergency panel opened

const PATTERNS: Record<PatternName, number | number[]> = {
  confirm: [60, 40, 60],
  clear: 40,
  warning: [100, 60, 100],
  critical: [400, 80, 400, 80, 400],
  menuTick: 30,
  sos: [600, 150, 600],
};

/** Fire a named vibration pattern. Silently no-ops where unsupported. */
export function vibrate(pattern: PatternName): void {
  if (typeof navigator === "undefined" || !navigator.vibrate) return;
  try {
    navigator.vibrate(PATTERNS[pattern]);
  } catch {
    // Some engines throw on unusual pattern values — never let haptics
    // break an interaction.
  }
}

/** Counted pulses for menu selection: item 1 -> 1 pulse, item 4 -> 4. */
export function vibrateCount(n: number): void {
  if (typeof navigator === "undefined" || !navigator.vibrate) return;
  const count = Math.max(1, Math.min(9, n));
  const pattern: number[] = [];
  for (let i = 0; i < count; i++) {
    if (i > 0) pattern.push(120);
    pattern.push(90);
  }
  try {
    navigator.vibrate(pattern);
  } catch {
    /* ignore */
  }
}

/** Human-readable legend for teaching the vibration language in the UI. */
export const HAPTIC_LEGEND: { pattern: PatternName; meaning: string }[] = [
  { pattern: "confirm", meaning: "Action confirmed — opening your choice" },
  { pattern: "clear", meaning: "OK / path is clear" },
  { pattern: "warning", meaning: "Careful — attention needed" },
  { pattern: "critical", meaning: "DANGER — stop" },
  { pattern: "menuTick", meaning: "Menu step (with counted pulses)" },
  { pattern: "sos", meaning: "Emergency panel opened" },
];
