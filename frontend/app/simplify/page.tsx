"use client";

import { useCallback, useState } from "react";
import Link from "next/link";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";

/**
 * /simplify — AI Simplifier for users with cognitive or learning
 * disabilities: paste dense government text, get the same information in
 * very simple language, plus a spoken read-out. The rewriting happens on
 * the backend (Gemini); the read-out uses the standard voice pipeline.
 */

const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";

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
      const response = await fetch(`${BACKEND_URL}/api/simplify`, {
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

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Simplify text</h1>
      </header>

      <div className="vb-panel">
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
          {loading ? "Simplifying…" : "✨ Simplify this text"}
        </button>

        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}

        {simple && (
          <div className="vb-answer-box" aria-live="polite">
            {simple}
            <div className="guide-step-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => speak(simple, "normal")}
              >
                🔊 Read this aloud
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
