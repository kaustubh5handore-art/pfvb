"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { ACCESS_MENU, ACCESS_CONTROL_WORDS } from "@/lib/accessMenu";
import { vibrate, vibrateCount } from "@/lib/haptics";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";

/**
 * useAccessAssistant — the blind user's front door to PFVB.
 *
 * Loop: announce the menu → listen → match a destination keyword (English or
 * Hindi) → confirm with vibration + speech → route. "Repeat" re-announces,
 * "stop" ends the loop, an unmatched transcript says what it heard and
 * re-opens listening. The visual twin of this menu lives on /access, so the
 * same AccessMenuItem list drives voice, sight, and the vibration counts.
 *
 * Listening pauses while PFVB itself is speaking (mic self-hearing guard).
 */

export function useAccessAssistant(
  language: "hindi" | "english",
  enabled: boolean
) {
  const router = useRouter();
  const { speak, unlockSpeech, speaking } = useVoiceOutput(language);
  const { transcript, listening, supported, start, stop, error } = useSpeechInput(
    language === "hindi" ? "hi-IN" : "en-IN"
  );

  const [lastHeard, setLastHeard] = useState("");
  const [lastMatch, setLastMatch] = useState<string | null>(null);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const speakingRef = useRef(speaking);
  speakingRef.current = speaking;
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const startRef = useRef(start);
  startRef.current = start;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const speakRef = useRef(speak);
  speakRef.current = speak;

  const announceMenu = useCallback(() => {
    const items = ACCESS_MENU.map(
      (item, i) =>
        `${i + 1}. ${language === "hindi" ? item.label : item.spoken}`
    ).join(". ");
    const intro =
      language === "hindi"
        ? "पीएफवीबी में आपका स्वागत है। कहिए: "
        : "Welcome to PFVB. Say: ";
    const outro =
      language === "hindi"
        ? ". फिर से सुनने के लिए कहिए फिर। बंद करने के लिए कहिए बंद।"
        : ". Say repeat to hear this again. Say stop to exit.";
    speakRef.current(intro + items + outro, "normal");
  }, [language]);

  const restartListeningSoon = useCallback((delayMs: number) => {
    window.setTimeout(() => {
      if (enabledRef.current && !speakingRef.current) startRef.current();
    }, delayMs);
  }, []);

  const processTranscript = useCallback(
    (text: string) => {
      const lower = text.toLowerCase();
      setLastHeard(text);
      if (!lower.trim()) return;

      const hits = (words: string[]) => words.some((w) => lower.includes(w));

      if (hits(ACCESS_CONTROL_WORDS.stop)) {
        vibrate("clear");
        speakRef.current(
          language === "hindi" ? "बंद कर रहा हूँ।" : "Stopping.",
          "normal"
        );
        stopRef.current();
        return;
      }
      if (hits(ACCESS_CONTROL_WORDS.repeat)) {
        vibrate("menuTick");
        announceMenu();
        restartListeningSoon(400 * (ACCESS_MENU.length + 4));
        return;
      }

      const index = ACCESS_MENU.findIndex((item) =>
        item.keywords.some((k) => lower.includes(k.toLowerCase()))
      );
      if (index !== -1) {
        const item = ACCESS_MENU[index];
        setLastMatch(item.label);
        vibrateCount(index + 1);
        speakRef.current(
          (language === "hindi" ? "खोल रहा हूँ: " : "Opening ") + item.label,
          "normal"
        );
        vibrate("confirm");
        window.setTimeout(() => router.push(item.route), 900);
        return;
      }

      // No match — say what we heard, then listen again.
      speakRef.current(
        language === "hindi"
          ? `मैंने सुना: ${text}. फिर से मेनू के लिए कहिए फिर।`
          : `I heard: ${text}. Say repeat for the menu.`,
        "normal"
      );
      restartListeningSoon(2500);
    },
    [announceMenu, language, restartListeningSoon, router]
  );

  // React to each new final transcript.
  useEffect(() => {
    if (transcript) processTranscript(transcript);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcript]);

  // Start / stop with the enabled flag; announce on first start.
  useEffect(() => {
    if (enabled) {
      unlockSpeech();
      announceMenu();
      restartListeningSoon(400 * (ACCESS_MENU.length + 4));
    } else {
      stopRef.current();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return {
    listening,
    supported,
    micError: error,
    lastHeard,
    lastMatch,
    announceMenu,
  };
}
