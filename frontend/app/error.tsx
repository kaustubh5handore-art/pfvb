"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * Global error boundary — the audit's P1 finding. Uncaught render
 * exceptions land here instead of Next's default screen. Tells the user
 * WHAT happened and WHAT they can do next, in plain language.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface for platform logs (Railway/Vercel) — no user-facing details.
    console.error("PFVB page error:", error.message);
  }, [error]);

  return (
    <main>
      <div className="not-found-page" role="alert">
        <h1 style={{ fontSize: "2rem", margin: 0 }}>Something went wrong</h1>
        <p className="nf-sub" style={{ maxWidth: "34rem" }}>
          This page could not load. Your saved data is safe. You can try
          again, or go back to the home screen — everything else in PFVB
          still works.
        </p>
        <div className="cta-row" style={{ justifyContent: "center" }}>
          <button type="button" className="btn-primary" onClick={reset}>
            Try again
          </button>
          <Link href="/" className="btn-secondary">
            Go to home screen
          </Link>
        </div>
        {error.digest && (
          <p className="setting-hint">Reference: {error.digest}</p>
        )}
      </div>
    </main>
  );
}
