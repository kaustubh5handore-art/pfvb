"use client";

import { useCallback, useEffect, useState } from "react";

export interface Settings {
  highContrast: boolean;
  textSize: "normal" | "large" | "xl";
  speechRate: number; // 0.7 (slow) to 1.3 (fast)
  alertFeedback: boolean; // vibration + earcon on danger cues
  voiceURI: string | null; // user-chosen browser TTS voice; null = auto-match
  cloudVoice: boolean; // prefer server-side native-speaker voices (Sarvam)
}

export const DEFAULT_SETTINGS: Settings = {
  highContrast: false,
  textSize: "normal",
  speechRate: 0.9,
  alertFeedback: true,
  voiceURI: null,
  cloudVoice: true,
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

/** Applies settings to <html> data attributes that drive CSS theming. */
function applyToDocument(settings: Settings) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (settings.highContrast) root.setAttribute("data-contrast", "high");
  else root.removeAttribute("data-contrast");
  root.setAttribute("data-textsize", settings.textSize);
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
