/**
 * confidence.ts — PFVB's confidence + verification contract (P1).
 *
 * A SMALL, reusable layer over confidence signals that ALREADY exist in the
 * repository — no new model, no new scores, no new AI calls:
 *
 *   - Money Reader:  /api/identify already returns confidence high|medium|low
 *                    (router sanitizes unknown values to "low").
 *   - Document:      Gemini prompt reports honesty about unreadable images
 *                    (structured confidence field added P1, mirroring the
 *                    proven identify JSON contract).
 *   - Emotion:       the self-trained classifier already exposes
 *                    detect_with_confidence() with class probabilities.
 *   - Navigate:      cue text + danger level (priority_queue semantics).
 *
 * Rules encoded here:
 *   high/medium → act (existing honest per-feature behavior)
 *   low         → NEVER act as if certain: ask, retry, or clarify
 *   critical safety cues are NEVER suppressed
 */

export type Confidence = "high" | "medium" | "low";

/** Coerce an untrusted confidence string to a known value (low = safe default). */
export function sanitizeConfidence(value: unknown): Confidence {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "high" || v === "medium" || v === "low") return v;
  return "low";
}

/** high/medium are safe to act on with the existing honest behavior. */
export function isActable(confidence: Confidence): boolean {
  return confidence === "high" || confidence === "medium";
}

/** low confidence means: ask / retry / clarify — never act as certain. */
export function needsClarification(confidence: Confidence): boolean {
  return confidence === "low";
}

// ---------------------------------------------------------------------------
// Money Reader outcome
// ---------------------------------------------------------------------------

export interface MoneyIdentifyResult {
  denomination: string;
  confidence: Confidence | string;
}

export type MoneyOutcome = "announce" | "retake";

/**
 * Decide the Money Reader flow from the router's own signals:
 *  - NOT_A_NOTE / UNCLEAR denomination → retake (model was honest)
 *  - low confidence → retake (never speak a guessed denomination)
 *  - medium/high with a real denomination → announce normally
 */
export function moneyResultKind(res: MoneyIdentifyResult): MoneyOutcome {
  const denom = String(res.denomination ?? "").toUpperCase();
  if (denom === "NOT_A_NOTE" || denom === "UNCLEAR") return "retake";
  if (!isActable(sanitizeConfidence(res.confidence))) return "retake";
  return "announce";
}

// ---------------------------------------------------------------------------
// Document Reader outcome
// ---------------------------------------------------------------------------

export type DocumentOutcome = "announce" | "retake";

/**
 * Document uses the same act/retake contract. `undefined` (older backend
 * deployments without the field) → treated as "medium": the guidance text
 * is honest regardless, so the existing flow continues.
 */
export function documentResultKind(
  confidence: Confidence | string | undefined
): DocumentOutcome {
  const c = confidence == null ? "medium" : sanitizeConfidence(confidence);
  return isActable(c) ? "announce" : "retake";
}

// ---------------------------------------------------------------------------
// Navigate repeated-cue suppression
// ---------------------------------------------------------------------------

export interface CueSnapshot {
  text: string;
  level: string; // critical | warning | normal | clear
  at: number; // Date.now() of last announcement
}

/** Same non-critical cue inside the window → suppress the repeat. */
export function isRepeatedCue(
  prev: CueSnapshot | null,
  text: string,
  level: string,
  now: number,
  windowMs = 6000
): boolean {
  if (!prev) return false;
  // Safety-critical alerts are NEVER suppressed.
  if (level === "critical" || prev.level === "critical") return false;
  if (prev.text !== text) return false;
  return now - prev.at < windowMs;
}
