"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression, type AgentExpressionState } from "@/components/agent/AgentExpression";
import { useRouter } from "next/navigation";

import { ACCESS_MENU } from "@/lib/accessMenu";
import { vibrate, vibrateCount, HAPTIC_LEGEND } from "@/lib/haptics";
import { useAccessAssistant } from "@/hooks/useAccessAssistant";
import { verifyFace } from "@/lib/verifyApi";

/**
 * /access — Access Mode: the front door designed for blind users first.
 *
 * Voice path (blind): verify face (owner gate) → tap the giant button →
 * the assistant speaks the menu → say a destination → it routes you.
 * Visual path (Deaf / low vision): the same menu as huge, labelled buttons.
 * Haptic path (DeafBlind): counted vibration pulses identify menu items,
 * distinct patterns confirm actions and danger.
 *
 * Owner gate: voice control only unlocks after the enrolled owner's face
 * is verified (demo-grade Gemini comparison; enrollment photo stays in
 * this browser). Visual buttons always work — the app is never locked.
 */

const OWNER_KEY = "pfvb_owner_face"; // dataURL of the enrollment photo
const SESSION_KEY = "pfvb_owner_verified_at";

function ownerPhoto(): string | null {
  try {
    return window.localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function sessionVerified(): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(SESSION_KEY) ?? 0);
    return Date.now() - at < 30 * 60 * 1000; // 30-minute session
  } catch {
    return false;
  }
}

