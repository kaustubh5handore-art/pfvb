"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import CameraFeed from "@/components/CameraFeed";
import LanguagePicker, { Language } from "@/components/LanguagePicker";
import SettingsPanel from "@/components/SettingsPanel";
import VoiceAlert from "@/components/VoiceAlert";
import { useFrameCapture } from "@/hooks/useFrameCapture";
import { useCloudVoice } from "@/hooks/useCloudVoice";
import { useMotionAlert } from "@/hooks/useMotionAlert";
import { useVoiceCommands } from "@/hooks/useVoiceCommands";
import { LANG_TO_LOCALE } from "@/lib/languageLocale";
import { DangerLevel, useVoiceOutput } from "@/hooks/useVoiceOutput";
import { analyzeFrame, getSessionId } from "@/lib/api";
import { triggerAlertFeedback } from "@/lib/feedback";
import { isRepeatedCue } from "@/lib/dora/confidence";
import { useSettings } from "@/lib/settings";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

interface LatestAlert {
  description: string;
  roman?: string;
  dangerLevel: DangerLevel;
  language: Language;
  latencyMs?: number;
  cached?: boolean;
}

interface DemoScene {
  iconName?: BwIconName;
  emoji?: string;
  title: string;
  cue: string;
  roman: string;
  level: DangerLevel;
}

// Scripted scenes for Demo Mode — a labeled simulation for presentations,
// exercising the same voice queue, flash and haptics as live camera mode.
// `roman` is used for TTS when the platform has no native-language voice.
const DEMO_SCENARIOS: Record<Language, DemoScene[]> = {
  hindi: [
    { iconName: "hazard", title: "Stairs going down", cue: "RUKO! Aage seedi hai neeche.", roman: "RUKO! Aage seedi hai neeche.", level: "critical" },
    { iconName: "car", title: "Vehicle approaching", cue: "RUKO! Gaadi aa rahi hai.", roman: "RUKO! Gaadi aa rahi hai.", level: "critical" },
    { iconName: "hazard", title: "Open manhole", cue: "RUKO! Khadda hai aage.", roman: "RUKO! Khadda hai aage.", level: "critical" },
    { iconName: "walk", title: "Person walking towards you", cue: "Savdhan! Aadmi aa raha hai.", roman: "Savdhan! Aadmi aa raha hai.", level: "warning" },
    { iconName: "lightning", title: "Electric pole", cue: "Aage khambha hai, left se jao.", roman: "Aage khambha hai, left se jao.", level: "normal" },
    { iconName: "check", title: "Clear path", cue: "Raasta saaf hai.", roman: "Raasta saaf hai.", level: "clear" },
  ],
  marathi: [
    { iconName: "hazard", title: "Stairs going down", cue: "थांबा! पुढे पायऱ्या खाली जातात.", roman: "Thamba! Pudhe payrya khali jatat.", level: "critical" },
    { iconName: "car", title: "Vehicle approaching", cue: "थांबा! गाडी येते आहे.", roman: "Thamba! Gadi yete aahe.", level: "critical" },
    { iconName: "hazard", title: "Open manhole", cue: "थांबा! पुढे खड्डा आहे.", roman: "Thamba! Pudhe khadda aahe.", level: "critical" },
    { iconName: "walk", title: "Person walking towards you", cue: "सावध! माणूस येत आहे.", roman: "Saavdhan! Manoos yet aahe.", level: "warning" },
    { iconName: "lightning", title: "Electric pole", cue: "पुढे खांब आहे, डावीकडून जा.", roman: "Pudhe khamb aahe, davikadun ja.", level: "normal" },
    { iconName: "check", title: "Clear path", cue: "रस्ता स्वच्छ आहे.", roman: "Rasta swachh aahe.", level: "clear" },
  ],
  tamil: [
    { iconName: "hazard", title: "Stairs going down", cue: "நில்லுங்கள்! முன்னால் படிக்கட்டு கீழே.", roman: "Nillungal! Munnal padikkattu keezhe.", level: "critical" },
    { iconName: "car", title: "Vehicle approaching", cue: "நில்லுங்கள்! வாகனம் வருகிறது.", roman: "Nillungal! Vaaganam varugiradhu.", level: "critical" },
    { iconName: "hazard", title: "Open manhole", cue: "நில்லுங்கள்! முன்னால் குழி உள்ளது.", roman: "Nillungal! Munnal kuzhi ulladhu.", level: "critical" },
    { iconName: "walk", title: "Person walking towards you", cue: "எச்சரிக்கை! ஒருவர் வருகிறார்.", roman: "Echarikkai! Oruvar varugirar.", level: "warning" },
    { iconName: "lightning", title: "Electric pole", cue: "முன்னால் கம்பம், இடதுபுறம் செல்லுங்கள்.", roman: "Munnal kampam, idathupuram sellungal.", level: "normal" },
    { iconName: "check", title: "Clear path", cue: "வழி தெளிவாக உள்ளது.", roman: "Vazhi thelivaga ulladhu.", level: "clear" },
  ],
  english: [
    { iconName: "hazard", title: "Stairs going down", cue: "STOP! Stairs going down ahead.", roman: "STOP! Stairs going down ahead.", level: "critical" },
    { iconName: "car", title: "Vehicle approaching", cue: "STOP! Vehicle approaching.", roman: "STOP! Vehicle approaching.", level: "critical" },
    { iconName: "hazard", title: "Open manhole", cue: "STOP! Open pit ahead.", roman: "STOP! Open pit ahead.", level: "critical" },
    { iconName: "walk", title: "Person walking towards you", cue: "Careful! Person approaching.", roman: "Careful! Person approaching.", level: "warning" },
    { iconName: "lightning", title: "Electric pole", cue: "Pole ahead, go left.", roman: "Pole ahead, go left.", level: "normal" },
    { iconName: "check", title: "Clear path", cue: "Path is clear.", roman: "Path is clear.", level: "clear" },
  ],
};

