"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  SPEECH_LANG_MAP,
  fallbackPrefixes,
  scoreVoice,
  selectVoice,
  hasNativeVoiceFor,
  type VoiceLike,
  type VoiceLanguage,
} from "@/lib/voiceSelect";

export type DangerLevel = "critical" | "warning" | "normal" | "clear";

const LANG_MAP: Record<string, string> = SPEECH_LANG_MAP;

const PRIORITY_RANK: Record<DangerLevel, number> = {
  critical: 0,
  warning: 1,
  normal: 2,
  clear: 3,
};

interface QueuedAlert {
  text: string;
  roman?: string;
  dangerLevel: DangerLevel;
  /** Phase 17.1: invoked when this alert FINISHES speaking (or can never
   *  speak: dropped, unsupported, cancelled). Lets callers pace UI (e.g.
   *  calibration targets) on real speech completion instead of guessing. */
  onEnd?: () => void;
}

interface QueuedUtterance {
  utterance: SpeechSynthesisUtterance;
  dangerLevel: DangerLevel;
  onEnd?: () => void;
}

// Voice scoring/selection lives in lib/voiceSelect.ts — the single shared
// implementation used by this hook AND the deliver() announcer.

/**
 * Speech synthesis with a danger-priority queue and real voice matching.
 *
 * Pronunciation strategy per cue:
 * 1. If a voice exists for the target language (or a same-script fallback),
 *    speak the native-script text with that voice.
 * 2. Otherwise speak the romanised text with the best English (India) voice —
 *    "RUKO! Gaadi aa rahi hai" instead of garbled Devanagari.
 *
 * Call unlockSpeech() once from a user gesture before the first cue — many
 * mobile browsers silently drop speech synthesis without user activation.
 */
