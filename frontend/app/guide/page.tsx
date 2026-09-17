"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import LanguagePicker, { Language } from "@/components/LanguagePicker";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import {
  listGuideServices,
  getGuideService,
  analyzePortalScreen,
  GuideServiceSummary,
  GuideServiceDetail,
  ScreenAnalysis,
} from "@/lib/guideApi";

const PROGRESS_KEY = "pfvb_guide_progress";

/** Per-service progress: last confirmed step number, persisted locally. */
function loadProgress(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(window.localStorage.getItem(PROGRESS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function saveProgress(serviceId: string, step: number) {
  const all = loadProgress();
  all[serviceId] = step;
  window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
}

/** File/Blob → base64 (no prefix) for the /api/guide/screen JSON body. */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the image file."));
    reader.readAsDataURL(blob);
  });
}

export default function GuidePage() {
  const [language, setLanguage] = useState<Language>("hindi");
  const { speak, unlockSpeech } = useVoiceOutput(language);

  const [services, setServices] = useState<GuideServiceSummary[] | null>(null);
  const [service, setService] = useState<GuideServiceDetail | null>(null);
  const [servicesError, setServicesError] = useState<string | null>(null);

  const [progress, setProgress] = useState<Record<string, number>>({});
  const [analysis, setAnalysis] = useState<ScreenAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [confirmingSensitive, setConfirmingSensitive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const currentStep = service ? progress[service.id] ?? 1 : 1;

  useEffect(() => {
    setProgress(loadProgress());
    listGuideServices()
      .then(setServices)
      .catch((err: Error) => setServicesError(err.message));
  }, []);

  const stopCamera = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    cameraStreamRef.current = null;
    setCameraOn(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const stepText = useCallback(
    (stepNumber: number): string => {
      if (!service) return "";
      const step = service.steps.find((s) => s.n === stepNumber);
      if (!step) return "";
      const useHindi = language === "hindi" && step.title_hi && step.detail_hi;
      const title = useHindi ? step.title_hi! : step.title;
      const detail = useHindi ? step.detail_hi! : step.detail;
      // Playbooks carry English + Hindi text; Marathi/Tamil hear the English
      // fallback until the Gemini analysis pass (which speaks natively).
      let text = `Step ${step.n}: ${title}. ${detail}`;
      if (language === "english") text = `Step ${step.n}: ${title}. ${detail}`;
      if (step.sensitive) {
        text +=
          language === "english"
            ? " Remember: type or upload this yourself. Never share OTPs or passwords with anyone, including PFVB."
            : " याद रखें: यह स्वयं भरें या अपलोड करें। OTP या पासवर्ड किसी को न बताएँ, PFVB को भी नहीं।";
      }
      return text;
    },
    [service, language]
  );

  const openService = useCallback(
    (id: string) => {
      unlockSpeech();
      setAnalysis(null);
      setScreenError(null);
      setConfirmingSensitive(false);
      getGuideService(id)
        .then((detail) => {
          setService(detail);
          const saved = loadProgress()[id] ?? 1;
          const first = detail.steps.find((s) => s.n === saved) ?? detail.steps[0];
          const useHindi = language === "hindi" && first.title_hi;
          speak(
            (useHindi ? first.title_hi! : first.title) + ". " +
              (useHindi ? first.detail_hi! : first.detail),
            "normal",
          );
        })
        .catch((err: Error) => setServicesError(err.message));
    },
    [language, speak, unlockSpeech]
  );

  const speakAllSteps = useCallback(() => {
    if (!service) return;
    unlockSpeech();
    speak(
      service.steps
        .map((s) => stepText(s.n))
        .join(" ")
        .slice(0, 4000),
      "normal",
    );
  }, [service, speak, stepText, unlockSpeech]);

  const analyzeCurrentScreen = useCallback(
    async (blob: Blob) => {
      if (!service) return;
      setAnalyzing(true);
      setScreenError(null);
      setAnalysis(null);
      setConfirmingSensitive(false);
      try {
        const imageBase64 = await blobToBase64(blob);
        const result = await analyzePortalScreen(
          imageBase64,
          service.id,
          language,
          currentStep
        );
        setAnalysis(result);
        const toSpeak = [
          result.screen_summary,
          ...result.actions,
          result.sensitive_warning,
          result.next_step_hint,
        ]
          .filter(Boolean)
          .join(" ");
        speak(toSpeak, result.sensitive_warning ? "warning" : "normal");
      } catch (err) {
        setScreenError((err as Error).message);
      } finally {
        setAnalyzing(false);
      }
    },
    [service, language, currentStep, speak]
  );

  const onFilePicked = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      await analyzeCurrentScreen(file);
    },
    [analyzeCurrentScreen]
  );

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      cameraStreamRef.current = stream;
      setCameraOn(true);
      // The <video> element mounts with cameraOn; attach the stream next tick.
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 50);
    } catch {
      setScreenError("Camera could not be opened. You can upload a screenshot instead.");
    }
  }, []);

  const capturePhoto = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    stopCamera();
    await analyzeCurrentScreen(
      await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.8))
    );
  }, [analyzeCurrentScreen, stopCamera]);

  const markStepDone = useCallback(() => {
    if (!service) return;
    const nextN = Math.min(currentStep + 1, service.total_steps);
    saveProgress(service.id, nextN);
    setProgress(loadProgress());
    setConfirmingSensitive(false);
    speak(stepText(nextN), "normal");
  }, [service, currentStep, speak, stepText]);

  const backToServices = useCallback(() => {
    setService(null);
    setAnalysis(null);
    setScreenError(null);
  }, []);

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Government service guide</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Pick a government service. PFVB walks you through it step by step, out
          loud. You can show PFVB the portal screen at any time and it will tell
          you where you are and what to do next.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        {!service && (
          <section aria-label="Choose a service">
            {servicesError && <div className="vb-answer-box vb-warn">{servicesError}</div>}
            {!services && !servicesError && <p className="vb-hint">Loading services…</p>}
            <div className="guide-service-grid">
              {services?.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="guide-service-card"
                  onClick={() => openService(s.id)}
                  aria-label={`${s.name}. ${s.total_steps} steps. ${s.description}`}
                >
                  <h3>{s.name}</h3>
                  <p>{s.description}</p>
                  <span className="guide-meta">
                    {s.total_steps} steps · {s.fee}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {service && (
          <>
            <button type="button" className="btn-secondary" onClick={backToServices}>
              ← Change service
            </button>
            <h2 className="guide-service-title">{service.name}</h2>
            <div className="vb-field">
              <p className="vb-field-value">
                Documents needed: {service.documents.join(", ")}. Fee: {service.fee}.
              </p>
            </div>

            <div className="guide-step-actions">
              <button type="button" className="btn-primary" onClick={speakAllSteps}>
                🔊 Speak all steps
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  unlockSpeech();
                  speak(stepText(currentStep), "normal");
                }}
              >
                🔊 Speak current step
              </button>
            </div>

            <ol className="guide-steps" aria-label="Process steps">
              {service.steps.map((step) => {
                const isCurrent = step.n === currentStep;
                const isDone = step.n < currentStep;
                return (
                  <li
                    key={step.n}
                    className={`guide-step ${isCurrent ? "guide-step-current" : ""} ${
                      isDone ? "guide-step-done" : ""
                    }`}
                    aria-current={isCurrent ? "step" : undefined}
                  >
                    <span className="guide-step-number" aria-hidden="true">
                      {isDone ? "✓" : step.n}
                    </span>
                    <div>
                      <h3>{step.title}</h3>
                      <p>{step.detail}</p>
                      {step.sensitive && (
                        <span className="guide-sensitive-badge">
                          🔒 Sensitive — you type/upload this yourself
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>

            <section className="guide-screen-section" aria-label="Check the portal screen">
              <h3>Where am I on the portal?</h3>
              <p className="vb-hint">
                Take a photo of the screen or upload a screenshot of the government
                website. PFVB reads it and tells you which step you are on and what
                to do next.
              </p>

              {!cameraOn && (
                <div className="guide-step-actions">
                  <button type="button" className="btn-primary" onClick={startCamera}>
                    📷 Take a photo of the screen
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    🖼 Upload a screenshot
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    style={{ display: "none" }}
                    aria-label="Upload a screenshot of the portal"
                    onChange={(e) => void onFilePicked(e.target.files?.[0])}
                  />
                </div>
              )}

              {cameraOn && (
                <div className="guide-camera">
                  <video ref={videoRef} playsInline muted className="guide-camera-video" />
                  <div className="guide-step-actions">
                    <button type="button" className="btn-primary" onClick={capturePhoto}>
                      Capture and analyse
                    </button>
                    <button type="button" className="btn-secondary" onClick={stopCamera}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {analyzing && <p className="vb-hint" role="status">Reading the screen…</p>}
              {screenError && (
                <div className="vb-answer-box vb-warn" role="alert">{screenError}</div>
              )}

              {analysis && (
                <div className="vb-answer-box" aria-live="assertive">
                  {analysis.matched_step > 0 ? (
                    <p>
                      <strong>
                        {analysis.confidence === "high"
                          ? `You are on step ${analysis.matched_step}.`
                          : `I think you are on step ${analysis.matched_step} — please check.`}
                      </strong>
                    </p>
                  ) : (
                    <p>
                      <strong>This screen does not look like part of the process.</strong>
                    </p>
                  )}
                  <p>{analysis.screen_summary}</p>
                  <ul>
                    {analysis.actions.map((action, i) => (
                      <li key={i}>{action}</li>
                    ))}
                  </ul>
                  {analysis.next_step_hint && <p>{analysis.next_step_hint}</p>}

                  {analysis.sensitive_warning && (
                    <div className="guide-sensitive-warning" role="alert">
                      🔒 {analysis.sensitive_warning}
                    </div>
                  )}

                  {analysis.sensitive_warning && !confirmingSensitive && (
                    <div className="guide-confirm-box">
                      <p>
                        Sensitive step: PFVB will never enter OTPs, passwords, PINs,
                        or documents for you. Do it yourself on the portal, then
                        confirm here.
                      </p>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => setConfirmingSensitive(true)}
                      >
                        I have done it myself
                      </button>
                    </div>
                  )}

                  {analysis.needs_confirmation && (
                    <div className="guide-confirm-box">
                      <p>
                        The next action submits your information to the government.
                        Make sure everything is correct first.
                      </p>
                    </div>
                  )}

                  <div className="guide-step-actions">
                    <button type="button" className="btn-primary" onClick={markStepDone}>
                      ✓ Done with step {currentStep} — next step
                    </button>
                    {analysis.matched_step > 0 && analysis.matched_step !== currentStep && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          saveProgress(service.id, analysis.matched_step);
                          setProgress(loadProgress());
                        }}
                      >
                        Jump to step {analysis.matched_step}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
