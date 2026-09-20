"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Language, synthesizeSpeech } from "@/lib/api";

/**
 * Cloud voice player — plays native-speaker audio (WAV from the backend's
 * Sarvam integration) instead of the browser's TTS voices.
 *
 * CRITICAL cues stop whatever is playing first; failures resolve to false so
 * the caller can fall back to the browser's speechSynthesis.
 */
export function useCloudVoice(enabled: boolean, language: Language) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const langRef = useRef(language);
  langRef.current = language;

  // Probe availability once so the UI can show the real state.
  useEffect(() => {
    let cancelled = false;
    import("@/lib/api").then(({ cloudVoiceAvailable }) =>
      cloudVoiceAvailable().then((ok) => {
        if (!cancelled) setAvailable(ok);
      })
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Release the last object URL when unmounting.
  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    },
    []
  );

  const stop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlaying(false);
  }, []);

  const play = useCallback(
    async (
      text: string,
      opts: { interrupt?: boolean; language?: Language }
    ): Promise<boolean> => {
      if (!enabledRef.current || typeof window === "undefined" || !text) {
        return false;
      }
      const lang = opts.language ?? langRef.current;
      let speech: { audio_base64: string; format: string } | null = null;
      try {
        speech = await synthesizeSpeech(text, lang);
      } catch {
        return false;
      }
      if (!speech) return false;

      if (opts.interrupt) stop();

      try {
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        const bytes = Uint8Array.from(
          atob(speech.audio_base64),
          (c) => c.charCodeAt(0)
        );
        const url = URL.createObjectURL(
          new Blob([bytes], { type: `audio/${speech.format}` })
        );
        objectUrlRef.current = url;

        const audio = new Audio(url);
        audio.volume = 1.0;
        audio.onended = () => setPlaying(false);
        audio.onerror = () => setPlaying(false);
        audioRef.current = audio;
        await audio.play();
        setPlaying(true);
        return true;
      } catch {
        // Autoplay policy or decode failure — let the caller fall back.
        return false;
      }
    },
    [stop]
  );

  return { play, stop, available, playing };
}
