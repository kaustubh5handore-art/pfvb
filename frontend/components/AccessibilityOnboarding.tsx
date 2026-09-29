"use client";

import { useState } from "react";

import AccessibilityPresets from "@/components/AccessibilityPresets";

/**
 * First-use accessibility onboarding — shown once on the landing page.
 * Asks "How would you like PFVB to help?" and applies preference
 * presets. Never asks about disabilities, never locks the user into a
 * category, and can be skipped or reopened from the Accessibility Center.
 */
export default function AccessibilityOnboarding() {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  // Rendered only on the client; the flag is checked lazily so the very
  // first visit shows it and later visits remember the dismissal.
  let alreadyDone = false;
  try {
    alreadyDone = window.localStorage.getItem("pathfinder_onboarding") === "done";
  } catch {
    alreadyDone = false;
  }
  if (alreadyDone) return null;

  return (
    <section className="onboarding" aria-labelledby="onboarding-title">
      <h2 id="onboarding-title" className="section-title">
        How would you like PFVB to help?
      </h2>
      <p className="vb-hint" style={{ marginTop: 0 }}>
        Choose what helps you — you can change everything later in the
        Accessibility Center.
      </p>
      <AccessibilityPresets />
      <button
        type="button"
        className="btn-secondary"
        style={{ marginTop: "0.75rem" }}
        onClick={() => {
          try {
            window.localStorage.setItem("pathfinder_onboarding", "done");
          } catch {
            /* ignore */
          }
          setDismissed(true);
        }}
      >
        Skip for now
      </button>
    </section>
  );
}
