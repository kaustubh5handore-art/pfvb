"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { askQuestion } from "@/lib/voicebridgeApi";
import { guideFor } from "@/lib/dora/context";
import { getDoraIntro } from "@/lib/dora/intro";
import { doraActions, DoraAction, DoraActionContext, DoraSettingKey, runDoraAction } from "@/lib/dora/actions";
import { matchIntent } from "@/lib/dora/intents";
import { getActiveTask, matchTaskHandler } from "@/lib/dora/activeTask";
import { doraStrings, DoraStrings, pickVoice } from "@/lib/dora/i18n";
import { Settings, useSettings } from "@/lib/settings";
import { CapabilityProfile, getCapabilityProfile, getInteractionStrategy } from "@/lib/capabilities";

export interface DoraMessage {
  role: "dora" | "user";
  text: string;
  /** Capability shortcuts attached to a Dora reply. */
  actions?: DoraAction[];
}

export type DoraState = "idle" | "listening" | "processing" | "speaking" | "error";

/**
 * The Dora brain — shared by the chat panel and the voice bar.
 *
 * Pipeline for every user utterance:
 *   1. deterministic intent match (typed registry — safe actions only)
 *   2. no match → existing /api/ask (Gemini, safety-wrapped) for a real
 *      answer; never a fabricated capability
 *
 * Multilingual (V2 Phase 3): fixed Dora strings come from the catalog for
 * the user's primaryLanguage; Ask is called with the same language so
 * answers localize when the backend content supports it. Spoken output
 * follows the user's chosen voice, auto-matched to the primary language
 * when the runtime exposes one.
 */
/** Resolve the adaptive Dora opening greeting for the given settings. */
function resolveDoraGreeting(settings: Settings): string {
  const profile = getCapabilityProfile(settings);
  const intro = getDoraIntro(profile, profile.online === "available");
  const localized = doraStrings(settings.primaryLanguage);
  if (intro.variant === "offline") return localized.offline;
  if (intro.variant === "no-voice") return localized.greetingNoVoice;
  if (intro.variant === "voice") return localized.greetingVoice;
  return localized.greetingText;
}

