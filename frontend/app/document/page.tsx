"use client";

import { useRef, useState } from "react";
import Link from "next/link";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { readDocument, DocumentResponse } from "@/lib/voicebridgeApi";

export default function DocumentPage() {
  const [language, setLanguage] = useState<Language>("hindi");
  const { speak, unlockSpeech } = useVoiceOutput(language);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [preview, setPreview] = useState<string | null>(null);
  const [guidance, setGuidance] = useState<DocumentResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFileChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    unlockSpeech();
    setPreview(URL.createObjectURL(file));
    setGuidance(null);
    setError(null);
    setLoading(true);
    readDocument(file, language)
      .then((res) => {
        setGuidance(res);
        speak(res.guidance, "normal");
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  };

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Photograph a document</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Take a photo of your Aadhaar, ration card, or job card. I&apos;ll tell you what it is
          and what to do next.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        <button type="button" className="vb-mic-button" onClick={() => fileInputRef.current?.click()}>
          📷 Take or choose a photo
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={onFileChosen}
        />

        {/* eslint-disable-next-line @next/next/no-img-element */}
        {preview && <img className="vb-photo-preview" src={preview} alt="Document you photographed" />}
        {loading && <p className="vb-hint">Reading the document…</p>}
        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}
        {guidance && (
          <div
            className={`vb-answer-box ${guidance.risk_flag !== "low" ? "vb-warn" : ""}`}
            aria-live="polite"
          >
            {guidance.guidance}
          </div>
        )}
      </div>
    </main>
  );
}
