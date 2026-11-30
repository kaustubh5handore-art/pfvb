"use client";

import { useCallback, useEffect, useState } from "react";

export interface Settings {
  highContrast: boolean;
  textSize: "normal" | "large" | "xl";
  speechRate: number; // 0.7 (slow) to 1.3 (fast)
  alertFeedback: boolean; // vibration + earcon on danger cues
  voiceURI: string | null; // user-chosen browser TTS voice; null = auto-match
  cloudVoice: boolean; // prefer server-side native-speaker voices (Sarvam)
  // --- Accessibility Control Center (Phase: a11y expansion) ---
  dyslexiaFont: boolean; // readable spacing-forward font stack (no bundled font claimed)
  letterSpacing: boolean; // extra letter spacing
  lineSpacing: boolean; // extra line height
  grayscale: boolean; // remove color entirely
  bigTargets: boolean; // larger interactive targets everywhere
  reduceMotion: boolean; // manual reduce-motion (OR'd with the OS preference)
  sensoryMode: boolean; // quiet mode: no flash/pulse/shimmer, calmed decoration
  focusMode: boolean; // declutter: hide decorative imagery, narrower column
  simpleMode: boolean; // senior/simplified emphasis: larger text + targets + calm
  readAloud: boolean; // show the floating read-aloud control
  confirmMode: boolean; // high-stakes actions require explicit confirmation
  // --- Dora (universal assistant) preferences ---
  primaryLanguage: "hindi" | "marathi" | "tamil" | "english"; // ONE primary language
  doraVoiceMode: boolean; // voice-first: Dora greets and listens on entry
  interactionPreference: "voice" | "visual"; // set during onboarding
  // --- Multimodal control orchestrator (Phase 1 foundation) ---
  controlEnabled: boolean; // keyboard/pointer control-event pipeline; OFF by default
  // --- Multimodal control Phase 2 (hand gesture) ---
  gestureControl: boolean; // front-camera gesture inference; OFF → no camera, no inference
  // --- Multimodal control Phase 3 (gaze / eye) ---
  gazeControl: boolean; // front-camera gaze dwell inference; OFF → no camera, no inference
  // --- Multimodal control Phase 17 (audio-first gaze guidance) ---
  gazeVoice: boolean; // spoken setup/calibration guidance via the app's own
  //                    // browser-TTS pipeline (default ON — audio-first for
  //                    // blind/low-vision users; no cloud, no network speech)
}

export const DEFAULT_SETTINGS: Settings = {
  highContrast: false,
  textSize: "normal",
  speechRate: 0.9,
  alertFeedback: true,
  voiceURI: null,
  cloudVoice: true,
  dyslexiaFont: false,
  letterSpacing: false,
  lineSpacing: false,
  grayscale: false,
  bigTargets: false,
  reduceMotion: false,
  sensoryMode: false,
  focusMode: false,
  simpleMode: false,
  readAloud: false,
  confirmMode: false,
  primaryLanguage: "english",
  doraVoiceMode: false,
  interactionPreference: "visual",
  controlEnabled: false, // multimodal control ships DISABLED (Phase 1 foundation)
  gestureControl: false, // hand-gesture control ships DISABLED (Phase 2)
  gazeControl: false, // gaze dwell control ships DISABLED (Phase 3)
  gazeVoice: true, // spoken gaze guidance ON by default (Phase 17, audio-first)
};

const STORAGE_KEY = "pathfinder_settings";

function loadSettings(): Settings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Read the persisted settings outside React (single source of truth for
 *  non-hook consumers such as the capability engine). */
export function readStoredSettings(): Settings {
  return loadSettings();
}

/** Boolean settings mirrored onto <html> data attributes for CSS theming. */
const BOOL_ATTRS: Array<[keyof Settings, string]> = [
  ["highContrast", "data-contrast"],
  ["dyslexiaFont", "data-dyslexia"],
  ["letterSpacing", "data-letterspacing"],
  ["lineSpacing", "data-linespacing"],
  ["grayscale", "data-grayscale"],
  ["bigTargets", "data-bigtargets"],
  ["reduceMotion", "data-reducemotion"],
  ["sensoryMode", "data-sensory"],
  ["focusMode", "data-focusmode"],
  ["simpleMode", "data-simple"],
];

/** Applies settings to <html> data attributes that drive CSS theming. */
function applyToDocument(settings: Settings) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const [key, attr] of BOOL_ATTRS) {
    if (settings[key]) root.setAttribute(attr, "1");
    else root.removeAttribute(attr);
  }
  root.setAttribute("data-textsize", settings.textSize);
  // Screen readers pronounce page content per lang — set it from the
  // user's ONE primary language (falls back to en when English).
  root.setAttribute("lang", settings.primaryLanguage === "english" ? "en" : settings.primaryLanguage);
}

export function useSettings(): [Settings, (patch: Partial<Settings>) => void] {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);

  useEffect(() => {
    const loaded = loadSettings();
    setSettings(loaded);
    applyToDocument(loaded);
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
      applyToDocument(next);
      return next;
    });
  }, []);

  return [settings, update];
}
