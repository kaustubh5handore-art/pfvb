"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression, type AgentExpressionState } from "@/components/agent/AgentExpression";

import { getBackendUrl } from "@/lib/backendUrl";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";

/**
 * /simplify — AI Simplifier for users with cognitive or learning
 * disabilities: paste dense government text, get the same information in
 * very simple language, plus a spoken read-out. The rewriting happens on
 * the backend (Gemini); the read-out uses the standard voice pipeline.
 */


export default function SimplifyPage() {
  const [language, setLanguage] = useState<Language>("english");
  const [text, setText] = useState("");
  const [simple, setSimple] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { speak } = useVoiceOutput(language);

  const simplify = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSimple(null);
    try {
      const locale = LANG_TO_LOCALE[language];
      const response = await fetch(`${getBackendUrl()}/api/simplify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, language: locale.split("-")[0] }),
        signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.detail ?? `Backend error ${response.status}`);
      }
      const data = (await response.json()) as { simple: string };
      setSimple(data.simple);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [text, language]);

  const simplifyExpressionState: AgentExpressionState = error
    ? "error"
    : loading
      ? "processing"
      : simple
        ? "success"
        : "idle";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Simplify text</h1>
      </header>

      <div className="vb-panel">
        <div style={{ display: "flex", justifyContent: "center", margin: "0.5rem 0 1rem" }}>
          <AgentExpression state={simplifyExpressionState} size={52} animated />
        </div>
        <p className="vb-hint">
          For users with cognitive or learning disabilities: paste a difficult
          government letter, notice, or webpage text. PFVB rewrites it in very
          simple words — keeping every fact — and can read it aloud. Copy text
          from any webpage or app first.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        <textarea
          className="vb-transcript"
          style={{ width: "100%", minHeight: "120px", resize: "vertical" }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste the difficult text here (up to 5000 characters)…"
          maxLength={5000}
          aria-label="Text to simplify"
        />
        <p className="vb-hint">{text.length}/5000 characters</p>

        <button
          type="button"
          className="btn-primary"
          onClick={simplify}
          disabled={loading || text.trim().length < 10}
        >
          {loading ? (
            "Simplifying…"
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="sparkles" size={18} style={{ marginRight: 8 }} /> Simplify this text
            </span>
          )}
        </button>

        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}

        {simple && (
          <div className="vb-answer-box" aria-live="polite">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: "0.5rem" }}>
              <AgentExpression state="success" size={28} animated={false} style={{ marginTop: 2 }} />
              <div style={{ flex: 1 }}>{simple}</div>
            </div>
            <div className="guide-step-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => speak(simple, "normal")}
              >
                <BwIcon name="volume" size={16} style={{ marginRight: 6 }} /> Read this aloud
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
