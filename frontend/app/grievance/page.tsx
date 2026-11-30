"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";
import {
  ensureSessionCredentials,
  fileGrievance,
  getGrievanceHistory,
  SessionCredentials,
  GrievanceHistoryItem,
  GrievanceResponse,
} from "@/lib/voicebridgeApi";

export default function GrievancePage() {
  const [language, setLanguage] = useState<Language>("hindi");
  const { transcript, listening, error, start, stop, supported } = useSpeechInput(
    LANG_TO_LOCALE[language]
  );

  const [result, setResult] = useState<GrievanceResponse | null>(null);
  const [history, setHistory] = useState<GrievanceHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // Phase B: the server-issued session credential (id + secret) must be
  // established before any grievance operation. It is held in state only —
  // never logged, never placed in URLs.
  const [credentials, setCredentials] = useState<SessionCredentials | null>(null);

  useEffect(() => {
    ensureSessionCredentials()
      .then(setCredentials)
      .catch(() =>
        setApiError(
          "Your complaints stay private, protected by a security key PFVB creates for this device. We couldn't set that up just now — refresh the page to try again."
        )
      );
  }, []);

  const loadHistory = (creds: SessionCredentials | null = credentials) => {
    if (!creds) return;
    getGrievanceHistory(creds).then(setHistory).catch(() => {});
  };

  useEffect(() => {
    loadHistory(credentials);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [credentials]);

  useEffect(() => {
    if (!transcript) return;
    if (!credentials) {
      setApiError("Session is still being established — please try again in a moment.");
      return;
    }
    setLoading(true);
    setApiError(null);
    fileGrievance(transcript, language, credentials)
      .then((res) => {
        setResult(res);
        loadHistory(credentials);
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
        <h1 className="navigate-title">Speak a complaint</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Tell me your problem in your own words. I&apos;ll turn it into a formal complaint and
          save it here.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        <button
          type="button"
          className={`vb-mic-button ${listening ? "vb-mic-recording" : ""}`}
          disabled={!supported}
          onClick={listening ? stop : start}
        >
          {listening ? (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="stop" size={18} style={{ marginRight: 8 }} /> Listening… tap to stop
            </span>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="mic" size={18} style={{ marginRight: 8 }} /> Tap to speak your complaint
            </span>
          )}
        </button>
        {error && <p className="vb-hint">{error}</p>}
        {transcript && <div className="vb-transcript">“{transcript}”</div>}
        {loading && <p className="vb-hint">Preparing your complaint…</p>}
        {apiError && <div className="vb-answer-box vb-warn" role="alert">{apiError}</div>}

        {result && (
          <div aria-live="polite">
            <div className="vb-field">
              <label>Department</label>
              <div className="vb-field-value">{result.ministry_or_department}</div>
            </div>
            <div className="vb-field">
              <label>Subject</label>
              <div className="vb-field-value">{result.subject}</div>
            </div>
            <div className="vb-field">
              <label>Urgency</label>
              <div className="vb-field-value">{result.urgency}</div>
            </div>
            <div className="vb-field">
              <label>Formal complaint text</label>
              <div className="vb-field-value">{result.formal_complaint_text}</div>
            </div>
            {result.missing_information.length > 0 && (
              <div className="vb-missing-list">
                Before submitting, please also tell me: {result.missing_information.join("; ")}
              </div>
            )}
            <button type="button" className="btn-secondary" style={{ marginTop: 12 }}>
              Copy for CPGRAMS submission
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn-secondary"
          style={{ marginTop: 16, width: "100%" }}
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? "Hide past complaints" : `Show past complaints (${history.length})`}
        </button>
        {showHistory && (
          <div style={{ marginTop: 14 }}>
            {history.length === 0 && <p className="vb-hint">No past complaints saved yet on this device.</p>}
            {history.map((item) => (
              <div key={item.id} className="vb-field">
                <label>
                  {new Date(item.created_at).toLocaleDateString()} — {item.subject}
                </label>
                <div className="vb-field-value">{item.formal_complaint_text}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