const TIP_STORAGE_KEY = "pathfinder_tip_dismissed";

// Generic motion pre-alert cues — deliberately vague ("be careful right
// now") because the local frame-differencing detector does NOT know what
// moved; the Gemini cycle names the object ~2s later. Prefixes match the
// warning level used by the demo scenarios and the backend cue format.
const MOTION_CUES: Record<Language, { native: string; roman: string }> = {
  hindi: { native: "सावधान!", roman: "Savdhan!" },
  marathi: { native: "सावध!", roman: "Saavdhan!" },
  tamil: { native: "எச்சரிக்கை!", roman: "Echarikkai!" },
  english: { native: "Careful!", roman: "Careful!" },
};

// Wake word variants: Chrome's hi-IN recognizer may transcribe "PFVB" as
// letters, romanised Hindi, or Devanagari depending on pronunciation.
// Wake word leads with the real word "Pathfinder" (fuzzy-matched with
// Levenshtein distance ≤2 inside the hook) — spelled-out acronyms like
// "PFVB" mis-transcribe ("PFPVB"), real words don't. The acronym and
// Devanagari variants stay as literal fallbacks.
const WAKE_WORDS = [
  "pathfinder", "pfvb", "पीएफवीबी", "पी एफ वी बी",
  "पाथफाइंडर", "पथफाइंडर", "पाथफिंडर",
];

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function NavigatePage() {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastCueRef = useRef<{ text: string; level: DangerLevel; roman?: string } | null>(
    null
  );
  const lastCueAtRef = useRef<number>(0);
  const [language, setLanguage] = useState<Language>("hindi");
  const [cameraLive, setCameraLive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alert, setAlert] = useState<LatestAlert | null>(null);
  const [framesSent, setFramesSent] = useState(0);
  const [cuesSpoken, setCuesSpoken] = useState(0);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [flash, setFlash] = useState(0);
  const [demoMode, setDemoMode] = useState(false);
  const [demoIndex, setDemoIndex] = useState(0);
  const [online, setOnline] = useState(true);
  const [tipVisible, setTipVisible] = useState(false);

  const demoModeRef = useRef(demoMode);
  demoModeRef.current = demoMode;
  const demoIndexRef = useRef(demoIndex);
  demoIndexRef.current = demoIndex;

  const [videoStarted, setVideoStarted] = useState(false);
  const [settings, updateSettings] = useSettings();
  const { speak, unlockSpeech, supported: ttsSupported } = useVoiceOutput(
    language,
    settings.speechRate,
    settings.voiceURI
  );
  const cloudVoice = useCloudVoice(settings.cloudVoice, language);
  const { play: playCloudVoice, playing: cloudVoicePlaying } = cloudVoice;

  // Online/offline indicator — the PWA shell still loads offline.
  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // One-time headphones tip for new users.
  useEffect(() => {
    if (!window.localStorage.getItem(TIP_STORAGE_KEY)) {
      setTipVisible(true);
    }
  }, []);

  // Session timer runs while capturing (live or demo) and not paused.
  const active = (cameraLive || demoMode) && !paused;
  // Camera/demo is up (even while paused) — gates the voice-command mic so
  // "PFVB, start" can resume a paused session by voice.
  const capturing = cameraLive || demoMode;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setSessionSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);

  const announce = useCallback(
    (
      description: string,
      dangerLevel: DangerLevel,
      sceneLanguage?: Language,
      roman?: string
    ) => {
      // P1 repeated-cue suppression: the SAME non-critical cue within 6s is
      // shown visually but not re-spoken/vibrated — critical cues are NEVER
      // suppressed, and demo mode is untouched.
      const now = Date.now();
      const repeated =
        !demoModeRef.current &&
        isRepeatedCue(
          lastCueRef.current
            ? { text: lastCueRef.current.text, level: lastCueRef.current.level, at: lastCueAtRef.current }
            : null,
          description,
          dangerLevel,
          now
        );
      lastCueRef.current = { text: description, level: dangerLevel, roman };
      lastCueAtRef.current = now;
      if (!repeated) {
        triggerAlertFeedback(dangerLevel, settings.alertFeedback);
        if (dangerLevel === "critical") {
          setFlash((n) => n + 1);
        }
      }
      setCuesSpoken((n) => n + 1);
      setAlert((prev) => ({
        description: description,
        roman,
        dangerLevel,
        language: sceneLanguage ?? language,
        latencyMs: demoModeRef.current ? 0 : prev?.latencyMs,
        cached: false,
      }));

      // Voice strategy: cloud native-speaker audio first (correct
      // pronunciation for hi/mr/ta), browser speechSynthesis as fallback.
      // Repeated non-critical cues update the banner silently.
      if (repeated) return;
      const speakLanguage = sceneLanguage ?? language;
      void playCloudVoice(description, {
        interrupt: dangerLevel === "critical",
        language: speakLanguage,
      }).then((played) => {
        if (!played) speak(description, dangerLevel, roman);
      });
    },
    [speak, settings.alertFeedback, language, playCloudVoice]
  );

  // Fast local motion pre-alert (frame differencing, ~250ms, no AI):
  // fires a generic "Savdhan!"-style warning through the same announce()
  // pipeline as every other cue, so vibration/beep/banner/voice all stay
  // consistent with the app's warning level. The Gemini cycle is untouched
  // and still provides the specific description right after.
  const handleMotionAlert = useCallback(() => {
    const cue = MOTION_CUES[language] ?? MOTION_CUES.hindi;
    announce(cue.native, "warning", language, cue.roman);
  }, [announce, language]);
  const { currentScore: motionScore } = useMotionAlert(videoRef, {
    enabled: active,
    onAlert: handleMotionAlert,
  });

  const handleFrame = useCallback(
    async (imageBase64: string) => {
      try {
        const result = await analyzeFrame(imageBase64, language, getSessionId());
        setAlert({
          description: result.description,
          roman: result.description_roman,
          dangerLevel: result.danger_level,
          language: result.language,
          latencyMs: result.response_ms,
          cached: result.cached,
        });
        setFramesSent((n) => n + 1);
        announce(
          result.description,
          result.danger_level,
          result.language,
          result.description_roman
        );
      } catch (err) {
        // Keep the last visual alert; announce the failure without spamming.
        console.error("analyze failed:", err);
        setFramesSent((n) => n + 1);
        announce(
          language === "english" ? "Connection problem" : "Connection mein samasya hai",
          "warning",
          language,
          "Connection mein samasya hai"
        );
      }
    },
    [language, announce]
  );

  // Demo Mode: cycle scripted scenes every 5 seconds through the same queue.
  const playScene = useCallback(
    (index: number) => {
      const scenes = DEMO_SCENARIOS[language];
      const scene = scenes[index % scenes.length];
      setDemoIndex(index % scenes.length);
      announce(scene.cue, scene.level, language, scene.roman);
    },
    [language, announce]
  );

  useEffect(() => {
    if (!demoMode || paused) return;
    const t = window.setInterval(() => {
      playScene(demoIndexRef.current + 1);
    }, 5000);
    return () => window.clearInterval(t);
  }, [demoMode, paused, playScene]);

  const enterDemoMode = useCallback(() => {
    setDemoMode(true);
    setError(null);
    setCameraLive(false);
    setFramesSent(0);
    setCuesSpoken(0);
    setSessionSeconds(0);
    playScene(0);
  }, [playScene]);

  const exitDemoMode = useCallback(() => {
    setDemoMode(false);
    setAlert(null);
  }, []);

  const handleCameraReady = useCallback((video: HTMLVideoElement) => {
    // CameraFeed hands over its live <video> element here. Storing it in
    // videoRef is what feeds BOTH the Gemini frame capture loop and the
    // local motion pre-alert — without this, videoRef.current stays null
    // and real mode never sends a single frame (demo mode masked this
    // because it doesn't use the camera at all).
    videoRef.current = video;
    setCameraLive(true);
    setError(null);
    setFramesSent(0);
    setCuesSpoken(0);
    setSessionSeconds(0);
  }, []);

  const handleCameraError = useCallback((message: string) => {
    setError(message);
    setCameraLive(false);
  }, []);

  // Live camera capture — only when not in demo mode (camera is unmounted).
  useFrameCapture(videoRef, handleFrame, cameraLive && !paused);

  const repeatLastCue = useCallback(() => {
    const last = lastCueRef.current;
    if (!last) return;
    void playCloudVoice(last.text, { language }).then((played) => {
      if (!played) speak(last.text, last.level, last.roman);
    });
  }, [speak, language, playCloudVoice]);

  // Hands-free voice commands: "Pathfinder, repeat" / "Pathfinder, stop" /
  // "Pathfinder, home" — for users who can't tap buttons while walking.
  // The hook itself suspends listening whenever app audio is playing
  // (speechSynthesis or the Sarvam cloud voice via isOutputPlaying below),
  // so the mic never hears PFVB's own cues.
  const voiceCommands = useMemo(
    () => [
      {
        keywords: ["repeat", "again", "दोहराओ", "दोहरा", "फिर से बोलो", "फिर से"],
        action: repeatLastCue,
        description: "Repeat last cue",
      },
      {
        keywords: ["stop", "pause", "stock", "रोको", "बंद करो", "थांबा"],
        action: () => setPaused(true),
        description: "Pause navigation",
      },
      {
        keywords: ["start", "resume", "continue", "शुरू", "चालू करो", "जारी"],
        action: () => setPaused(false),
        description: "Start/resume navigation",
      },
      {
        keywords: ["home", "go back", "वापस", "घर"],
        action: () => router.push("/"),
        description: "Go home",
      },
    ],
    [repeatLastCue, router]
  );
  const {
    listening: voiceCommandsListening,
    lastCommand,
    lastHeard,
  } = useVoiceCommands({
    // `capturing` (camera live), NOT `active`: while paused the mic must
    // stay on, otherwise "Pathfinder, start" could never resume by voice.
    enabled: capturing,
    language: LANG_TO_LOCALE[language],
    wakeWords: WAKE_WORDS,
    commands: voiceCommands,
    // Sarvam cloud-voice <audio> playing — the hook ORs this with
    // speechSynthesis.speaking and pauses the mic while either is active.
    isOutputPlaying: cloudVoicePlaying,
  });

  // Starting navigation is an explicit tap: it unlocks speech synthesis
  // (required on many mobile browsers) before the first cue can play.
  const handleStart = useCallback(() => {
    unlockSpeech();
    setVideoStarted(true);
  }, [unlockSpeech]);

  const dismissTip = useCallback(() => {
    window.localStorage.setItem(TIP_STORAGE_KEY, "1");
    setTipVisible(false);
  }, []);

  const currentScene = demoMode ? DEMO_SCENARIOS[language][demoIndex] : null;

  return (
    <main className="navigate-page">
      {flash > 0 && (
        <div
          key={flash}
          className="danger-flash"
          aria-hidden="true"
          onAnimationEnd={() => setFlash(0)}
        />
      )}

      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="PathFinder" className="navigate-logo" />
        <h1 className="navigate-title">PathFinder</h1>
        <span
          className={`status-pill ${active ? "pill-live" : "pill-paused"}`}
          role="status"
        >
          <span className="pill-dot" aria-hidden="true" />
          {demoMode ? "Demo" : active ? "Watching" : cameraLive ? "Paused" : "Starting…"}
        </span>
        {!online && (
          <span className="status-pill pill-offline" role="status">
            Offline
          </span>
        )}
      </header>

      <LanguagePicker
        value={language}
        onChange={setLanguage}
        disabled={!cameraLive && !demoMode}
      />

      {error && !demoMode ? (
        <div className="error-box" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => window.location.reload()}>
            Retry
          </button>
        </div>
      ) : demoMode ? (
        <div
          className={`demo-scene alert-${currentScene?.level ?? "clear"}`}
          role="region"
          aria-label="Demo scene"
        >
          <div className="demo-badge">DEMO</div>
          <span className="demo-emoji" aria-hidden="true">
            {currentScene?.iconName ? <BwIcon name={currentScene.iconName} size={48} /> : currentScene?.emoji}
          </span>
          <p className="demo-title">{currentScene?.title}</p>
          <button
            type="button"
            className="btn-secondary demo-next"
            onClick={() => playScene(demoIndex + 1)}
            aria-label="Play next demo scene"
          >
            Next scene →
          </button>
        </div>
      ) : !videoStarted ? (
        <div className="start-gate" role="region" aria-label="Start navigation">
          <button type="button" className="start-btn" onClick={handleStart}>
            ▶ Start Navigation
          </button>
          <p className="start-hint">
            Tap to enable voice — then hold your phone with the camera facing the
            path ahead.
          </p>
        </div>
      ) : (
        <div className="camera-wrap">
          <CameraFeed onReady={handleCameraReady} onError={handleCameraError} />
          {cameraLive && (
            <div className="hud-chip" aria-hidden="true">
              {paused
                ? "⏸ paused"
                : `${alert?.latencyMs ?? "–"} ms${alert?.cached ? " · cached" : ""} · motion ${motionScore.toFixed(0)}`}
            </div>
          )}
        </div>
      )}

      {alert && (
        <VoiceAlert
          description={alert.description}
          dangerLevel={alert.dangerLevel}
          language={alert.language}
          latencyMs={alert.latencyMs}
          cached={alert.cached}
        />
      )}

      <div className="controls-row">
        <button
          type="button"
          className="ctl-btn"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          disabled={!capturing}
        >
          {paused ? "▶ Resume" : "⏸ Pause"}
        </button>
        <button
          type="button"
          className="ctl-btn ctl-repeat"
          onClick={repeatLastCue}
          disabled={!lastCueRef.current}
          aria-label="Repeat the last spoken instruction"
        >
          <BwIcon name="volume" size={16} style={{ marginRight: 6 }} /> Repeat
        </button>
      </div>

      <div className="controls-row">
        <button
          type="button"
          className={`ctl-btn ${demoMode ? "ctl-active" : ""}`}
          onClick={demoMode ? exitDemoMode : enterDemoMode}
          aria-pressed={demoMode}
        >
          {demoMode ? "✕ Exit demo" : <span style={{ display: "inline-flex", alignItems: "center" }}><BwIcon name="sparkles" size={16} style={{ marginRight: 6 }} /> Try demo mode</span>}
        </button>
      </div>

      {tipVisible && (
        <div className="tip-card" role="note">
          <p><BwIcon name="ear" size={16} style={{ marginRight: 6 }} /> Tip: use headphones outdoors — PathFinder speaks every 2 seconds.</p>
          <button
            type="button"
            className="tip-close"
            onClick={dismissTip}
            aria-label="Dismiss tip"
          >
            ✕
          </button>
        </div>
      )}

      <SettingsPanel settings={settings} onChange={updateSettings} language={language} />

      <section className="status-bar" aria-label="Navigation status">
        <span aria-live="polite">
          {demoMode
            ? paused
              ? "Demo paused"
              : "Demo playing scripted scenes"
            : cameraLive
              ? paused
                ? "Paused — camera off capture"
                : "● Watching every 2 seconds"
              : "○ Waiting for camera"}
        </span>
        {capturing && (
          <span aria-live="polite">
            {voiceCommandsListening
              ? `Listening for "PFVB"...${lastCommand ? ` · Heard: ${lastCommand}` : ""}`
              : "Voice standby"}
          </span>
        )}
        <span className="hud-meta" aria-hidden="true">
          {demoMode
            ? `scene ${demoIndex + 1}/${DEMO_SCENARIOS[language].length}`
            : `${framesSent} frames`}{" "}
          · {cuesSpoken} cues · {formatDuration(sessionSeconds)}
        </span>
        {!ttsSupported && <span>Voice output not supported in this browser</span>}
        {/* Diagnostic: raw recognizer transcript + active locale, updated on
            EVERY recognition result (match or no match) so wake-word misses
            and mishearings are visible instead of silent. */}
        {capturing && (
          <div
            className="hud-meta"
            style={{ width: "100%", fontSize: "0.8em", opacity: 0.7 }}
            aria-hidden="true"
          >
            Recognizing in: {LANG_TO_LOCALE[language]} · Raw transcript: &quot;
            {lastHeard || "—"}&quot;
          </div>
        )}
      </section>
    </main>
  );
}