export function useVoiceOutput(
  language: string,
  rate: number = 0.9,
  preferredVoiceURI?: string | null
) {
  const [supported, setSupported] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [voicesReady, setVoicesReady] = useState(false);

  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const queueRef = useRef<QueuedUtterance[]>([]);
  const currentLevelRef = useRef<DangerLevel>("clear");
  const langRef = useRef(language);
  langRef.current = language;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const voiceURIRef = useRef(preferredVoiceURI);
  voiceURIRef.current = preferredVoiceURI;

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSupported(false);
      return;
    }
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
      if (voicesRef.current.length > 0) setVoicesReady(true);
    };
    loadVoices();
    // Voices populate asynchronously on Chrome/Android.
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    const retry = window.setInterval(loadVoices, 1000);
    const stopRetry = window.setTimeout(() => window.clearInterval(retry), 10000);

    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
      window.clearInterval(retry);
      window.clearTimeout(stopRetry);
      window.speechSynthesis.cancel();
    };
  }, []);

  const pickVoice = useCallback((targetLang: string): SpeechSynthesisVoice | null => {
    return selectVoice(voicesRef.current as VoiceLike[], targetLang as VoiceLanguage) as SpeechSynthesisVoice | null;
  }, []);

  const hasNativeVoice = useCallback(
    (targetLang: string): boolean => {
      return hasNativeVoiceFor(voicesRef.current as VoiceLike[], targetLang as VoiceLanguage);
    },
    []
  );

  const speakNext = useCallback(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const next = queueRef.current.shift();
    if (!next) {
      currentLevelRef.current = "clear";
      setSpeaking(false);
      return;
    }
    currentLevelRef.current = next.dangerLevel;
    setSpeaking(true);
    next.utterance.onend = () => {
      next.onEnd?.();
      speakNext();
    };
    next.utterance.onerror = () => {
      next.onEnd?.();
      speakNext();
    };
    window.speechSynthesis.speak(next.utterance);
  }, []);

  const buildUtterance = useCallback(
    (alert: QueuedAlert): SpeechSynthesisUtterance => {
      const target = LANG_MAP[langRef.current] ?? "hi-IN";
      const prefixes = fallbackPrefixes(langRef.current as VoiceLanguage);

      // Explicit user choice (Settings → Voice) wins over auto-matching.
      const chosen =
        voiceURIRef.current != null
          ? voicesRef.current.find((v) => v.voiceURI === voiceURIRef.current) ?? null
          : null;

      // Does the chosen/automatched voice actually speak the target language?
      const speaksTarget = chosen
        ? scoreVoice(chosen, prefixes) > 0
        : hasNativeVoice(langRef.current);
      const useNative = speaksTarget;
      const useRoman = !speaksTarget && !!alert.roman;
      const text = useRoman ? alert.roman : alert.text;

      let voice = chosen;
      let utteranceLang = chosen ? chosen.lang : target;
      if (!chosen) {
        voice = pickVoice(langRef.current);
        if (useRoman) {
          // Route the romanised text to the best Indian-English voice
          // (en-IN > en-GB > en) — correct pronunciation instead of garble.
          const englishVoice = pickVoice("english");
          if (englishVoice) {
            voice = englishVoice;
            utteranceLang = englishVoice.lang;
          } else {
            utteranceLang = "en-IN";
          }
        }
      } else if (useRoman) {
        utteranceLang = chosen.lang;
      }

      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = utteranceLang;
      }
      utterance.rate = rateRef.current;
      utterance.volume = 1.0;
      utterance.pitch = 1.0;
      return utterance;
    },
    [pickVoice, hasNativeVoice]
  );

  const speakNow = useCallback(
    (alert: QueuedAlert) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      const utterance = buildUtterance(alert);
      currentLevelRef.current = alert.dangerLevel;
      setSpeaking(true);
      utterance.onend = () => {
        alert.onEnd?.();
        speakNext();
      };
      utterance.onerror = () => {
        alert.onEnd?.();
        speakNext();
      };
      window.speechSynthesis.speak(utterance);
    },
    [buildUtterance, speakNext]
  );

  const speak = useCallback(
    (text: string, dangerLevel: DangerLevel, roman?: string, onEnd?: () => void) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) {
        // Nothing will ever speak this (no TTS / empty text): signal completion
        // immediately so speech-paced callers (Phase 17.1 calibration) never
        // wait forever for an event that can never arrive (T6).
        onEnd?.();
        return;
      }

      // CRITICAL interrupts everything else instantly.
      if (dangerLevel === "critical") {
        // Dropped utterances never fire their onEnd (they were NOT spoken —
        // firing would falsely signal completion). Speech-paced callers rely
        // on their own timeout fallback for this case.
        queueRef.current = [];
        // Chrome drops utterances spoken in the same tick as cancel() —
        // defer the replacement slightly.
        window.speechSynthesis.cancel();
        window.setTimeout(() => speakNow({ text, roman, dangerLevel, onEnd }), 60);
        return;
      }

      // CLEAR is only worth speaking when there is nothing pending.
      const queueEmpty =
        queueRef.current.length === 0 && !window.speechSynthesis.speaking;
      if (dangerLevel === "clear" && !queueEmpty) {
        onEnd?.(); // dropped: signal immediately (never spoken)
        return;
      }

      const utterance = buildUtterance({ text, roman, dangerLevel });
      queueRef.current.push({ utterance, dangerLevel, onEnd });
      queueRef.current.sort(
        (a, b) => PRIORITY_RANK[a.dangerLevel] - PRIORITY_RANK[b.dangerLevel]
      );

      if (!window.speechSynthesis.speaking) {
        speakNext();
      }
    },
    [buildUtterance, speakNext, speakNow]
  );

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      // Dropped (never-spoken) utterances fire their onEnd here so any
      // speech-paced caller (Phase 17.1 calibration) unblocks immediately
      // instead of waiting out its timeout for a completion that the
      // cancelled queue can no longer deliver.
      const dropped = queueRef.current;
      queueRef.current = [];
      window.speechSynthesis.cancel();
      for (const item of dropped) item.onEnd?.();
      currentLevelRef.current = "clear";
      setSpeaking(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOffline = () => {
      stopSpeaking();
    };
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("offline", handleOffline);
    };
  }, [stopSpeaking]);

  /** Speak a near-silent utterance from a user gesture to unlock mobile TTS. */
  const unlockSpeech = useCallback(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0.01;
    window.speechSynthesis.speak(u);
  }, []);

  return {
    speak,
    stopSpeaking,
    unlockSpeech,
    supported,
    speaking,
    voicesReady,
    nativeVoiceAvailable: voicesReady && hasNativeVoice(language),
  };
}
