"use client";

import { useEffect, useRef, useState } from "react";

import { useDora } from "@/lib/dora/useDora";
import { doraActions, DoraAction } from "@/lib/dora/actions";
import { recognitionLocale } from "@/lib/dora/i18n";
import { useSettings } from "@/lib/settings";
import { setControlActionExecutor } from "@/lib/control/dispatch";
import { BwIcon } from "@/components/icons/BwIcon";
import { AgentExpression, type AgentExpressionState } from "@/components/agent/AgentExpression";

/**
 * DoraChat — the Dora conversation surface (voice + typed in one panel).
 *
 * States are always text-first: DORA header chip shows
 * idle/listening/processing/speaking/error, the transcript is a live
 * region, and every Dora reply carries capability shortcut buttons.
 * The microphone (where the browser supports it) transcribes with the
 * user's primary language and submits on stop.
 */

// Quick chips per primary language. Labels AND utterances come from the
// same catalog so every chip lands on a real intent keyword (V2 Phase 3).
const QUICK_CHIPS: Record<string, Array<{ label: string; utterance: string }>> = {
  english: [
    { label: "What can you do?", utterance: "What can I do?" },
    { label: "Navigate", utterance: "Navigate" },
    { label: "File a complaint", utterance: "File a complaint" },
    { label: "Help", utterance: "Help" },
  ],
  hindi: [
    { label: "सब कुछ", utterance: "सब कुछ" },
    { label: "रास्ता", utterance: "रास्ता" },
    { label: "शिकायत", utterance: "शिकायत" },
    { label: "मदद", utterance: "मदद" },
  ],
  marathi: [
    { label: "सगळी साधने", utterance: "सगळी साधने" },
    { label: "रस्ता", utterance: "रस्ता" },
    { label: "तक्रार", utterance: "तक्रार" },
    { label: "मदत", utterance: "मदत" },
  ],
  tamil: [
    { label: "எல்லாம்", utterance: "எல்லாம்" },
    { label: "வழி", utterance: "வழி" },
    { label: "புகார்", utterance: "புகார்" },
    { label: "உதவி", utterance: "உதவி" },
  ],
};

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

