"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { askQuestion } from "@/lib/voicebridgeApi";
import { guideFor } from "@/lib/dora/context";
import { getDoraIntro } from "@/lib/dora/intro";
import {
  doraActions,
  DoraAction,
  DoraActionContext,
  DoraSettingKey,
  runDoraAction,
} from "@/lib/dora/actions";
import { matchIntent } from "@/lib/dora/intents";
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
 * Responses are shown as text; spoken aloud when Dora voice mode is on
 * (or on explicit "repeat").
 */
export function useDora() {
  const router = useRouter();
  const [settings, update] = useSettings();
  const [messages, setMessages] = useState<DoraMessage[]>(() => {
    // Adaptive intro (V2 Phase 2): the first Dora message reflects the
    // resolved capability profile + strategy for THIS device.
    const profile = getCapabilityProfile();
    const intro = getDoraIntro(profile, profile.online === "available");
    return [
      {
        role: "dora" as const,
        text: intro.greeting,
        actions: [
          doraActions.navigateTo(),
          doraActions.openAssist(),
          doraActions.showHelp(),
        ],
      },
    ];
  });
  const [state, setState] = useState<DoraState>("idle");
  const [offline, setOffline] = useState(
    getCapabilityProfile().online === "unavailable"
  );
  const lastSpokenRef = useRef<string>(
    "Hi, I'm Dora. Tell me what you need."
  );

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
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = settings.speechRate;
      if (settings.voiceURI) {
        const voice = window.speechSynthesis
          .getVoices()
          .find((v) => v.voiceURI === settings.voiceURI);
        if (voice) utterance.voice = voice;
      }
      utterance.onend = () => setState((s) => (s === "speaking" ? "idle" : s));
      window.speechSynthesis.speak(utterance);
      setState("speaking");
    },
    [settings.doraVoiceMode, settings.speechRate, settings.voiceURI]
  );

  const pushDora = useCallback((text: string, actions?: DoraAction[]) => {
    setMessages((prev) => [...prev, { role: "dora", text, actions }]);
  }, []);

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
    showHelp: () => {
      const guide = guideFor(window.location.pathname);
      const message = `You are on ${guide.screenName}. ${guide.purpose} ${guide.steps.join(" ")}`;
      pushDora(message, guide.actions);
      speak(message);
    },
  };

  const runAction = useCallback(
    (action: DoraAction) => {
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

      const action = matchIntent(text);
      if (action) {
        // Deterministic, typed action — describe it honestly, then run it.
        const descriptions: Partial<Record<DoraAction["type"], string>> = {
          navigate_to: "Opening Navigation — point your camera ahead and I'll describe the path.",
          start_grievance: "Sure, I'll guide you through it. The complaint page has your history and the review step.",
          open_sos: "Opening emergency help. Your contacts and 112 are one tap away — nothing is sent automatically.",
          open_feature: "Opening it for you.",
          open_assist: "Here is everything PFVB can do, grouped by what it solves.",
          open_settings: "Opening the Accessibility Center.",
          read_page_aloud: "Reading this page aloud.",
          repeat_last: "Repeating my last message.",
          stop_speech: "Stopped.",
          show_help: "",
          go_back: "Going back.",
          change_setting: "Done — the setting is applied across PFVB.",
          change_language: "Opening the Accessibility Center — language is set there.",
        };
        const description =
          action.type === "show_help" ? "" : descriptions[action.type] ?? "Done.";
        runAction(action);
        setState("idle");
        if (description) {
          pushDora(description, action.route ? [doraActions.openFeature(action.route)] : undefined);
          speak(description);
        }
        return;
      }

      // No deterministic intent → real question → existing Ask endpoint.
      try {
        const answer = await askQuestion(text, settings.primaryLanguage);
        pushDora(answer.answer, [doraActions.openAssist()]);
        speak(answer.answer);
        setState("idle");
      } catch {
        setState("error");
        const message =
          "I couldn't reach PFVB's assistant just now. Your words were not lost — try again in a moment, or use the tools from the menu.";
        pushDora(message, [doraActions.openAssist(), doraActions.showHelp()]);
        // Errors are not spoken by default — text + actions are available.
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.primaryLanguage, settings.doraVoiceMode, settings.speechRate, settings.voiceURI, runAction, pushDora, speak]
  );

  // Dora greets returning voice-first users once per mount.
  useEffect(() => {
    if (settings.doraVoiceMode) {
      speak("Welcome back. I'm ready. What would you like to do?");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    stopSpeaking: actionContext.stopSpeech,
    capabilityProfile,
    interactionStrategy,
    offline,
  };
}