export default function AccessPage() {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [language, setLanguage] = useState<"hindi" | "english">("hindi");
  const [enrolled, setEnrolled] = useState(false);
  const [verified, setVerified] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [lastHeard, setLastHeardLocal] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraMode, setCameraMode] = useState<"off" | "enroll" | "verify">("off");

  useEffect(() => {
    setMounted(true);
    setEnrolled(!!ownerPhoto());
    setVerified(sessionVerified());
  }, []);

  useEffect(() => () => stopCamera(), []);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraMode("off");
  }

  const openCamera = useCallback(async (mode: "enroll" | "verify") => {
    setStatus(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" }, // front camera — it's the owner's face
      });
      streamRef.current = stream;
      setCameraMode(mode);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 50);
    } catch {
      setStatus("Camera could not be opened. Allow camera access and try again.");
    }
  }, []);

  const capture = useCallback(
    async (mode: "enroll" | "verify") => {
      const video = videoRef.current;
      if (!video || !video.videoWidth) return;
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = Math.round((480 * video.videoHeight) / video.videoWidth);
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
      stopCamera();

      if (mode === "enroll") {
        window.localStorage.setItem(OWNER_KEY, dataUrl);
        setEnrolled(true);
        vibrate("confirm");
        setStatus("Owner face saved in this browser. You can now verify to unlock voice control.");
        return;
      }

      // Verify against the stored enrollment photo.
      const stored = ownerPhoto();
      if (!stored) {
        setStatus("No owner enrolled yet — enroll first.");
        return;
      }
      setBusy(true);
      setStatus("Checking your face…");
      try {
        const result = await verifyFace(stored, dataUrl);
        if (result.same_person) {
          window.sessionStorage.setItem(SESSION_KEY, String(Date.now()));
          setVerified(true);
          vibrate("confirm");
          setStatus(`Verified (${result.confidence}). Voice control unlocked.`);
        } else {
          vibrate("warning");
          setStatus(`Not recognised (${result.note}). Try again in good light.`);
        }
      } catch (err) {
        setStatus((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const {
    listening,
    supported: sttSupported,
    lastHeard: heard,
    lastMatch,
    announceMenu,
  } = useAccessAssistant(language, voiceOn && verified);

  useEffect(() => setLastHeardLocal(heard), [heard]);

  const openItem = useCallback(
    (index: number) => {
      const item = ACCESS_MENU[index];
      vibrateCount(index + 1);
      vibrate("confirm");
      router.push(item.route);
    },
    [router]
  );

  const assistantExpressionState: AgentExpressionState =
    !mounted || !sttSupported
      ? "error"
      : !verified
        ? "privacy"
        : voiceOn && listening
          ? "listening"
          : voiceOn
            ? "speaking"
            : "idle";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Access Mode</h1>
        <span className={`status-pill ${voiceOn && listening ? "pill-live" : "pill-paused"}`} role="status">
          <span className="pill-dot" aria-hidden="true" />
          {voiceOn && listening ? "Listening" : voiceOn ? "Speaking" : "Off"}
        </span>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          The front door for blind users: the app <strong>speaks the menu</strong>,
          you <strong>say</strong> where to go. Deaf users see the same menu as big
          buttons below. DeafBlind users feel it — counted vibration pulses identify
          each item, distinct patterns confirm actions and danger.
        </p>

        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
          <button type="button" className={`segment ${language === "hindi" ? "segment-on" : ""}`} onClick={() => setLanguage("hindi")}>
            हिन्दी
          </button>
          <button type="button" className={`segment ${language === "english" ? "segment-on" : ""}`} onClick={() => setLanguage("english")}>
            English
          </button>
        </div>

        {/* ---- Owner gate ---- */}
        <section aria-label="Owner verification" className="guide-screen-section">
          <h3>Owner unlock (voice control)</h3>
          <p className="vb-hint">
            Voice commands obey only the enrolled owner. The face photo stays in
            this browser; verification compares it with a fresh camera frame.
            Demo-grade — the visual menu below always works for everyone.
          </p>

          {cameraMode === "off" && (
            <div className="guide-step-actions">
              {!mounted || !enrolled ? (
                <button type="button" className="btn-primary" onClick={() => openCamera("enroll")}>
                  <BwIcon name="camera" size={16} style={{ marginRight: 6 }} /> Enroll my face (once)
                </button>
              ) : !verified ? (
                <button type="button" className="btn-primary" onClick={() => openCamera("verify")}>
                  <BwIcon name="unlock" size={16} style={{ marginRight: 6 }} /> Verify my face to unlock voice
                </button>
              ) : (
                <span className="vb-hint"><BwIcon name="check" size={16} style={{ marginRight: 6 }} /> Owner verified this session.</span>
              )}
              {mounted && enrolled && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    window.localStorage.removeItem(OWNER_KEY);
                    window.sessionStorage.removeItem(SESSION_KEY);
                    setEnrolled(false);
                    setVerified(false);
                    setVoiceOn(false);
                    setStatus("Owner removed. Voice control is locked.");
                  }}
                >
                  Remove owner
                </button>
              )}
            </div>
          )}

          {cameraMode !== "off" && (
            <div className="guide-camera">
              <video ref={videoRef} playsInline muted className="guide-camera-video access-camera" />
              <div className="guide-step-actions">
                <button type="button" className="btn-primary" disabled={busy} onClick={() => capture(cameraMode)}>
                  {cameraMode === "enroll" ? "Save this as my face" : "Check my face"}
                </button>
                <button type="button" className="btn-secondary" onClick={stopCamera}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {status && <p className="vb-hint" role="status">{status}</p>}
        </section>

        {/* ---- Voice assistant ---- */}
        <section aria-label="Voice assistant" className="guide-screen-section">
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: "0.5rem" }}>
            <AgentExpression state={assistantExpressionState} size={36} animated />
            <h3 style={{ margin: 0 }}>Voice assistant</h3>
          </div>
          <button
            type="button"
            className="access-start"
            disabled={!mounted || !verified || !sttSupported}
            onClick={() => {
              vibrate("menuTick");
              setVoiceOn((v) => !v);
            }}
          >
            {voiceOn ? (
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                <BwIcon name="stop" size={20} style={{ marginRight: 8 }} /> Stop assistant
              </span>
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                <BwIcon name="volume" size={20} style={{ marginRight: 8 }} /> Start assistant
              </span>
            )}
          </button>
          {(!mounted || !verified) && (
            <p className="vb-hint">Verify your face above to enable voice control.</p>
          )}
          {mounted && !sttSupported && (
            <p className="vb-hint">Voice input needs Chrome or Edge. The buttons below work everywhere.</p>
          )}
          {voiceOn && (
            <>
              <p className="vb-hint" aria-live="polite">
                {listening ? (
                  <span>
                    <BwIcon name="mic" size={14} style={{ marginRight: 6 }} />
                    Listening — say a destination, &quot;repeat&quot;, or &quot;stop&quot;.
                  </span>
                ) : (
                  "Speaking…"
                )}
                {lastMatch ? ` Last match: ${lastMatch}.` : ""}
              </p>
              <p className="vb-hint hud-meta" style={{ fontSize: "0.8em", opacity: 0.7 }}>
                Raw transcript: &quot;{lastHeard || "—"}&quot;
              </p>
              <button type="button" className="btn-secondary" onClick={announceMenu}>
                <BwIcon name="repeat" size={16} style={{ marginRight: 6 }} /> Say the menu again
              </button>
            </>
          )}
        </section>

        {/* ---- Visual + haptic menu ---- */}
        <section aria-label="Feature menu" className="guide-screen-section">
          <h3>Menu</h3>
          <p className="vb-hint">
            Tap to open. Each item pulses its number (1–10) so DeafBlind users
            can feel which is which.
          </p>
          <div className="access-menu-grid">
            {ACCESS_MENU.map((item, i) => (
              <button
                key={item.route}
                type="button"
                className="access-menu-btn"
                onClick={() => openItem(i)}
                aria-label={`${i + 1}. ${item.label}. ${item.spoken}`}
              >
                <span className="access-menu-num" aria-hidden="true">{i + 1}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* ---- Vibration legend ---- */}
        <section aria-label="Vibration language" className="guide-screen-section">
          <h3>Vibration language</h3>
          <ul className="guide-steps">
            {HAPTIC_LEGEND.map((h) => (
              <li key={h.pattern} className="guide-step">
                <span className="guide-step-number" aria-hidden="true"><BwIcon name="vibrate" size={18} /></span>
                <div>
                  <h3 style={{ textTransform: "capitalize" }}>{h.pattern}</h3>
                  <p>{h.meaning}</p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  style={{ minHeight: 44 }}
                  onClick={() => vibrate(h.pattern)}
                >
                  Feel it
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
