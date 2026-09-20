"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useVoiceCommands - hands-free control via continuous speech recognition.
 *
 * Why this matters for PFVB specifically: a blind or low-vision user
 * walking with a cane in one hand and a phone in the other cannot easily
 * tap on-screen buttons. This lets them say "PFVB, repeat" or "PFVB, stop"
 * without touching the screen at all.
 *
 * The one real engineering trap here, solved deliberately: if the mic
 * listens continuously while PFVB is SPEAKING its own cues out loud, it
 * will pick up its own voice and can misfire commands from its own
 * output. This hook uses a single-authority poll loop (not two competing
 * triggers) that pauses listening whenever audio output is playing (the
 * caller supplies isOutputPlaying, covering BOTH browser speechSynthesis
 * and the Sarvam cloud-voice <audio> element), and only resumes once
 * PFVB has finished talking.
 *
 * A wake word ("PFVB") is required before any command is matched, so
 * ordinary ambient conversation or a stray word from a cue doesn't
 * accidentally trigger an action.
 *
 * If the mic permission is denied, the hook backs off permanently (until
 * re-enabled) instead of retrying every 300ms forever.
 */

const POLL_MS = 300;

export interface VoiceCommand {
  /** Any of these substrings appearing after the wake word triggers this command. */
  keywords: string[];
  action: () => void;
  /** Human-readable label, e.g. for a "what can I say" help list or debug HUD. */
  description: string;
}

export interface VoiceCommandsOptions {
  enabled: boolean;
  /** BCP-47 locale for recognition, e.g. "hi-IN". */
  language: string;
  wakeWords: string[];
  commands: VoiceCommand[];
  /**
   * Returns true while ANY of the app's own audio output is playing
   * (speechSynthesis OR the cloud-voice <audio> element). Listening is
   * suspended while this is true so the mic never hears PFVB's own voice.
   */
  isOutputPlaying?: () => boolean;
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

export function useVoiceCommands({
  enabled,
  language,
  wakeWords,
  commands,
  isOutputPlaying,
}: VoiceCommandsOptions) {
  const [listening, setListening] = useState(false);
  const [lastHeard, setLastHeard] = useState("");
  const [lastCommand, setLastCommand] = useState<string | null>(null);

  const recognitionRef = useRef<MinimalSpeechRecognition | null>(null);
  const isActiveRef = useRef(false); // true iff a recognizer instance is currently actually running
  const micBlockedRef = useRef(false); // permission denied — back off permanently until re-enabled
  const isOutputPlayingRef = useRef(isOutputPlaying);
  isOutputPlayingRef.current = isOutputPlaying;

  const processTranscript = useCallback(
    (transcript: string) => {
      const lower = transcript.toLowerCase();
      setLastHeard(transcript);

      const heardWake = wakeWords.some((w) => lower.includes(w.toLowerCase()));
      if (!heardWake) return;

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
      // Detach onend before manually stopping, so the browser's own end
      // event doesn't race against this function's state updates.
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
    if (!Ctor || isActiveRef.current || micBlockedRef.current) return;

    const recognition = new Ctor();
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = false;

    recognition.onresult = (event: any) => {
      const last = event.results[event.results.length - 1];
      processTranscript(last[0].transcript);
    };
    recognition.onerror = (event: any) => {
      isActiveRef.current = false;
      setListening(false);
      if (
        event?.error === "not-allowed" ||
        event?.error === "service-not-allowed"
      ) {
        // Mic permission denied — retrying every poll would just spam the
        // browser with permission prompts. Back off until re-enabled.
        micBlockedRef.current = true;
      }
    };
    recognition.onend = () => {
      isActiveRef.current = false;
      setListening(false);
      // Deliberately NOT restarting here. The poll loop below is the
      // single authority deciding whether to (re)start - if onend also
      // tried to restart, two competing triggers could both call start()
      // and create duplicate recognizer instances.
    };

    recognitionRef.current = recognition;
    recognition.start();
    isActiveRef.current = true;
    setListening(true);
  }, [language, processTranscript]);

  useEffect(() => {
    if (!enabled) {
      stopRecognizer();
      micBlockedRef.current = false; // re-enabled → give the mic another chance
      return;
    }

    const poll = setInterval(() => {
      const ttsSpeaking = !!window.speechSynthesis?.speaking;
      const outputPlaying = ttsSpeaking || (isOutputPlayingRef.current?.() ?? false);
      const shouldListen = enabled && !outputPlaying && !micBlockedRef.current;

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
  }, [enabled, startRecognizer, stopRecognizer]);

  return { listening, lastHeard, lastCommand };
}
