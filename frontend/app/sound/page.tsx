"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import { useSoundAlert, SoundKind } from "@/hooks/useSoundAlert";

/**
 * /sound — Sound Alerts for Deaf and hard-of-hearing users.
 * The mic is analysed locally (no AI, no cloud): loud or sustained sounds
 * become a big visual banner + vibration. Honest scope: it cannot name the
 * sound — only "a loud sound happened, check your surroundings".
 */

interface ActiveAlert {
  kind: SoundKind;
  intensity: number;
  at: number;
}

const VIBRATION_PATTERNS: Record<SoundKind, number | number[]> = {
  burst: [80, 60, 80],
  sustained: [200, 80, 200, 80, 200],
};

export default function SoundPage() {
  const [running, setRunning] = useState(false);
  const [sensitivity, setSensitivity] = useState(1.0);
  const [alert, setAlert] = useState<ActiveAlert | null>(null);
  const alertCountRef = useRef(0);
  const [alertCount, setAlertCount] = useState(0);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleAlert = useCallback((kind: SoundKind, intensity: number) => {
    alertCountRef.current += 1;
    setAlertCount(alertCountRef.current);
    setAlert({ kind, intensity, at: Date.now() });
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate(VIBRATION_PATTERNS[kind]);
    }
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => setAlert(null), 3000);
  }, []);

  const { level, listening, micError } = useSoundAlert({
    enabled: running,
    onAlert: handleAlert,
    sensitivity,
  });

  const toggle = useCallback(() => {
    setRunning((r) => !r);
    setAlert(null);
  }, []);

  // Meter fill is exponential-ish so small real sounds are visible: raw RMS
  // of normal speech/TV sits around 0.01-0.1.
  const meterPct = Math.min(100, Math.round(Math.pow(level * 6, 0.7) * 100));
  const alertCopy =
    alert?.kind === "sustained"
      ? "Continuous loud sound — check your surroundings"
      : "Loud sound detected — check your surroundings";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Sound alerts</h1>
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
          For Deaf and hard-of-hearing users: the microphone watches for loud
          or sustained sounds near you and turns them into a big visual banner
          and vibration. It runs entirely on your device — no audio is recorded
          or sent anywhere. It cannot name the sound — only tell you that
          something loud happened.
        </p>

        {micError && (
          <div className="vb-answer-box vb-warn" role="alert">
            {micError}
          </div>
        )}

        <button
          type="button"
          className={`vb-mic-button ${running ? "vb-mic-recording" : ""}`}
          onClick={toggle}
        >
          {running ? (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="stop" size={18} style={{ marginRight: 8 }} /> Stop sound watch
            </span>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              <BwIcon name="mic" size={18} style={{ marginRight: 8 }} /> Start sound watch
            </span>
          )}
        </button>

        {listening && (
          <>
            <div className="sound-meter" aria-hidden="true">
              <div className="sound-meter-fill" style={{ width: `${meterPct}%` }} />
            </div>
            <p className="vb-hint">
              Live mic level — the alert fires when the bar jumps well above the
              room&apos;s normal background.
            </p>

            <div className="setting-row setting-col">
              <label htmlFor="sensitivity">
                Sensitivity (higher = alert on quieter sounds)
              </label>
              <input
                id="sensitivity"
                type="range"
                min="0.7"
                max="2.5"
                step="0.1"
                value={sensitivity}
                onChange={(e) => setSensitivity(Number(e.target.value))}
              />
            </div>
          </>
        )}

        <div aria-live="assertive">
          {alert && (
            <div
              className={`alert-banner ${
                alert.kind === "sustained" ? "alert-critical" : "alert-warning"
              }`}
            >
              <span className="alert-level">
                {alert.kind === "sustained" ? "Sustained sound" : "Sharp sound"}
              </span>
              <p className="alert-text">{alertCopy}</p>
            </div>
          )}
        </div>

        {alertCount > 0 && (
          <p className="vb-hint">{alertCount} sound alert(s) this session.</p>
        )}

        <p className="vb-hint">
          Try it: clap once (sharp burst), or play a phone alarm for a few
          seconds (sustained). Tip: a smartwatch or phone on vibrate in your
          pocket pairs well with this page.
        </p>
      </div>
    </main>
  );
}
