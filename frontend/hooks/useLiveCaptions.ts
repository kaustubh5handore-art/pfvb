"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useLiveCaptions - real-time speech-to-text captions for Deaf and
 * hard-of-hearing users. Continuous browser speech recognition with
 * interimResults enabled (unlike useSpeechInput, which waits for finals),
 * so text appears while the person is still talking.
 *
 * Same single-authority design as useVoiceCommands: a poll loop decides
 * when to (re)start the recognizer; `onend` deliberately does not restart,
 * so there is never a race between two triggers. Chrome auto-ends the
 * recognizer periodically — the poll simply starts a fresh one.
 */

const POLL_MS = 300;
const MAX_FINAL_LINES = 8;
const INTERIM_IDLE_CLEAR_MS = 4000;

export interface LiveCaptionsOptions {
  enabled: boolean;
  /** BCP-47 locale, e.g. "en-IN". */
  language: string;
}

export function useLiveCaptions({ enabled, language }: LiveCaptionsOptions) {
  const [finalLines, setFinalLines] = useState<string[]>([]);
  const [interim, setInterim] = useState("");
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const recognitionRef = useRef<MinimalRecognition | null>(null);
  const isActiveRef = useRef(false);
  const micBlockedRef = useRef(false);
  const interimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const langRef = useRef(language);
  langRef.current = language;

  const stopRecognizer = useCallback(() => {
    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    isActiveRef.current = false;
    setListening(false);
  }, []);

  const startRecognizer = useCallback(() => {
    const w = window as unknown as {
      SpeechRecognition?: new () => MinimalRecognition;
      webkitSpeechRecognition?: new () => MinimalRecognition;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor || isActiveRef.current || micBlockedRef.current) return;

    const recognition = new Ctor();
    recognition.lang = langRef.current;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event: any) => {
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) {
          const text = String(res[0].transcript).trim();
          if (text) {
            setFinalLines((lines) => [...lines, text].slice(-MAX_FINAL_LINES));
          }
        } else {
          interimText += String(res[0].transcript);
        }
      }
      setInterim(interimText.trim());
      if (interimTimerRef.current) clearTimeout(interimTimerRef.current);
      // Stale interim text is confusing as a caption — drop it if the
      // speaker pauses and the recognizer never finalises it.
      interimTimerRef.current = setTimeout(() => setInterim(""), INTERIM_IDLE_CLEAR_MS);
    };
    recognition.onerror = (event: any) => {
      isActiveRef.current = false;
      setListening(false);
      if (
        event?.error === "not-allowed" ||
        event?.error === "service-not-allowed"
      ) {
        micBlockedRef.current = true;
        setMicError(
          "Microphone is blocked. Allow mic access in the browser, then start again."
        );
      }
    };
    recognition.onend = () => {
      isActiveRef.current = false;
      setListening(false);
      // Deliberately NOT restarting here — the poll loop is the single
      // authority that decides when to start a fresh recognizer.
    };

    recognitionRef.current = recognition;
    recognition.start();
    isActiveRef.current = true;
    setListening(true);
  }, []);

  useEffect(() => {
    if (!enabled) {
      stopRecognizer();
      micBlockedRef.current = false;
      setMicError(null);
      return;
    }

    const poll = setInterval(() => {
      if (!isActiveRef.current && !micBlockedRef.current) {
        startRecognizer();
      }
    }, POLL_MS);

    return () => {
      clearInterval(poll);
      if (interimTimerRef.current) clearTimeout(interimTimerRef.current);
      stopRecognizer();
    };
  }, [enabled, startRecognizer, stopRecognizer]);

  const clear = useCallback(() => {
    setFinalLines([]);
    setInterim("");
  }, []);

  return { finalLines, interim, listening, micError, clear };
}

interface MinimalRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
}
