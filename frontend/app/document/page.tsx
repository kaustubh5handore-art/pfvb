"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression } from "@/components/agent/AgentExpression";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { documentErrorMessage, readDocument, DocumentResponse } from "@/lib/voicebridgeApi";
import { documentResultKind } from "@/lib/dora/confidence";

// P1: low-confidence readings show an honest retake hint (localized ×4).
const RETAKE_HINT: Record<Language, string> = {
  hindi: "फोटो साफ़ नहीं आई — पूरा दस्तावेज़ फ्रेम में रखकर दोबारा लें।",
  marathi: "फोटो स्पष्ट आली नाही — संपूर्ण दस्तऐवज फ्रेममध्ये ठेवून पुन्हा घ्या.",
  tamil: "படம் தெளிவாக இல்லை — முழு ஆவணமும் பிரேமில் இருக்குமாறு மீண்டும் எடுக்கவும்.",
  english: "The photo wasn't clear enough — retake it with the whole document in frame.",
};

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
        // P1 confidence contract: low → the guidance IS the honest retake
        // request; speak it with a warning tone (never as a confident read).
        const retake = documentResultKind(res.confidence ?? "medium") === "retake";
        speak(res.guidance, retake ? "warning" : "normal");
      })
      .catch((err: unknown) => setError(documentErrorMessage(err, navigator.onLine)))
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
          <BwIcon name="camera" size={20} style={{ marginRight: 8 }} /> Take or choose a photo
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
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <AgentExpression
                state={documentResultKind(guidance.confidence ?? "medium") === "retake" ? "warning" : "explaining"}
                size={32}
                animated={false}
                style={{ marginTop: 2 }}
              />
              <div style={{ flex: 1 }}>
                {guidance.guidance}
            {documentResultKind(guidance.confidence ?? "medium") === "retake" && (
              <p className="vb-hint">{RETAKE_HINT[language]}</p>
            )}
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
