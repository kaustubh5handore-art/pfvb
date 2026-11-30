"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import LanguagePicker from "@/components/LanguagePicker";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { detectLanguage, hintLocaleFromNavigator, WelcomeLanguage } from "@/lib/dora/languageDetect";
import { isFirstLaunch, ONBOARDING_FLAG, ONBOARDING_VOICE_DONE } from "@/lib/firstLaunch";
import { useSettings, type Settings } from "@/lib/settings";
import { AgentExpression, type AgentExpressionState } from "@/components/agent/AgentExpression";

/** The four supported example utterances, shown verbatim on the welcome screen. */
const TRY_SAYING = [
  "Help me",
  "मला मदत करा",
  "मेरी मदद करो",
  "எனக்கு உதவி வேண்டும்",
];

/**
 * First-launch voice welcome (V3) — the "open → talk → Dora understands"
 * moment, built entirely on existing PFVB pieces:
 *
 *  - speech input: the existing one-shot useSpeechInput hook (mic permission
 *    is requested ONLY when the user taps "Talk to Dora"; one utterance;
 *    no continuous listening, no wake word, no recording at open);
 *  - language detection: the deterministic keyword/script scorer
 *    (lib/dora/languageDetect.ts) in the same family as the Dora intent
 *    registry — no AI, works offline;
 *  - persistence: the EXISTING pathfinder_settings.primaryLanguage via the
 *    existing settings store — no second language key;
 *  - continuation: the existing /dora route, where Dora greets in the
 *    detected language (existing doraStrings catalog);
 *  - first-launch state: the EXISTING pathfinder_onboarding flag, advanced
 *    to "voice-done" so the existing accessibility-preset onboarding still
 *    runs afterwards and /welcome stays reachable.
 *
 * Returning users (flag present) are never rendered here — the home page
 * gates on isFirstLaunch, and this component also refuses to render if the
 * flag appeared under it.
 */
interface VoiceWelcomeProps {
  /**
   * Called after skip persists onboarding. The gating home page must flip
   * its own welcome state here: a same-URL router.push("/") never remounts
   * it, so without this callback the welcome would stay on screen until a
   * manual reload.
   */
  onDismissed?: () => void;
}

