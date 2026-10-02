import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  documentResultKind,
  isActable,
  isRepeatedCue,
  moneyResultKind,
  needsClarification,
  sanitizeConfidence,
} from "@/lib/dora/confidence";

/**
 * P1 — confidence + verification contract. Every decision derives from
 * signals that ALREADY exist in the repository (no new model, no scores).
 */

describe("confidence helpers", () => {
  it("sanitizeConfidence: unknown/missing values fall to low (safe default)", () => {
    expect(sanitizeConfidence("high")).toBe("high");
    expect(sanitizeConfidence("MEDIUM")).toBe("medium");
    expect(sanitizeConfidence("low")).toBe("low");
    expect(sanitizeConfidence("unclear")).toBe("low");
    expect(sanitizeConfidence(undefined)).toBe("low");
    expect(sanitizeConfidence(null)).toBe("low");
    expect(sanitizeConfidence(42)).toBe("low");
  });

  it("isActable / needsClarification", () => {
    expect(isActable("high")).toBe(true);
    expect(isActable("medium")).toBe(true);
    expect(isActable("low")).toBe(false);
    expect(needsClarification("low")).toBe(true);
    expect(needsClarification("medium")).toBe(false);
  });
});

describe("money result kind (P1 money reader)", () => {
  it("high confidence + real denomination → announce", () => {
    expect(
      moneyResultKind({ denomination: "Rs 500", confidence: "high" })
    ).toBe("announce");
    expect(
      moneyResultKind({ denomination: "Rs 100", confidence: "medium" })
    ).toBe("announce");
  });

  it("low confidence → retake, EVEN when a denomination is present (never speak a guess)", () => {
    expect(moneyResultKind({ denomination: "Rs 500", confidence: "low" })).toBe("retake");
  });

  it("missing confidence → retake (safe default)", () => {
    expect(moneyResultKind({ denomination: "Rs 500", confidence: undefined as never })).toBe("retake");
  });

  it("UNCLEAR / NOT_A_NOTE → retake regardless of confidence", () => {
    expect(moneyResultKind({ denomination: "UNCLEAR", confidence: "high" })).toBe("retake");
    expect(moneyResultKind({ denomination: "NOT_A_NOTE", confidence: "medium" })).toBe("retake");
  });
});

describe("document result kind (P1 document reader)", () => {
  it("medium/high → announce (existing honest flow)", () => {
    expect(documentResultKind("high")).toBe("announce");
    expect(documentResultKind("medium")).toBe("announce");
    expect(documentResultKind(undefined)).toBe("announce"); // old deployments
  });

  it("low → retake hint", () => {
    expect(documentResultKind("low")).toBe("retake");
  });
});

describe("navigate repeated-cue suppression (P1)", () => {
  const T0 = 1_000_000;
  const prev = { text: "Aage seedi hai upar.", level: "normal", at: T0 };

  it("same non-critical cue within the window → suppressed", () => {
    expect(isRepeatedCue(prev, "Aage seedi hai upar.", "normal", T0 + 2000)).toBe(true);
  });

  it("outside the window → not suppressed", () => {
    expect(isRepeatedCue(prev, "Aage seedi hai upar.", "normal", T0 + 6001)).toBe(false);
  });

  it("changed cue → never suppressed", () => {
    expect(isRepeatedCue(prev, "Aage darwaza hai.", "normal", T0 + 1000)).toBe(false);
  });

  it("critical cues are NEVER suppressed (even identical, even instantly)", () => {
    expect(isRepeatedCue(prev, "RUKO! Gaadi aa rahi hai.", "critical", T0 + 1)).toBe(false);
    const critPrev = { text: "RUKO! Gaadi aa rahi hai.", level: "critical", at: T0 };
    expect(isRepeatedCue(critPrev, "RUKO! Gaadi aa rahi hai.", "critical", T0 + 1)).toBe(false);
  });

  it("critical previous cue still allows a new non-critical cue", () => {
    const critPrev = { text: "RUKO! Khadda hai aage.", level: "critical", at: T0 };
    expect(isRepeatedCue(critPrev, "Raasta saaf hai.", "clear", T0 + 500)).toBe(false);
  });

  it("no previous cue → not suppressed", () => {
    expect(isRepeatedCue(null, "anything", "normal", T0)).toBe(false);
  });
});
