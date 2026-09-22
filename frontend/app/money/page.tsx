"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import { identifyCurrency, CurrencyResult } from "@/lib/identifyApi";

/**
 * /money — Currency Reader for blind and low-vision users.
 * Photograph an Indian banknote; Gemini identifies the denomination and the
 * answer is spoken aloud. Mirrors the Document Reader flow but with a
 * currency-specific prompt on the backend (it refuses to guess when the
 * note is unclear — a wrong "Rs 500" is worse than "try again").
 */

export default function MoneyPage() {
  const [language, setLanguage] = useState<Language>("hindi");
  const { speak, unlockSpeech } = useVoiceOutput(language);

  const [result, setResult] = useState<CurrencyResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraOn, setCameraOn] = useState(false);

  useEffect(() => () => stopCamera(), []);

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOn(false);
  }

  const identify = useCallback(
    async (blob: Blob, previewUrl: string) => {
      unlockSpeech();
      setLoading(true);
      setError(null);
      setResult(null);
      setPreview(previewUrl);
      try {
        const res = await identifyCurrency(blob, language);
        setResult(res);
        speak(res.spoken, res.denomination.startsWith("NOT_A_NOTE") || res.denomination === "UNCLEAR" ? "warning" : "normal");
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [language, speak, unlockSpeech]
  );

  const onFilePicked = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      await identify(file, URL.createObjectURL(file));
    },
    [identify]
  );

  const startCamera = useCallback(async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setCameraOn(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 50);
    } catch {
      setError("Camera could not be opened. Allow camera access, or upload a photo instead.");
    }
  }, []);

  const capture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob((b) => r(b), "image/jpeg", 0.85)
    );
    stopCamera();
    if (blob) await identify(blob, canvas.toDataURL("image/jpeg", 0.3));
  }, [identify]);

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Currency reader</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          For blind and low-vision users: photograph an Indian banknote and
          PFVB speaks the denomination. Hold the note flat, fill the frame,
          good light. If PFVB cannot read it clearly it will say so instead of
          guessing.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        {!cameraOn && (
          <div className="guide-step-actions">
            <button type="button" className="btn-primary" onClick={startCamera}>
              📷 Take a photo of the note
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              🖼 Upload a photo
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg"
              style={{ display: "none" }}
              aria-label="Upload a photo of the banknote"
              onChange={(e) => void onFilePicked(e.target.files?.[0])}
            />
          </div>
        )}

        {cameraOn && (
          <div className="guide-camera">
            <video ref={videoRef} playsInline muted className="guide-camera-video" />
            <div className="guide-step-actions">
              <button type="button" className="btn-primary" onClick={capture}>
                Identify this note
              </button>
              <button type="button" className="btn-secondary" onClick={stopCamera}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {preview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="Photo you took of the banknote" className="vb-photo-preview" />
        )}

        {loading && <p className="vb-hint" role="status">Reading the note…</p>}
        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}

        {result && (
          <div
            className={`vb-answer-box ${
              result.denomination === "NOT_A_NOTE" || result.denomination === "UNCLEAR"
                ? "vb-warn"
                : ""
            }`}
            aria-live="assertive"
          >
            <strong>{result.denomination}</strong>
            <p>{result.spoken}</p>
            <p className="vb-hint">confidence: {result.confidence}</p>
          </div>
        )}
      </div>
    </main>
  );
}
