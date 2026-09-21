"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 300;

function levenshtein(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const m = s.length;
  const n = t.length;
  const dp: number[] = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prevDiag = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prevDiag + (s[i - 1] === t[j - 1] ? 0 : 1)
      );
      prevDiag = temp;
    }
  }
  return dp[n];
}

function fuzzyContains(transcriptWords: string[], target: string, maxDistance: number): boolean {
  for (let i = 0; i < transcriptWords.length; i++) {
    if (levenshtein(transcriptWords[i], target) <= maxDistance) return true;
    if (i + 1 < transcriptWords.length) {
      const joined = transcriptWords[i] + transcriptWords[i + 1];
      if (levenshtein(joined, target) <= maxDistance) return true;
    }
  }
  return false;
}

export interface VoiceCommand {
  keywords: string[];
  action: () => void;
  description: string;
}

export interface VoiceCommandsOptions {
  enabled: boolean;
  language: string;
  wakeWords: string[];
  commands: VoiceCommand[];
  isOutputPlaying?: boolean;
}

interface MinimalSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
}

const WAKE_WORD_FUZZY_DISTANCE = 2;

export function useVoiceCommands({
  enabled,
  language,
  wakeWords,
  commands,
  isOutputPlaying = false,
}: VoiceCommandsOptions) {
  const [listening, setListening] = useState(false);
  const [lastHeard, setLastHeard] = useState("");
  const [lastCommand, setLastCommand] = useState<string | null>(null);

  const recognitionRef = useRef<MinimalSpeechRecognition | null>(null);
  const isActiveRef = useRef(false);

  const processTranscript = useCallback(
    (transcript: string) => {
      setLastHeard(transcript);
      const words = transcript.toLowerCase().split(/\s+/).filter(Boolean);

      const heardWake = wakeWords.some((w) => fuzzyContains(words, w, WAKE_WORD_FUZZY_DISTANCE));
      if (!heardWake) return;

      const lower = transcript.toLowerCase();
      for (const cmd of commands) {
        if (cmd.keywords.some((k) => lower.includes(k.toLowerCase()))) {
          setLastCommand(cmd.description);
          cmd.action();
          return;
        }
      }
    },
    [wakeWords, commands]
  );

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
      SpeechRecognition?: new () => MinimalSpeechRecognition;
      webkitSpeechRecognition?: new () => MinimalSpeechRecognition;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor || isActiveRef.current) return;

    const recognition = new Ctor();
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = false;

    recognition.onresult = (event: any) => {
      const last = event.results[event.results.length - 1];
      processTranscript(last[0].transcript);
    };
    recognition.onerror = () => {
      isActiveRef.current = false;
      setListening(false);
    };
    recognition.onend = () => {
      isActiveRef.current = false;
      setListening(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
    isActiveRef.current = true;
    setListening(true);
  }, [language, processTranscript]);

  useEffect(() => {
    if (!enabled) {
      stopRecognizer();
      return;
    }

    const poll = setInterval(() => {
      const ttsSpeaking = !!window.speechSynthesis?.speaking || isOutputPlaying;
      const shouldListen = enabled && !ttsSpeaking;

      if (shouldListen && !isActiveRef.current) {
        startRecognizer();
      } else if (!shouldListen && isActiveRef.current) {
        stopRecognizer();
      }
    }, POLL_MS);

    return () => {
      clearInterval(poll);
      stopRecognizer();
    };
  }, [enabled, isOutputPlaying, startRecognizer, stopRecognizer]);

  return { listening, lastHeard, lastCommand };
}