export function useDora() {
  const router = useRouter();
  const [settings, update] = useSettings();
  const strings: DoraStrings = doraStrings(settings.primaryLanguage);
  const [messages, setMessages] = useState<DoraMessage[]>(() => {
    // Stable initial SSR greeting matches client initial hydration
    const localized = doraStrings(readStoredPrimaryLanguage());
    return [
      {
        role: "dora" as const,
        text: localized.greetingText,
        actions: [
          doraActions.navigateTo(),
          doraActions.openAssist(),
          doraActions.showHelp(),
        ],
      },
    ];
  });

  // Client-side adaptive greeting refinement if offline or no-voice
  useEffect(() => {
    const greeting = resolveDoraGreeting(settings);
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].role === "dora" && prev[0].text !== greeting) {
        return [{ ...prev[0], text: greeting }];
      }
      return prev;
    });
  }, [settings]);
  const [state, setState] = useState<DoraState>("idle");
  const lastSpokenRef = useRef<string>(
    doraStrings(readStoredPrimaryLanguage()).greetingText
  );
  // Task continuity (V2 Phase 8): remember the last feature the user was
  // on so "continue" returns them there, and let "Cancel" reliably stop
  // the in-flight Ask request.
  const lastFeatureRouteRef = useRef<string | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);
  // Voice-first greeting: in voice mode Dora speaks its intro ONCE on
  // entry through the existing speak() path — the text greeting stays
  // visible for accessibility. Listening is never auto-started: the
  // microphone remains an explicit user action everywhere. The effect
  // waits for the persisted settings to load (useSettings hydrates after
  // mount), and greetedRef keeps it to a single greeting per entry.
  const greetedRef = useRef(false);
  useEffect(() => {
    if (greetedRef.current) return;
    if (!settings.doraVoiceMode) return;
    greetedRef.current = true;
    const profile = getCapabilityProfile(settings);
    if (!getInteractionStrategy(profile).speechUsable) return;
    speak(resolveDoraGreeting(settings));
    // Deliberately narrow dep: fires once when voice mode is present
    // (either hydrated from the store or enabled by the user later).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.doraVoiceMode]);

  const speak = useCallback(
    (text: string) => {
      lastSpokenRef.current = text;
      // Voice announcements happen only in voice-first mode (the user's
      // explicit onboarding choice). The capability engine additionally
      // guards the state machine: no spoken output available → never
      // enter the Speaking state (the text reply is always the fallback).
      const profile = getCapabilityProfile(settings);
      const speechUsable = getInteractionStrategy(profile).speechUsable;
      if (!settings.doraVoiceMode || !speechUsable || typeof window === "undefined") return;
      if (!("speechSynthesis" in window)) return;
      // Voice auto-match (V2 Phase 3): prefer an installed voice for the
      // user's primary language. No matching voice for a non-English
      // language → stay honest: the text reply is the channel.
      const voices = window.speechSynthesis.getVoices();
      const matched = pickVoice(voices, settings.primaryLanguage, settings.voiceURI);
      if (matched.voiceURI === null && settings.primaryLanguage !== "english") return;
      const voice = matched.voiceURI
        ? voices.find((v) => v.voiceURI === matched.voiceURI)
        : undefined;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = settings.speechRate;
      if (voice) utterance.voice = voice;
      utterance.onend = () => setState((s) => (s === "speaking" ? "idle" : s));
      window.speechSynthesis.speak(utterance);
      setState("speaking");
    },
    [settings]
  );

  const pushDora = useCallback((text: string, actions?: DoraAction[]) => {
    setMessages((prev) => [...prev, { role: "dora", text, actions }]);
  }, []);

  // Task-continuity controls (V2 Phase 8) — declared before actionContext
  // so the context object can reference them safely.
  const startOver = useCallback(() => {
    askAbortRef.current?.abort();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    const profile = getCapabilityProfile();
    const intro = getDoraIntro(profile, profile.online === "available");
    const localized = doraStrings(readStoredPrimaryLanguage());
    const greeting =
      intro.variant === "offline"
        ? localized.offline
        : intro.variant === "no-voice"
          ? localized.greetingNoVoice
          : intro.variant === "voice"
            ? localized.greetingVoice
            : localized.greetingText;
    setMessages([
      { role: "dora", text: greeting, actions: [doraActions.openAssist(), doraActions.showHelp()] },
    ]);
    setState("idle");
  }, []);

  const cancelPending = useCallback(() => {
    askAbortRef.current?.abort();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setState("idle");
  }, []);

  const continueLastFeature = useCallback(() => {
    router.push(lastFeatureRouteRef.current ?? "/assist");
  }, [router]);

  const actionContext: DoraActionContext = {
    push: (route) => router.push(route),
    back: () => router.back(),
    setSetting: (key: DoraSettingKey, value: boolean | string | number) => {
      update({ [key]: value } as Partial<Settings>);
    },
    readPageAloud: () => {
      const text = document.querySelector("main")?.innerText?.trim();
      if (!text) return;
      speak(text.slice(0, 1200));
    },
    repeatLast: () => speak(lastSpokenRef.current),
    stopSpeech: () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setState("idle");
    },
    startOver,
    cancelPending,
    continueLastFeature,
    showHelp: () => {
      const guide = guideFor(window.location.pathname);
      const message = `You are on ${guide.screenName}. ${guide.purpose} ${guide.steps.join(" ")}`;
      pushDora(message, guide.actions);
      speak(message);
    },
  };

  const runAction = useCallback(
    (action: DoraAction) => {
      // Task continuity: remember feature destinations so "continue" can
      // return the user to their last tool (Dora's own surface excluded).
      if (action.route && action.route !== "/dora") {
        lastFeatureRouteRef.current = action.route;
      }
      runDoraAction(action, actionContext);
    },
    // actionContext closes over router/settings — rebuilt per render is fine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [router, settings, update]
  );


  const submit = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;
      setMessages((prev) => [...prev, { role: "user", text }]);
      setState("processing");

      const globalAction = matchIntent(text);

      // Phase B — ACTIVE TASK CHECK: a running feature (e.g. Guided
      // Journey) registered deterministic handlers; they win over the
      // global pipeline EXCEPT for safety intents (SOS always first).
      const task = getActiveTask();
      const taskHandler =
        task && globalAction?.type !== "open_sos"
          ? matchTaskHandler(task, text)
          : null;
      if (task && taskHandler) {
        taskHandler.run();
        pushDora(`${task.label} · ${taskHandler.description}`);
        setState("idle");
        return;
      }

      if (globalAction) {
        // Deterministic, typed action — describe it honestly (localized),
        // then run it. No retries, no fabricated capabilities.
        const byType: Partial<Record<DoraAction["type"], string>> = {
          navigate_to: strings.opened,
          start_grievance: strings.grievanceOpened,
          open_sos: strings.sosOpened,
          open_settings: strings.settingsOpened,
          open_feature: strings.opened,
          open_assist: strings.opened,
          read_page_aloud: strings.readAloud,
          repeat_last: strings.repeatLast,
          stop_speech: strings.stopped,
          go_back: strings.goingBack,
          change_setting: strings.settingDone,
          change_language: strings.settingsOpened,
        };
        const description =
          globalAction.type === "show_help" ? "" : byType[globalAction.type] ?? strings.opened;
        runAction(globalAction);
        setState("idle");
        if (description) {
          pushDora(description, globalAction.route ? [doraActions.openFeature(globalAction.route)] : undefined);
          speak(description);
        }
        return;
      }

      // No deterministic intent → real question → existing Ask endpoint,
      // asked in the user's primary language so answers localize when the
      // backend content supports it.
      // No deterministic intent → real question → existing Ask endpoint,
      // asked in the user's primary language so answers localize when the
      // backend content supports it. Cancellable (V2 Phase 8): "Cancel"
      // reliably stops the pending request without an error message.
      const controller = new AbortController();
      askAbortRef.current = controller;
      try {
        const answer = await askQuestion(text, settings.primaryLanguage, controller.signal);
        pushDora(answer.answer, [doraActions.openAssist()]);
        speak(answer.answer);
        setState("idle");
      } catch (exc) {
        if ((exc as Error)?.name === "AbortError") {
          pushDora("Cancelled.");
          setState("idle");
          return;
        }
        setState("error");
        pushDora(strings.askError, [doraActions.openAssist(), doraActions.showHelp()]);
        // Failure text is shown, not spoken by default — the transcript
        // is the accessible channel in every language.
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      strings,
      settings.primaryLanguage,
      settings.doraVoiceMode,
      settings.speechRate,
      settings.voiceURI,
      runAction,
      pushDora,
      speak,
    ]
  );

  // Capability Engine (V2 Phase 1 + Phase 2): one normalized profile
  // describing the interaction channels available right now + the user's
  // explicit preferences, resolved into Dora's interaction strategy.
  const capabilityProfile = getCapabilityProfile(settings);
  const interactionStrategy = getInteractionStrategy(capabilityProfile);

  return {
    messages,
    state,
    submit,
    runAction,
    speak,
    repeatLast: () => speak(lastSpokenRef.current),
    startOver,
    cancelPending,
    continueLastFeature,
    stopSpeaking: actionContext.stopSpeech,
    capabilityProfile,
    interactionStrategy,
    offline: capabilityProfile.online === "unavailable",
    strings,
  };
}

/** Read the persisted primary language before the hook state loads. */
function readStoredPrimaryLanguage(): Settings["primaryLanguage"] {
  try {
    const raw = localStorage.getItem("pathfinder_settings");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Settings>;
      if (parsed.primaryLanguage) return parsed.primaryLanguage;
    }
  } catch {
    /* ignore */
  }
  return "english";
}
