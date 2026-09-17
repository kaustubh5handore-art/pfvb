"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type DangerLevel = "critical" | "warning" | "normal" | "clear";

const LANG_MAP: Record<string, string> = {
  hindi: "hi-IN",
  marathi: "mr-IN",
  tamil: "ta-IN",
  english: "en-IN",
};

// Voice search order per app language. Marathi/Tamil voices are missing on
// many platforms; Hindi (same Devanagari script) is a decent intermediate,
// and the caller falls back to the romanised cue + Indian English voice
// when nothing matches.
const VOICE_FALLBACKS: Record<string, string[]> = {
  hindi: ["hi-IN", "hi"],
  marathi: ["mr-IN", "mr", "hi-IN", "hi"],
  tamil: ["ta-IN", "ta"],
  english: ["en-IN", "en-IN", "en-GB", "en"],
};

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
}

interface QueuedUtterance {
  utterance: SpeechSynthesisUtterance;
  dangerLevel: DangerLevel;
}

function scoreVoice(voice: SpeechSynthesisVoice, prefixes: string[]): number {
  const lang = voice.lang.replace("_", "-").toLowerCase();
  for (let i = 0; i < prefixes.length; i++) {
    const p = prefixes[i].toLowerCase();
    if (lang === p) return 100 - i;
    if (lang.startsWith(p + "-") || lang.startsWith(p + "_")) return 80 - i;
  }
  return -1;
}

function preferLocal(voice: SpeechSynthesisVoice): number {
  // Prefer Google/Microsoft network voices — they pronounce Indic languages best.
  const name = voice.name.toLowerCase();
  if (name.includes("google")) return 10;
  if (name.includes("microsoft")) return 6;
  return 0;
}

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
    const prefixes = VOICE_FALLBACKS[targetLang] ?? ["en-IN", "en"];
    let best: SpeechSynthesisVoice | null = null;
    let bestScore = -1;
    for (const voice of voicesRef.current) {
      const s = scoreVoice(voice, prefixes);
      if (s > 0) {
        const total = s + preferLocal(voice) * 0.01;
        if (total > bestScore) {
          bestScore = total;
          best = voice;
        }
      }
    }
    return best;
  }, []);

  const hasNativeVoice = useCallback(
    (targetLang: string): boolean => {
      const prefixes = VOICE_FALLBACKS[targetLang] ?? ["en"];
      // The first two entries are the true native codes; anything after is a
      // same-script approximation that still counts as native pronunciation.
      return voicesRef.current.some((v) => scoreVoice(v, prefixes) > 0);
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
    next.utterance.onend = () => speakNext();
    next.utterance.onerror = () => speakNext();
    window.speechSynthesis.speak(next.utterance);
  }, []);

  const buildUtterance = useCallback(
    (alert: QueuedAlert): SpeechSynthesisUtterance => {
      const target = LANG_MAP[langRef.current] ?? "hi-IN";
      const prefixes = VOICE_FALLBACKS[langRef.current] ?? ["en"];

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
      utterance.onend = () => speakNext();
      utterance.onerror = () => speakNext();
      window.speechSynthesis.speak(utterance);
    },
    [buildUtterance, speakNext]
  );

  const speak = useCallback(
    (text: string, dangerLevel: DangerLevel, roman?: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) {
        return;
      }

      // CRITICAL interrupts everything else instantly.
      if (dangerLevel === "critical") {
        queueRef.current = [];
        // Chrome drops utterances spoken in the same tick as cancel() —
        // defer the replacement slightly.
        window.speechSynthesis.cancel();
        window.setTimeout(() => speakNow({ text, roman, dangerLevel }), 60);
        return;
      }

      // CLEAR is only worth speaking when there is nothing pending.
      const queueEmpty =
        queueRef.current.length === 0 && !window.speechSynthesis.speaking;
      if (dangerLevel === "clear" && !queueEmpty) return;

      const utterance = buildUtterance({ text, roman, dangerLevel });
      queueRef.current.push({ utterance, dangerLevel });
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
      queueRef.current = [];
      window.speechSynthesis.cancel();
      currentLevelRef.current = "clear";
      setSpeaking(false);
    }
  }, []);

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
