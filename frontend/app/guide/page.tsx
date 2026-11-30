"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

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
  try {
    window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or access errors
  }
}

/** File/Blob -> base64 (no prefix) for the /api/guide/screen JSON body. */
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
  const { speak, stopSpeaking, unlockSpeech } = useVoiceOutput(language);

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

  const [isOnline, setIsOnline] = useState<boolean>(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastSpokenRef = useRef<string>("");

  const currentStep = service ? progress[service.id] ?? 1 : 1;

  useEffect(() => {
    setProgress(loadProgress());
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    listGuideServices()
      .then(setServices)
      .catch((err: Error) => setServicesError(err.message));
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setScreenError(null);
    };

    const handleOffline = () => {
      setIsOnline(false);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      setAnalyzing(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const stopCamera = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    cameraStreamRef.current = null;
    setCameraOn(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  /**
   * Build the guidance text to speak for a given step number.
   * Uses Hindi when language is "hindi" and Hindi fields exist;
   * English text is used for "english" as well as Marathi/Tamil fallback
   * until Gemini analysis provides dynamic native translations.
   */
  const stepText = useCallback(
    (stepNumber: number): string => {
      if (!service) return "";
      const step = service.steps.find((s) => s.n === stepNumber);
      if (!step) return "";
      const useHindi = language === "hindi" && step.title_hi && step.detail_hi;
      const title = useHindi ? step.title_hi! : step.title;
      const detail = useHindi ? step.detail_hi! : step.detail;
      let text = `Step ${step.n}: ${title}. ${detail}`;
      if (language === "hindi") {
        text = `कदम ${step.n}: ${title}। ${detail}`;
      }
      if (step.sensitive) {
        text +=
          language === "hindi"
            ? " याद रखें: यह स्वयं भरें या अपलोड करें। OTP या पासवर्ड किसी को न बताएँ, PFVB को भी नहीं।"
            : " Remember: type or upload this yourself. Never share OTPs or passwords with anyone, including PFVB.";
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
      lastSpokenRef.current = "";
      getGuideService(id)
        .then((detail) => {
          setService(detail);
          const saved = loadProgress()[id] ?? 1;
          const first = detail.steps.find((s) => s.n === saved) ?? detail.steps[0];
          const useHindi = language === "hindi" && first.title_hi;
          const title = useHindi ? first.title_hi! : first.title;
          const detailText = useHindi ? first.detail_hi! : first.detail;
          const announcement = `${title}. ${detailText}`;
          lastSpokenRef.current = announcement;
          speak(announcement, "normal");
        })
        .catch((err: Error) => setServicesError(err.message));
    },
    [language, speak, unlockSpeech]
  );

  const speakAllSteps = useCallback(() => {
    if (!service) return;
    unlockSpeech();
    const text = service.steps
      .map((s) => stepText(s.n))
      .join(" ")
      .slice(0, 4000);
    lastSpokenRef.current = text;
    speak(text, "normal");
  }, [service, speak, stepText, unlockSpeech]);

  const readCurrentStep = useCallback(() => {
    if (!service) return;
    unlockSpeech();
    const text = stepText(currentStep);
    lastSpokenRef.current = text;
    speak(text, "normal");
  }, [service, currentStep, unlockSpeech, speak, stepText]);

  const repeatInstruction = useCallback(() => {
    if (!service) return;
    unlockSpeech();
    // If there is recent screen analysis, repeat that; otherwise repeat current step guidance
    const text = analysis && lastSpokenRef.current ? lastSpokenRef.current : stepText(currentStep);
    speak(text, "normal");
  }, [service, analysis, currentStep, unlockSpeech, speak, stepText]);

  const analyzeCurrentScreen = useCallback(
    async (blob: Blob) => {
      if (!service) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setScreenError(
          "Internet connection required for Voice Guidance screen analysis. Please check your connection."
        );
        return;
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const ac = new AbortController();
      abortControllerRef.current = ac;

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
          currentStep,
          ac.signal
        );
        if (ac.signal.aborted) return;
        setAnalysis(result);

        if (!result || typeof result !== "object") return;
        const summary =
          typeof result.screen_summary === "string"
            ? result.screen_summary.trim()
            : "";
        const actions = Array.isArray(result.actions)
          ? result.actions.filter(
              (a): a is string => typeof a === "string" && a.trim().length > 0
            )
          : [];
        const warning =
          typeof result.sensitive_warning === "string"
            ? result.sensitive_warning.trim()
            : "";
        const hint =
          typeof result.next_step_hint === "string"
            ? result.next_step_hint.trim()
            : "";

        // Low confidence with no matched step / actions: do not speak fabricated information
        if (
          result.confidence === "low" &&
          result.matched_step === 0 &&
          actions.length === 0 &&
          !summary
        ) {
          return;
        }

        const parts: string[] = [];
        if (summary) parts.push(summary);
        if (actions.length > 0) parts.push(...actions);
        if (warning) parts.push(warning);
        if (hint) parts.push(hint);
        const toSpeak = parts.join(" ").trim();

        if (!toSpeak) return;

        // Deduplicate: avoid repeating identical guidance repeatedly
        if (toSpeak === lastSpokenRef.current) return;
        lastSpokenRef.current = toSpeak;

        unlockSpeech();
        speak(toSpeak, warning ? "warning" : "normal");
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setScreenError((err as Error).message);
      } finally {
        if (!ac.signal.aborted) {
          setAnalyzing(false);
        }
      }
    },
    [service, language, currentStep, speak, unlockSpeech]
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
      await new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.8)
      )
    );
  }, [analyzeCurrentScreen, stopCamera]);

  const markStepDone = useCallback(() => {
    if (!service) return;
    const nextN = Math.min(currentStep + 1, service.total_steps);
    saveProgress(service.id, nextN);
    setProgress(loadProgress());
    setConfirmingSensitive(false);
    const text = stepText(nextN);
    lastSpokenRef.current = text;
    speak(text, "normal");
  }, [service, currentStep, speak, stepText]);

  const backToServices = useCallback(() => {
    stopSpeaking();
    setService(null);
    setAnalysis(null);
    setScreenError(null);
    lastSpokenRef.current = "";
  }, [stopSpeaking]);

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Government service guide</h1>
      </header>

      <div className="vb-panel">
        {!isOnline && (
          <div
            className="vb-answer-box vb-warn"
            role="alert"
            data-testid="guide-offline-warning"
            style={{ marginBottom: "1rem" }}
          >
            <strong>Internet connection required for Voice Guidance screen analysis.</strong>
            <p>
              Offline mode: Playbooks and voice guidance remain available. Screen analysis
              requires an internet connection.
            </p>
          </div>
        )}

        <p className="vb-hint">
          Pick a government service. PFVB walks you through it step by step, out
          loud. You can show PFVB the portal screen at any time and it will tell
          you where you are and what to do next.
        </p>

        <LanguagePicker value={language} onChange={setLanguage} />

        {!service && (
          <section aria-label="Choose a service">
            {servicesError && (
              <div className="vb-answer-box vb-warn" role="alert">
                {servicesError}
              </div>
            )}
            {!services && !servicesError && <p className="vb-hint">Loading services…</p>}
            <div className="guide-service-grid" data-testid="guide-service-grid">
              {services?.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="guide-service-card"
                  data-testid={`service-card-${s.id}`}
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

            {/* Multilingual Voice Assistant Controls */}
            <div
              className="guide-step-actions"
              role="region"
              aria-label="Voice Assistant Controls"
            >
              <button
                type="button"
                className="btn-primary"
                onClick={speakAllSteps}
                aria-label="Read all steps"
              >
                <BwIcon name="volume" size={16} style={{ marginRight: 6 }} /> Read all steps
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={readCurrentStep}
                aria-label="Read current step"
              >
                <BwIcon name="volume" size={16} style={{ marginRight: 6 }} /> Read current step
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={repeatInstruction}
                aria-label="Repeat instruction"
              >
                <BwIcon name="repeat" size={16} style={{ marginRight: 6 }} /> Repeat instruction
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={stopSpeaking}
                aria-label="Stop speech"
              >
                <BwIcon name="stop" size={16} style={{ marginRight: 6 }} /> Stop speech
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
                      {isDone ? <BwIcon name="check" size={14} /> : step.n}
                    </span>
                    <div>
                      <h3>{language === "hindi" && step.title_hi ? step.title_hi : step.title}</h3>
                      <p>{language === "hindi" && step.detail_hi ? step.detail_hi : step.detail}</p>
                      {step.sensitive && (
                        <span className="guide-sensitive-badge">
                          <BwIcon name="lock" size={14} style={{ marginRight: 4 }} /> Sensitive — you type/upload this yourself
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
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={startCamera}
                    disabled={!isOnline}
                    aria-disabled={!isOnline}
                  >
                    <BwIcon name="camera" size={16} style={{ marginRight: 6 }} /> Take a photo of the screen
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!isOnline}
                    aria-disabled={!isOnline}
                  >
                    <BwIcon name="image" size={16} style={{ marginRight: 6 }} /> Upload a screenshot
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    style={{ display: "none" }}
                    aria-label="Upload a screenshot of the portal"
                    disabled={!isOnline}
                    onChange={(e) => void onFilePicked(e.target.files?.[0])}
                  />
                </div>
              )}

              {cameraOn && (
                <div className="guide-camera">
                  <video ref={videoRef} playsInline muted className="guide-camera-video" />
                  <div className="guide-step-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={capturePhoto}
                      disabled={!isOnline}
                      aria-disabled={!isOnline}
                    >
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
                <div className="vb-answer-box vb-warn" role="alert">
                  {screenError}
                </div>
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
                      <BwIcon name="lock" size={14} style={{ marginRight: 6 }} /> {analysis.sensitive_warning}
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
                      <BwIcon name="check" size={14} style={{ marginRight: 6 }} /> Done with step {currentStep} — next step
                    </button>
                    {analysis.matched_step > 0 && analysis.matched_step !== currentStep && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          saveProgress(service.id, analysis.matched_step);
                          setProgress(loadProgress());
                          const text = stepText(analysis.matched_step);
                          lastSpokenRef.current = text;
                          speak(text, "normal");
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
