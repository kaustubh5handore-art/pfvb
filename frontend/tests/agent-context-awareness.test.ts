import { describe, expect, it } from "vitest";

import {
  STATE_LABELS,
  STATE_DESCRIPTIONS,
  type AgentExpressionState,
} from "@/components/agent/AgentExpression";

/**
 * Pure state-resolver representing the context-aware logic used across
 * DoraChat, VoiceWelcome, AskPage, SimplifyPage, and AccessPage.
 */
function resolveAgentState(ctx: {
  offline?: boolean;
  error?: string | null;
  listening?: boolean;
  loading?: boolean;
  speaking?: boolean;
  success?: boolean;
  warning?: boolean;
  verified?: boolean;
  requirePrivacy?: boolean;
  explaining?: boolean;
}): AgentExpressionState {
  if (ctx.offline) return "offline";
  if (ctx.error) return "error";
  if (ctx.requirePrivacy && !ctx.verified) return "privacy";
  if (ctx.warning) return "warning";
  if (ctx.listening) return "listening";
  if (ctx.loading) return "thinking";
  if (ctx.speaking) return "speaking";
  if (ctx.success) return "success";
  if (ctx.explaining) return "explaining";
  return "idle";
}

describe("Agent Context-Aware State Resolver", () => {
  it("1. Maps active microphone directly to LISTENING state", () => {
    const st = resolveAgentState({ listening: true });
    expect(st).toBe("listening");
    expect(STATE_LABELS[st]).toBe("Listening");
  });

  it("2. Does NOT show LISTENING when microphone is inactive", () => {
    const st = resolveAgentState({ listening: false });
    expect(st).not.toBe("listening");
    expect(st).toBe("idle");
  });

  it("3. Switches to THINKING during speech recognition / AI loading", () => {
    const st = resolveAgentState({ listening: false, loading: true });
    expect(st).toBe("thinking");
    expect(STATE_LABELS[st]).toBe("Thinking");
  });

  it("4. Switches to SPEAKING when voice synthesis is active", () => {
    const st = resolveAgentState({ speaking: true });
    expect(st).toBe("speaking");
    expect(STATE_LABELS[st]).toBe("Speaking");
  });

  it("5. Switches to SUCCESS only when task explicitly succeeds", () => {
    const st = resolveAgentState({ success: true });
    expect(st).toBe("success");
    expect(STATE_LABELS[st]).toBe("Done");
  });

  it("6. Does NOT display SUCCESS during loading or idle states", () => {
    expect(resolveAgentState({ loading: true, success: false })).toBe("thinking");
    expect(resolveAgentState({ success: false })).toBe("idle");
  });

  it("7. Switches to WARNING when confidence or risk flag warrants alert", () => {
    const st = resolveAgentState({ warning: true });
    expect(st).toBe("warning");
    expect(STATE_LABELS[st]).toBe("Notice");
  });

  it("8. Switches to ERROR when an API or microphone failure occurs", () => {
    const st = resolveAgentState({ error: "Network timeout" });
    expect(st).toBe("error");
    expect(STATE_LABELS[st]).toBe("Needs attention");
  });

  it("9. Switches to OFFLINE when network connectivity is lost", () => {
    const st = resolveAgentState({ offline: true, listening: true });
    expect(st).toBe("offline");
    expect(STATE_LABELS[st]).toBe("Offline");
  });

  it("10. Switches to PRIVACY when unverified and privacy gate is active", () => {
    const st = resolveAgentState({ requirePrivacy: true, verified: false });
    expect(st).toBe("privacy");
    expect(STATE_LABELS[st]).toBe("Privacy protected");
  });

  it("11. Unlocks out of PRIVACY once verified", () => {
    const st = resolveAgentState({ requirePrivacy: true, verified: true, listening: true });
    expect(st).toBe("listening");
  });

  it("12. All 12 states have valid human-readable labels and accessible descriptions", () => {
    const ALL_STATES: AgentExpressionState[] = [
      "idle",
      "listening",
      "thinking",
      "processing",
      "speaking",
      "explaining",
      "helping",
      "success",
      "warning",
      "error",
      "offline",
      "privacy",
    ];

    for (const s of ALL_STATES) {
      expect(STATE_LABELS[s]).toBeTruthy();
      expect(STATE_DESCRIPTIONS[s]).toBeTruthy();
    }
  });
});
