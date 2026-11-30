"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression, type AgentExpressionState } from "@/components/agent/AgentExpression";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";
import { askQuestion, AskResponse } from "@/lib/voicebridgeApi";

export default function AskPage() {
  const [language, setLanguage] = useState<Language>("hindi");
  const { transcript, listening, error, start, stop, supported } = useSpeechInput(
    LANG_TO_LOCALE[language]
  );
  const { speak, unlockSpeech } = useVoiceOutput(language);

  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    if (!transcript) return;
    setLoading(true);
    setApiError(null);
    askQuestion(transcript, language)
      .then((res) => {
        setAnswer(res);
        speak(res.answer, "normal");
      })
      .catch((err: Error) => setApiError(err.message))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcript]);

  const askExpressionState: AgentExpressionState =
    apiError || error
      ? "error"
      : listening
        ? "listening"
        : loading
          ? "thinking"
          : answer
            ? "explaining"
            : "idle";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Ask a question</h1>
      </header>

      <div className="vb-panel">
        <div style={{ display: "flex", justifyContent: "center", margin: "0.5rem 0 1rem" }}>
          <AgentExpression state={askExpressionState} size={52} animated />
        </div>
        <p className="vb-hint">
          Press the button and speak your question about a government process out loud.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        <button
          type="button"
          className={`vb-mic-button ${listening ? "vb-mic-recording" : ""}`}
          disabled={!supported}
          onClick={() => {
            unlockSpeech();
            listening ? stop() : start();
          }}
        >
          {listening ? (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="stop" size={18} style={{ marginRight: 8 }} /> Listening… tap to stop
            </span>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="mic" size={18} style={{ marginRight: 8 }} /> Tap to speak
            </span>
          )}
        </button>
        {!supported && <p className="vb-hint">Voice input needs Chrome or Edge on this device.</p>}
        {error && <p className="vb-hint">{error}</p>}
        {transcript && <div className="vb-transcript">“{transcript}”</div>}
        {loading && <p className="vb-hint">Thinking…</p>}
        {apiError && <div className="vb-answer-box vb-warn" role="alert">{apiError}</div>}
        {answer && (
          <div
            className={`vb-answer-box ${answer.risk_flag !== "low" ? "vb-warn" : ""}`}
            aria-live="polite"
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <AgentExpression state={answer.risk_flag !== "low" ? "warning" : "explaining"} size={32} animated={false} style={{ marginTop: 2 }} />
              <div style={{ flex: 1 }}>{answer.answer}</div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
