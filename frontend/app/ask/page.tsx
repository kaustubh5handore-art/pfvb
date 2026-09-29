"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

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

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Ask a question</h1>
      </header>

      <div className="vb-panel">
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
          {listening ? "● Listening… tap to stop" : "🎙 Tap to speak"}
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
            {answer.answer}
          </div>
        )}
      </div>
    </main>
  );
}
