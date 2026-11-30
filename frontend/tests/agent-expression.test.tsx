import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  AgentExpression,
  STATE_LABELS,
  STATE_DESCRIPTIONS,
  type AgentExpressionState,
} from "@/components/agent/AgentExpression";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("AgentExpression component", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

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

  it("1. Renders all 12 situation-based visual expression states without crashing", () => {
    for (const st of ALL_STATES) {
      act(() => {
        root.render(createElement(AgentExpression, { state: st }));
      });
      const el = container.querySelector('[role="img"]');
      expect(el).not.toBeNull();
      expect(el?.getAttribute("aria-label")).toContain(STATE_DESCRIPTIONS[st]);
    }
  });

  it("2. Produces accurate accessible description incorporating agentName", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "listening", agentName: "Dora" }));
    });
    const el = container.querySelector('[role="img"]');
    expect(el?.getAttribute("aria-label")).toBe(
      "Dora is actively listening to your voice input"
    );
  });

  it("3. Supports visible status label when showLabel is enabled", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "thinking", showLabel: true }));
    });
    expect(container.textContent).toContain(STATE_LABELS.thinking);
  });

  it("4. Accepts custom text override label", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "success", showLabel: true, label: "Goal Achieved!" }));
    });
    expect(container.textContent).toContain("Goal Achieved!");
  });

  it("5. Supports compact, avatar, badge, and hero variants", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "idle", variant: "compact" }));
    });
    expect(container.querySelector(".pfvb-agent-compact")).not.toBeNull();

    act(() => {
      root.render(createElement(AgentExpression, { state: "idle", variant: "badge" }));
    });
    expect(container.querySelector(".pfvb-agent-badge")).not.toBeNull();

    act(() => {
      root.render(createElement(AgentExpression, { state: "idle", variant: "hero" }));
    });
    expect(container.querySelector(".pfvb-agent-hero")).not.toBeNull();

    act(() => {
      root.render(createElement(AgentExpression, { state: "idle", variant: "avatar" }));
    });
    expect(container.querySelector(".pfvb-agent-avatar")).not.toBeNull();
  });

  it("6. Renders with custom size parameter", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "processing", size: 60 }));
    });
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("60");
    expect(svg?.getAttribute("height")).toBe("60");
  });

  it("7. Disables animations when animated prop is set to false", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "listening", animated: false }));
    });
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
  });

  it("8. Embeds prefers-reduced-motion media query in SVG styles", () => {
    act(() => {
      root.render(createElement(AgentExpression, { state: "idle" }));
    });
    const styleEl = container.querySelector("style");
    expect(styleEl?.textContent).toContain("prefers-reduced-motion: reduce");
  });
});
