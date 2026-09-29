"use client";

import Link from "next/link";

import DoraChat from "@/components/dora/DoraChat";
import { guideFor } from "@/lib/dora/context";

/**
 * /dora — the dedicated Dora surface: chat + voice in one panel, plus
 * the Screen Guide card for orientation. The typed action registry
 * (lib/dora/actions.ts) is the only execution path.
 */
export default function DoraPage() {
  const guide = guideFor("/");

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Dora</h1>
      </header>

      <DoraChat />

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
