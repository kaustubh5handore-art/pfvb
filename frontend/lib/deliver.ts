/**
 * deliver.ts — PFVB's universal alert-delivery system.
 *
 * ONE function every feature calls when something needs the user's
 * attention; the user's preferences decide the channels: voice (spoken),
 * ring (beep tone), vibrate, flash (full-screen light). This is how
 * "anywhere: voice here, ring, vibrate or flash" works app-wide.
 *
 * Modes set sensible presets:
 *   blind      → voice + vibrate (no flash needed, but harmless)
 *   deaf       → flash + vibrate + ring (no voice)
 *   deafblind  → vibrate + flash (no voice, no ring)
 *   motor      → voice + flash (big visual cues, no reliance on fine taps)
 *   auto       → voice + vibrate + flash (current app default)
 */

import { readStoredSettings } from "./settings";
import {
  selectVoice,
  SPEECH_LANG_MAP,
  type VoiceLanguage,
  type VoiceLike,
} from "./voiceSelect";

export type AlertMode = "auto" | "blind" | "deaf" | "deafblind" | "motor";
export type AlertKind = "info" | "warning" | "critical";

export interface AlertPrefs {
  mode: AlertMode;
  voice: boolean;
  ring: boolean;
  vibrate: boolean;
  flash: boolean;
}

const PREFS_KEY = "pfvb_alert_prefs";

export const MODE_PRESETS: Record<AlertMode, Omit<AlertPrefs, "mode">> = {
  auto: { voice: true, ring: false, vibrate: true, flash: true },
  blind: { voice: true, ring: false, vibrate: true, flash: false },
  deaf: { voice: false, ring: true, vibrate: true, flash: true },
  deafblind: { voice: false, ring: false, vibrate: true, flash: true },
  motor: { voice: true, ring: false, vibrate: false, flash: true },
};

export function loadPrefs(): AlertPrefs {
  if (typeof window === "undefined") return { mode: "auto", ...MODE_PRESETS.auto };
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AlertPrefs;
      if (parsed.mode && typeof parsed.voice === "boolean") return parsed;
    }
  } catch {
    /* fall through to default */
  }
  return { mode: "auto", ...MODE_PRESETS.auto };
}

export function savePrefs(prefs: AlertPrefs): void {
  window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

/** Switching a mode overwrites the channel toggles with that mode's preset. */
export function applyMode(mode: AlertMode): AlertPrefs {
  const prefs: AlertPrefs = { mode, ...MODE_PRESETS[mode] };
  savePrefs(prefs);
  return prefs;
}

const FLASH_COLORS: Record<AlertKind, string> = {
  info: "rgba(0, 212, 164, 0.55)",
  warning: "rgba(195, 125, 13, 0.55)",
  critical: "rgba(212, 86, 86, 0.65)",
};

const VIBRATION_PATTERNS: Record<AlertKind, number | number[]> = {
  info: 60,
  warning: [100, 60, 100],
  critical: [400, 80, 400, 80, 400],
};

function flashScreen(kind: AlertKind): void {
  const el = document.createElement("div");
  el.style.cssText = `position:fixed;inset:0;z-index:9999;pointer-events:none;background:${FLASH_COLORS[kind]};opacity:1;transition:opacity 0.6s ease;`;
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.opacity = "0";
    window.setTimeout(() => el.remove(), 700);
  });
}

function ringBeeps(kind: AlertKind): void {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const beeps = kind === "critical" ? [0, 350, 700] : kind === "warning" ? [0, 300] : [0];
    for (const start of beeps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + start / 1000);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + start / 1000 + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start / 1000);
      osc.stop(ctx.currentTime + start / 1000 + 0.24);
    }
    window.setTimeout(() => void ctx.close(), 1500);
  } catch {
    /* audio unavailable — other channels still fire */
  }
}

function speakText(text: string, language?: VoiceLanguage): void {
  try {
    // P0-3: announcements honor the user's language, a matching installed
    // voice (shared selector — the SAME logic Navigate's queue uses), and
    // the speechRate from pathfinder_settings. No second voice system.
    const settings = readStoredSettings();
    const lang: VoiceLanguage =
      language ?? (settings.primaryLanguage as VoiceLanguage);
    const voices = window.speechSynthesis.getVoices() as VoiceLike[];
    const voice = selectVoice(voices, lang);
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice?.lang ?? SPEECH_LANG_MAP[lang];
    if (voice) {
      u.voice = voice as SpeechSynthesisVoice;
    }
    u.rate = settings.speechRate;
    window.speechSynthesis.speak(u);
  } catch {
    /* TTS unavailable */
  }
}

export interface DeliverOptions {
  /** Short title shown/spoken, e.g. "Loud sound detected". */
  title: string;
  /** Optional longer spoken-only text (visual users see the title). */
  speakText?: string;
  kind?: AlertKind;
  /** Bypass the user's voice preference for this one alert. */
  forceVoice?: boolean;
  prefs?: AlertPrefs;
  /** Spoken language; defaults to the centralized primaryLanguage. */
  language?: VoiceLanguage;
}

/** Fire an alert through every enabled channel. Never throws. */
export function deliver(opts: DeliverOptions): void {
  if (typeof window === "undefined") return;
  try {
    const prefs = opts.prefs ?? loadPrefs();
    const kind = opts.kind ?? "info";

    if (prefs.vibrate && navigator.vibrate) {
      try {
        navigator.vibrate(VIBRATION_PATTERNS[kind]);
      } catch {
        /* ignore */
      }
    }
    if (prefs.flash) flashScreen(kind);
    if (prefs.ring) ringBeeps(kind);
    if (prefs.voice || opts.forceVoice) {
      speakText(opts.speakText ? `${opts.title}. ${opts.speakText}` : opts.title, opts.language);
    }
  } catch {
    /* alerts must never crash the feature that raised them */
  }
}
