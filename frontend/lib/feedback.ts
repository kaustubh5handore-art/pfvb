"use client";

import { DangerLevel } from "@/hooks/useVoiceOutput";

let audioCtx: AudioContext | null = null;

/**
 * Multi-sensory danger feedback beyond speech:
 * - Vibration patterns (Vibration API) — works for deaf-blind and in noisy streets
 * - Distinguishable earcon beeps so a RUKO! is recognisable even at low volume
 */

export function vibrateAlert(level: DangerLevel): void {
  if (typeof navigator === "undefined" || !("vibrate" in navigator)) return;
  try {
    if (level === "critical") {
      navigator.vibrate([200, 100, 200, 100, 400]);
    } else if (level === "warning") {
      navigator.vibrate([150]);
    }
  } catch {
    // Vibration is a bonus — never let it break the alert flow.
  }
}

function beep(ctx: AudioContext, freq: number, at: number, duration = 0.12): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
  gain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + at + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(ctx.currentTime + at);
  osc.stop(ctx.currentTime + at + duration + 0.02);
}

export function playEarcon(level: DangerLevel): void {
  if (typeof window === "undefined") return;
  try {
    if (!audioCtx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) return;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    if (level === "critical") {
      // Urgent double high beep before the spoken RUKO!
      beep(audioCtx, 990, 0);
      beep(audioCtx, 990, 0.18);
    } else if (level === "warning") {
      beep(audioCtx, 660, 0);
    }
  } catch {
    // Earcon is a bonus — never let it break the alert flow.
  }
}

export function triggerAlertFeedback(
  level: DangerLevel,
  enabled: boolean
): void {
  if (!enabled) return;
  vibrateAlert(level);
  playEarcon(level);
}