export default function VoiceWelcome({ onDismissed }: VoiceWelcomeProps) {
  const router = useRouter();
  const [settings, update] = useSettings();
  const [alreadyWelcomed, setAlreadyWelcomed] = useState(false);
  const [phase, setPhase] = useState<"intro" | "type" | "fallback">("intro");
  const [online, setOnline] = useState(true);
  const [typed, setTyped] = useState("");
  const [heard, setHeard] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const completedRef = useRef(false);

  // Recognition hint locale: the device's own locale (client-only screen —
  // this component never renders during SSR).
  const [hintLocale] = useState(() =>
    typeof navigator === "undefined" ? "en-IN" : hintLocaleFromNavigator(navigator.language)
  );
  const { transcript, listening, error, start, supported } = useSpeechInput(hintLocale);

  // Returning-user defense: if onboarding completed under us, show nothing.
  useEffect(() => {
    try {
      if (!isFirstLaunch(window.localStorage.getItem(ONBOARDING_FLAG))) {
        setAlreadyWelcomed(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Honest online state — voice recognition needs the internet on current
  // browser engines; offline users get type/choose paths, never fake voice.
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const complete = useCallback(
    (language: WelcomeLanguage, viaVoice: boolean) => {
      if (completedRef.current) return;
      completedRef.current = true;
      // Persist through the existing settings store AND write the same key
      // directly: the /dora route reads pathfinder_settings on mount, and
      // React state updates are not guaranteed to flush before navigation.
      // A voice-completed welcome mirrors the existing /welcome "Voice
      // first" choice exactly: Dora speaks its replies through the existing
      // speech-output path (text always stays visible too). Typed and
      // chooser completions never assume voice — accessibility-first.
      const patch: Partial<Settings> = { primaryLanguage: language };
      if (viaVoice) {
        patch.doraVoiceMode = true;
        patch.interactionPreference = "voice";
      }
      update(patch);
      try {
        const raw = window.localStorage.getItem("pathfinder_settings");
        const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        current.primaryLanguage = language;
        if (viaVoice) {
          current.doraVoiceMode = true;
          current.interactionPreference = "voice";
        }
        window.localStorage.setItem("pathfinder_settings", JSON.stringify(current));
        window.localStorage.setItem(ONBOARDING_FLAG, ONBOARDING_VOICE_DONE);
      } catch {
        /* ignore */
      }
      // Dora greets in the detected language on the existing Dora surface.
      router.push("/dora");
    },
    [router, update]
  );

  const handleUtterance = useCallback(
    (text: string, source: "voice" | "typed") => {
      const trimmed = text.trim();
      if (!trimmed || completedRef.current) return;
      setHeard(trimmed);
      const detection = detectLanguage(trimmed, hintLocale);
      if (detection.confidence === "high") {
        complete(detection.language, source === "voice");
      } else {
        // Honest fallback: never guess a language.
        setPhase("fallback");
      }
    },
    [complete, hintLocale]
  );

  // One utterance arrives → detect → continue or fall back.
  useEffect(() => {
    if (transcript) handleUtterance(transcript, "voice");
  }, [transcript, handleUtterance]);

  const markWelcomed = useCallback(() => {
    try {
      window.localStorage.setItem(ONBOARDING_FLAG, ONBOARDING_VOICE_DONE);
    } catch {
      /* ignore */
    }
  }, []);

  const skip = useCallback(() => {
    markWelcomed();
    // From the gated home page, router.push("/") is a same-URL no-op that
    // never remounts it — the parent swaps to the home UI via this callback.
    onDismissed?.();
    router.push("/");
  }, [markWelcomed, onDismissed, router]);

  if (alreadyWelcomed) return null;

  const voiceAvailable = supported && online;
  const doraExpressionState: AgentExpressionState = !online
    ? "offline"
    : error
      ? "error"
      : listening
        ? "listening"
        : heard
          ? "thinking"
          : "helping";

  return (
    <section className="vb-panel welcome-card" aria-labelledby="voice-welcome-title">
      <div style={{ display: "flex", justifyContent: "center", marginBottom: "0.5rem" }}>
        <AgentExpression state={doraExpressionState} size={64} variant="hero" animated />
      </div>
      <h1 ref={headingRef} tabIndex={-1} id="voice-welcome-title" className="welcome-title">
        Welcome to PFVB
      </h1>
      <p className="vb-hint" style={{ marginTop: 0 }}>
        Dora is here to help you.
      </p>
      <p className="vb-hint">Just speak naturally.</p>
      <ul className="welcome-recommendations" aria-label="Try saying">
        {TRY_SAYING.map((phrase) => (
          <li key={phrase}>{phrase}</li>
        ))}
      </ul>

      {voiceAvailable ? (
        <>
          <button
            type="button"
            className="btn-primary btn-large"
            style={{ marginTop: "1rem" }}
            onClick={() => {
              // Microphone permission is requested HERE, by this user tap —
              // never at app open, never in the background.
              setHeard(null);
              start();
            }}
            disabled={listening}
          >
            {listening ? "Listening…" : "Talk to Dora"}
          </button>
          <p role="status" aria-live="polite" className="vb-hint">
            {listening
              ? "Listening… speak naturally in English, Hindi, Marathi, or Tamil."
              : heard
                ? `I heard: “${heard}”`
                : ""}
          </p>
          {error && (
            <p role="alert" className="vb-hint">
              {error}
            </p>
          )}
        </>
      ) : (
        <p role="status" className="vb-hint">
          {!supported
            ? "Voice input isn't available right now."
            : "You're offline — voice needs the internet. You can still type or pick a language, and PFVB's offline tools will work."}
        </p>
      )}

      <div className="cta-row" style={{ marginTop: "0.75rem" }}>
        <button
          type="button"
          className="btn-secondary btn-large"
          aria-expanded={phase === "type"}
          onClick={() => setPhase(phase === "type" ? "intro" : "type")}
        >
          Type to Dora
        </button>
        <button
          type="button"
          className="btn-secondary btn-large"
          aria-expanded={phase === "fallback"}
          onClick={() => setPhase(phase === "fallback" ? "intro" : "fallback")}
        >
          Choose Language
        </button>
      </div>

      {phase === "type" && (
        <form
          className="welcome-card"
          style={{ marginTop: "0.75rem" }}
          onSubmit={(event) => {
            event.preventDefault();
            handleUtterance(typed, "typed");
          }}
        >
          <label htmlFor="voice-welcome-typed" className="vb-hint">
            Type in any of the four languages — PFVB detects it.
          </label>
          <input
            id="voice-welcome-typed"
            type="text"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            style={{ width: "100%", marginTop: "0.35rem" }}
          />
          <button type="submit" className="btn-primary" style={{ marginTop: "0.5rem" }}>
            Continue
          </button>
        </form>
      )}

      {phase === "fallback" && (
        <div style={{ marginTop: "0.75rem" }}>
          <p className="vb-hint" role="heading" aria-level={2}>
            Which language would you like to use?
          </p>
          <LanguagePicker
            value={settings.primaryLanguage}
            onChange={(language) => complete(language, false)}
          />
        </div>
      )}

      <p className="setting-hint">
        You can change the language, text size, and accessibility options any
        time in the{" "}
        <Link href="/settings">
          Accessibility Center
        </Link>
        .{" "}
        <button
          type="button"
          className="btn-secondary"
          onClick={skip}
          style={{ marginLeft: "0.35rem" }}
        >
          Skip for now
        </button>
      </p>
    </section>
  );
}
