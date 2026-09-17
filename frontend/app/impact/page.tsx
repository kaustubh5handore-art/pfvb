"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

import { getStats, ImpactStats } from "@/lib/api";

const DANGER_COLORS: Record<string, string> = {
  critical: "var(--critical)",
  warning: "var(--warning)",
  normal: "var(--normal)",
  clear: "var(--clear)",
};

function StatIcon({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="impact-icon">
      <path d={path} />
    </svg>
  );
}

const ICONS = {
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  speech: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 6v6l4 2",
};

function Bars({
  entries,
  colors,
}: {
  entries: [string, number][];
  colors: Record<string, string>;
}) {
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return (
    <ul className="bar-list">
      {entries.map(([key, count]) => (
        <li key={key} className="bar-row">
          <span className="bar-label">{key}</span>
          <span className="bar-track" aria-hidden="true">
            <span
              className="bar-fill"
              style={{
                width: `${Math.round((count / max) * 100)}%`,
                background: colors[key] ?? "var(--accent)",
              }}
            />
          </span>
          <span className="bar-value">{count}</span>
        </li>
      ))}
    </ul>
  );
}

export default function ImpactPage() {
  const [stats, setStats] = useState<ImpactStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    getStats()
      .then((data) => {
        setStats(data);
        setError(null);
      })
      .catch(() => setError("Could not load statistics. The backend may be offline."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const dangerEntries = stats ? Object.entries(stats.by_danger_level) : [];
  const languageEntries = stats ? Object.entries(stats.by_language) : [];

  return (
    <main className="impact-page">
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Impact</h1>
        <button
          type="button"
          className="btn-secondary btn-refresh"
          onClick={load}
          aria-label="Refresh statistics"
        >
          ↻ Refresh
        </button>
      </header>

      {error && (
        <div className="error-box" role="alert">
          <p>{error}</p>
        </div>
      )}

      {loading && !stats && !error && (
        <div className="stats-grid" aria-label="Loading statistics">
          <div className="stat-card skeleton" />
          <div className="stat-card skeleton" />
          <div className="stat-card skeleton" />
        </div>
      )}

      {stats && (
        <>
          <section className="stats-grid" aria-label="Usage summary">
            <article className="stat-card">
              <StatIcon path={ICONS.users} />
              <span className="stat-value">{stats.total_sessions}</span>
              <span className="stat-label">Sessions started</span>
            </article>
            <article className="stat-card">
              <StatIcon path={ICONS.speech} />
              <span className="stat-value">{stats.total_events}</span>
              <span className="stat-label">Navigation cues spoken</span>
            </article>
            <article className="stat-card">
              <StatIcon path={ICONS.clock} />
              <span className="stat-value">{stats.avg_response_ms} ms</span>
              <span className="stat-label">Average response time</span>
            </article>
          </section>

          <section className="breakdowns" aria-label="Breakdown by danger level and language">
            <article className="stat-card">
              <h2>By danger level</h2>
              {dangerEntries.length === 0 ? (
                <p className="stat-label">No events recorded yet.</p>
              ) : (
                <Bars entries={dangerEntries} colors={DANGER_COLORS} />
              )}
            </article>
            <article className="stat-card">
              <h2>By language</h2>
              {languageEntries.length === 0 ? (
                <p className="stat-label">No events recorded yet.</p>
              ) : (
                <Bars entries={languageEntries} colors={{}} />
              )}
            </article>
          </section>

          <section className="impact-note" aria-label="Data source note">
            <p>
              {stats.available
                ? "Live data from Supabase session logs. No personal data or camera frames are stored."
                : "Backend analytics unavailable — showing placeholder values. Real usage numbers appear once Supabase is connected."}
            </p>
          </section>
        </>
      )}
    </main>
  );
}
