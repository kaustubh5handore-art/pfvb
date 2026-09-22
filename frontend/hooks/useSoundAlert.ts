"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * useSoundAlert - a fast, local, non-AI "loud sound near you" detector for
 * Deaf and hard-of-hearing users. The microphone feed is analysed with pure
 * signal processing (RMS loudness + an adaptive statistical threshold, the
 * same approach as the motion pre-alert) - no model, no API call.
 *
 * Honest scope: it does NOT identify WHAT the sound is. It says "a loud
 * sound happened just now" and whether it was a sharp burst (doorbell,
 * knock, dropped object) or sustained (alarm, horn, shouting) - a visual +
 * vibration early-warning layer for people who cannot hear it.
 */

const TICK_MS = 100;
const ROLLING_WINDOW = 50; // ~5s of loudness history
const SPIKE_STD_MULTIPLIER = 2.5;
const MIN_ABSOLUTE_RMS = 0.06; // ignore quiet rooms outright
const DEBOUNCE_TICKS = 10; // ~1s between alerts
const SUSTAINED_TICKS = 12; // ~1.2s above threshold => "sustained"

export type SoundKind = "burst" | "sustained";

export interface SoundAlertOptions {
  enabled: boolean;
  onAlert: (kind: SoundKind, intensity: number) => void;
  /** 1.0 = default sensitivity; higher = more sensitive (lower threshold). */
  sensitivity?: number;
}

export function useSoundAlert(
  { enabled, onAlert, sensitivity = 1.0 }: SoundAlertOptions
) {
  const [level, setLevel] = useState(0); // current RMS 0..1 for the meter
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const historyRef = useRef<number[]>([]);
  const aboveSinceRef = useRef<number | null>(null);
  const lastAlertTickRef = useRef(-999);
  const tickCountRef = useRef(0);
  const onAlertRef = useRef(onAlert);
  onAlertRef.current = onAlert;
  const sensitivityRef = useRef(sensitivity);
  sensitivityRef.current = sensitivity;

  const stopEverything = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
      void audioCtxRef.current.close();
    }
    audioCtxRef.current = null;
    analyserRef.current = null;
    historyRef.current = [];
    aboveSinceRef.current = null;
    setListening(false);
    setLevel(0);
  }, []);

  useEffect(() => {
    if (!enabled) {
      stopEverything();
      setMicError(null);
      return;
    }

    let cancelled = false;

    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        const ctx = new Ctx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        analyserRef.current = analyser;
        setListening(true);
        setMicError(null);
      } catch {
        if (!cancelled) {
          setMicError(
            "Microphone is needed to detect sounds. Allow mic access, then start again."
          );
          setListening(false);
        }
      }
    }

    void start();

    intervalRef.current = setInterval(() => {
      const analyser = analyserRef.current;
      if (!analyser) return;
      const buf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buf);
      let sumSquares = 0;
      for (let i = 0; i < buf.length; i++) sumSquares += buf[i] * buf[i];
      const rms = Math.sqrt(sumSquares / buf.length);
      setLevel(rms);

      const history = historyRef.current;
      const sens = sensitivityRef.current;
      // Adaptive threshold: quiet rooms have a low baseline; the threshold
      // floats above it. Sensitivity scales the statistical margin.
      const mean = history.reduce((a, b) => a + b, 0) / (history.length || 1);
      const variance =
        history.reduce((a, b) => a + (b - mean) ** 2, 0) / (history.length || 1);
      const std = Math.sqrt(variance);
      const threshold = Math.max(
        MIN_ABSOLUTE_RMS / sens,
        mean + (SPIKE_STD_MULTIPLIER * std) / sens
      );
      const isSpike = rms > threshold;

      tickCountRef.current += 1;
      const sinceLast = tickCountRef.current - lastAlertTickRef.current;

      if (isSpike) {
        if (aboveSinceRef.current === null) aboveSinceRef.current = tickCountRef.current;
        const held = tickCountRef.current - aboveSinceRef.current;
        if (sinceLast >= DEBOUNCE_TICKS && held >= SUSTAINED_TICKS) {
          // Sustained loud sound (alarm/horn/shouting) — alert once, then
          // keep quiet until it drops below the threshold again.
          lastAlertTickRef.current = tickCountRef.current;
          onAlertRef.current("sustained", Math.min(1, rms * 4));
        } else if (sinceLast >= DEBOUNCE_TICKS && held < SUSTAINED_TICKS && history.length > 3) {
          // Sharp burst (doorbell/knock/drop) — fire once on the spike.
          lastAlertTickRef.current = tickCountRef.current;
          onAlertRef.current("burst", Math.min(1, rms * 4));
        }
      } else {
        aboveSinceRef.current = null;
      }

      history.push(rms);
      if (history.length > ROLLING_WINDOW) history.shift();
    }, TICK_MS);

    return () => {
      cancelled = true;
      stopEverything();
    };
  }, [enabled, stopEverything]);

  return { level, listening, micError };
}
