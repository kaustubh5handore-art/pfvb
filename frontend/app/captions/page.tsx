"use client";

import { useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useLiveCaptions } from "@/hooks/useLiveCaptions";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";

/**
 * /captions — Live Captions for Deaf and hard-of-hearing users.
 * Real-time speech-to-text on the device's mic; interim text appears while
 * the person is still speaking, finalised lines scroll up like a caption
 * track. Large, high-contrast text; nothing leaves the browser (Chrome's
 * speech service processes it, same as every speech feature).
 */

export default function CaptionsPage() {
  const [language, setLanguage] = useState<Language>("english");
  const [running, setRunning] = useState(false);
  const [fontSize, setFontSize] = useState<"normal" | "large" | "xl">("large");

  const { finalLines, interim, listening, micError, clear } = useLiveCaptions({
    enabled: running,
    language: LANG_TO_LOCALE[language],
  });

  const captionClass =
    fontSize === "xl" ? "caption-line caption-xl" : fontSize === "large" ? "caption-line caption-large" : "caption-line";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Live captions</h1>
        <span
          className={`status-pill ${listening ? "pill-live" : "pill-paused"}`}
          role="status"
        >
          <span className="pill-dot" aria-hidden="true" />
          {listening ? "Listening" : "Off"}
        </span>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          For Deaf and hard-of-hearing users: point your phone or laptop mic at
          the conversation and read it live. Words appear while the person is
          still speaking. Works best in Chrome/Edge, in a quiet room, one
          speaker at a time.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        {micError && (
          <div className="vb-answer-box vb-warn" role="alert">
            {micError}
          </div>
        )}

        <button
          type="button"
          className={`vb-mic-button ${running ? "vb-mic-recording" : ""}`}
          onClick={() => {
            setRunning((r) => !r);
          }}
        >
          {running ? (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="stop" size={18} style={{ marginRight: 8 }} /> Stop captions
            </span>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="mic" size={18} style={{ marginRight: 8 }} /> Start captions
            </span>
          )}
        </button>

        {running && (
          <div className="setting-row setting-col">
            <label>Text size</label>
            <div className="segmented" role="group" aria-label="Caption text size">
              {(["normal", "large", "xl"] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className={`segment ${fontSize === size ? "segment-on" : ""}`}
                  onClick={() => setFontSize(size)}
                  aria-pressed={fontSize === size}
                >
                  {size === "normal" ? "A" : size === "large" ? "A+" : "A++"}
                </button>
              ))}
            </div>
          </div>
        )}

        {running && (
          <div className="caption-box" aria-live="polite" aria-label="Live captions">
            {finalLines.map((line, i) => (
              <p key={i} className={captionClass}>
                {line}
              </p>
            ))}
            {interim && (
              <p className={`${captionClass} caption-interim`}>{interim}…</p>
            )}
            {!finalLines.length && !interim && (
              <p className="vb-hint">Waiting for speech…</p>
            )}
          </div>
        )}

        {running && finalLines.length > 0 && (
          <button type="button" className="btn-secondary" onClick={clear}>
            Clear captions
          </button>
        )}
      </div>
    </main>
  );
}
