"use client";

import { useState } from "react";
import Link from "next/link";

import DoraChat from "@/components/dora/DoraChat";
import { guideFor } from "@/lib/dora/context";
import {
  AgentExpression,
  STATE_LABELS,
  STATE_DESCRIPTIONS,
  type AgentExpressionState,
} from "@/components/agent/AgentExpression";

/**
 * /dora — the dedicated Dora surface: chat + voice in one panel, plus
 * the Screen Guide card for orientation. The typed action registry
 * (lib/dora/actions.ts) is the only execution path.
 */
const ALL_EXPRESSIONS: AgentExpressionState[] = [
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

export default function DoraPage() {
  const guide = guideFor("/");
  const [previewState, setPreviewState] = useState<AgentExpressionState>("idle");

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Dora</h1>
      </header>

      <DoraChat />

      <section className="vb-panel" aria-labelledby="dora-expressions-title">
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: "0.75rem" }}>
          <AgentExpression state={previewState} size={56} variant="avatar" animated />
          <div>
            <h2 id="dora-expressions-title" className="section-title" style={{ fontSize: "1.25rem", margin: 0 }}>
              Dora&apos;s Visual Expressions
            </h2>
            <p className="vb-hint" style={{ margin: "0.25rem 0 0" }}>
              Visual demonstration: context-aware expressions and postures for accessibility companions.
            </p>
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "0.75rem" }} role="group" aria-label="Expression states demonstration">
          {ALL_EXPRESSIONS.map((st) => (
            <button
              key={st}
              type="button"
              className={`segment ${previewState === st ? "segment-on" : ""}`}
              onClick={() => setPreviewState(st)}
              aria-pressed={previewState === st}
              style={{ textTransform: "capitalize" }}
            >
              {st}
            </button>
          ))}
        </div>

        <div style={{ marginTop: "1rem", padding: "0.75rem 1rem", background: "var(--bg-secondary)", borderRadius: 12, border: "1px solid var(--border-soft)", display: "flex", alignItems: "center", gap: 12 }}>
          <AgentExpression state={previewState} size={40} animated />
          <div>
            <strong>{STATE_LABELS[previewState]}</strong>
            <p className="vb-hint" style={{ margin: 0 }}>{STATE_DESCRIPTIONS[previewState]}</p>
          </div>
        </div>
      </section>

      <section className="vb-panel" aria-labelledby="dora-guide-title">
        <h2 id="dora-guide-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          What can I say?
        </h2>
        <ul className="welcome-recommendations">
          <li>“I want to go to college.” → Journey</li>
          <li>“Help me file a complaint.” → Grievance</li>
          <li>“Read this.” → Document reader</li>
          <li>“Make the text bigger.” → Accessibility Center</li>
          <li>“What can you do?” → all PFVB tools</li>
        </ul>
        <p className="setting-hint">
          You can also ask any question about government services — Dora
          answers with PFVB&apos;s plain-language assistant and never invents
          capabilities it doesn&apos;t have.
        </p>
      </section>

      <section className="vb-panel" aria-labelledby="dora-screen-title">
        <h2 id="dora-screen-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          Screen guide
        </h2>
        <p className="vb-hint" style={{ marginTop: 0 }}>
          {`You are on the Dora screen. ${guide.purpose}`}
        </p>
        <ul className="welcome-recommendations">
          {guide.canSay.map((phrase) => (
            <li key={phrase}>Say “{phrase}”</li>
          ))}
        </ul>
      </section>
    </main>
  );
}