export default function DoraChat() {
  const {
    messages,
    state,
    submit,
    runAction,
    repeatLast,
    startOver,
    cancelPending,
    continueLastFeature,
    capabilityProfile,
    interactionStrategy,
    offline,
    strings,
  } = useDora();
  const [settings] = useSettings();

  // Phase 1 control seam: when Dora is mounted, its EXISTING runAction
  // (runDoraAction + task continuity) becomes the control layer's execution
  // path. Unregistered/blocked control events never reach here.
  useEffect(() => {
    setControlActionExecutor({ runAction });
    return () => setControlActionExecutor(null);
  }, [runAction]);
  const [input, setInput] = useState("");
  const [micSupported, setMicSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  // Part A diagnostic: the EXACT raw transcript the recognizer returned.
  // Debug-gated (dev builds or pfvb_debug_voice=1 in localStorage); rendered
  // only, aria-hidden, never sent anywhere, never persisted, never logged.
  const [debugVoice, setDebugVoice] = useState(false);
  const [lastHeard, setLastHeard] = useState("");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef<string>("");
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    setMicSupported(Boolean(w.SpeechRecognition ?? w.webkitSpeechRecognition));
    try {
      setDebugVoice(
        process.env.NODE_ENV !== "production" ||
          window.localStorage.getItem("pfvb_debug_voice") === "1"
      );
    } catch {
      /* ignore */
    }
  }, []);

  // Keep the newest message visible.
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages]);

  const toggleMic = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Recognition) return;
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const recognition = new Recognition();
    // A fresh session clears any previous failure note.
    setMicError(null);
    // Recognition locale follows the user's primary language (V2 Phase 3).
    recognition.lang = recognitionLocale(settings.primaryLanguage);
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const heard = event.results[event.results.length - 1][0].transcript;
      transcriptRef.current = heard;
      // Diagnostic capture — render-only, see debugVoice note above.
      setLastHeard(heard);
    };
    recognition.onerror = () => {
      // Resilience (V2 Phase 5): recognition failures surface with a next
      // step — the user can retry, or simply type / use the quick chips.
      setMicError("Voice input had a problem. Try again, or type below.");
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
      const transcript = transcriptRef.current.trim();
      transcriptRef.current = "";
      if (transcript) submit(transcript);
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const text = input;
    setInput("");
    submit(text);
  };

  const voiceOffered = capabilityProfile.voiceInput === "available" && micSupported;
  const stateLabel =
    offline
      ? "Offline"
      : listening
        ? "Listening"
        : state === "processing"
          ? "Thinking"
          : state === "speaking"
            ? "Speaking"
            : state === "error"
              ? "Connection problem"
              : "Ready";

  const agentExpressionState: AgentExpressionState = offline
    ? "offline"
    : micError || state === "error"
      ? "error"
      : listening
        ? "listening"
        : state === "processing"
          ? "thinking"
          : state === "speaking"
            ? "speaking"
            : "idle";

  return (
    <section className="dora-panel" aria-label="Dora assistant">
      <div className="dora-head">
        <AgentExpression state={agentExpressionState} size={32} animated />
        <span className="dora-name" aria-hidden="true">
          HELLO DORA
        </span>
        <span
          className={`dora-state ${offline ? "dora-offline" : `dora-${state === "idle" ? "ready" : state}`}`}
          role="status"
        >
          {stateLabel}
        </span>
      </div>

      <div className="dora-body" ref={logRef} aria-live="polite" aria-label="Conversation">
        {messages.map((message, index) => (
          <div key={index} className={`dora-msg ${message.role === "user" ? "dora-msg-user" : "dora-msg-dora"}`}>
            {message.role === "dora" ? (
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <AgentExpression
                  state={message.actions && message.actions.length > 0 ? "helping" : "explaining"}
                  size={24}
                  animated={false}
                  style={{ marginTop: 2 }}
                />
                <div style={{ flex: 1 }}>{message.text}</div>
              </div>
            ) : (
              message.text
            )}
            {message.actions && message.actions.length > 0 && (
              <div className="dora-msg-actions">
                {message.actions.map((action: DoraAction, actionIndex: number) => (
                  <button
                    key={actionIndex}
                    type="button"
                    className="btn-secondary"
                    onClick={() => runAction(action)}
                  >
                    {actionLabel(action)}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="dora-chips" aria-label="Quick phrases and controls">
        {/* Task continuity controls (V2 Phase 8): visible, text-first, and
            never blocking the input row below. */}
        <button type="button" className="dora-chip" onClick={startOver}>
          Start over
        </button>
        <button type="button" className="dora-chip" onClick={continueLastFeature}>
          Continue
        </button>
        {/* Repeat speaks the last reply for voice users; text users always
            have the full transcript on screen. */}
        {settings.doraVoiceMode && (
          <button type="button" className="dora-chip" onClick={repeatLast}>
            Repeat
          </button>
        )}
        {(QUICK_CHIPS[settings.primaryLanguage] ?? QUICK_CHIPS.english).map((chip) => (
          <button
            key={chip.label}
            type="button"
            className="dora-chip"
            onClick={() => submit(chip.utterance)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <form className="dora-input-row" onSubmit={onSubmit}>
        {/* Honest voice availability: the mic is only offered when the
            capability engine confirms voice input APIs exist (Phase 2). */}
        {voiceOffered && (
          <button
            type="button"
            className={`dora-send ${listening ? "dora-mic-live" : ""}`}
            onClick={toggleMic}
            aria-label={listening ? "Stop listening" : "Speak to Dora"}
            aria-pressed={listening}
          >
            {listening ? <BwIcon name="stop" size={16} /> : <BwIcon name="mic" size={16} />}
          </button>
        )}
        {micError && (
          <span className="dora-mic-error" role="alert">
            {micError}
          </span>
        )}
        {debugVoice && (
          <div
            className="dora-debug"
            aria-hidden="true"
            style={{ width: "100%", fontSize: "0.75em", opacity: 0.7 }}
          >
            Diagnostic (debug) · recognizer: {recognitionLocale(settings.primaryLanguage)} ·
            raw transcript: &quot;{lastHeard || "—"}&quot;
          </div>
        )}
        <input
          className="dora-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={listening ? strings.inputPlaceholderListening : strings.inputPlaceholder}
          aria-label="Type to Dora"
          maxLength={500}
        />
        <button type="submit" className="dora-send" aria-label="Send to Dora" disabled={!input.trim()}>
          ➤
        </button>
      </form>
    </section>
  );
}

function actionLabel(action: DoraAction): string {
  switch (action.type) {
    case "navigate_to":
      return "Start Navigating";
    case "start_grievance":
      return "File a complaint";
    case "open_sos":
      return "Emergency help";
    case "open_assist":
      return "All tools";
    case "open_settings":
    case "change_setting":
      return "Open settings";
    case "show_help":
      return "Help";
    case "read_page_aloud":
      return "Read aloud";
    case "repeat_last":
      return "Repeat";
    case "stop_speech":
      return "Stop";
    case "go_back":
      return "Go back";
    case "change_language":
      return "Change language";
    case "open_feature":
      return "Open";
    default:
      return "Open";
  }
}
