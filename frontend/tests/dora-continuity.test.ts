/**
 * Dora task continuity tests (V2 Phase 8).
 *
 * Verifies the continuity action layer: the new intents resolve to the
 * correct typed actions, the executor dispatches to the right context
 * controls, unsafe actions are refused, and a multi-step chain works.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  doraActions,
  DoraAction,
  DoraActionContext,
  runDoraAction,
} from "@/lib/dora/actions";
import { matchIntent } from "@/lib/dora/intents";

function makeCtx() {
  return {
    push: vi.fn(),
    back: vi.fn(),
    setSetting: vi.fn(),
    readPageAloud: vi.fn(),
    repeatLast: vi.fn(),
    stopSpeech: vi.fn(),
    showHelp: vi.fn(),
    startOver: vi.fn(),
    cancelPending: vi.fn(),
    continueLastFeature: vi.fn(),
  };
}

let ctx: DoraActionContext;

beforeEach(() => {
  ctx = makeCtx();
});

describe("continuity intents resolve to typed actions", () => {
  it('"Start over" → start_over', () => {
    expect(matchIntent("Start over")?.type).toBe("start_over");
  });
  it('"Cancel" → cancel_pending', () => {
    expect(matchIntent("Cancel")?.type).toBe("cancel_pending");
  });
  it('"Continue" → continue_last_feature', () => {
    expect(matchIntent("Continue")?.type).toBe("continue_last_feature");
  });
  it('"Where am I?" → show_help (context answer)', () => {
    expect(matchIntent("Where am I?")?.type).toBe("show_help");
  });
  it("Marathi/Hindi continuity markers resolve", () => {
    expect(matchIntent("रद्द करा")?.type).toBe("cancel_pending");
    expect(matchIntent("जारी रखें")?.type).toBe("continue_last_feature");
    expect(matchIntent("फिर से शुरू")?.type).toBe("start_over");
  });
});

describe("executor dispatches to the right control", () => {
  it("start_over action calls ctx.startOver", () => {
    runDoraAction(doraActions.startOver(), ctx);
    expect(ctx.startOver).toHaveBeenCalledTimes(1);
  });
  it("cancel_pending action calls ctx.cancelPending", () => {
    runDoraAction(doraActions.cancelPending(), ctx);
    expect(ctx.cancelPending).toHaveBeenCalledTimes(1);
  });
  it("continue_last_feature action calls ctx.continueLastFeature", () => {
    runDoraAction(doraActions.continueLastFeature(), ctx);
    expect(ctx.continueLastFeature).toHaveBeenCalledTimes(1);
  });
  it("multi-step chain: open → continue → back", () => {
    runDoraAction(doraActions.openFeature("/document"), ctx);
    expect(ctx.push).toHaveBeenCalledWith("/document");
    runDoraAction(doraActions.continueLastFeature(), ctx);
    expect(ctx.continueLastFeature).toHaveBeenCalledTimes(1);
    runDoraAction(doraActions.goBack(), ctx);
    expect(ctx.back).toHaveBeenCalledTimes(1);
  });
});

describe("safety guards", () => {
  it("refuses actions targeting external routes", () => {
    const unsafe: DoraAction = { type: "open_feature", route: "https://evil.example.com", risk: "low" };
    runDoraAction(unsafe, ctx);
    expect(ctx.push).not.toHaveBeenCalled();
  });
  it("refuses non-whitelisted setting keys", () => {
    const unsafe: DoraAction = {
      type: "change_setting",
      settingKey: "serviceRoleKey" as unknown as DoraAction["settingKey"],
      settingValue: "anything",
      risk: "low",
    };
    runDoraAction(unsafe, ctx);
    expect(ctx.setSetting).not.toHaveBeenCalled();
  });
  it("change_setting whitelist still allows real accessibility keys", () => {
    runDoraAction(doraActions.changeSetting("textSize", "large"), ctx);
    expect(ctx.setSetting).toHaveBeenCalledWith("textSize", "large");
  });
});
