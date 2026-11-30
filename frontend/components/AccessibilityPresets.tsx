"use client";

import { useCallback, useState } from "react";
import Link from "next/link";

import { Settings, useSettings } from "@/lib/settings";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

/**
 * Shared preset engine for accessibility onboarding and the Control
 * Center. Presets describe PREFERENCES, never disabilities — they apply
 * a small set of settings and can be changed or undone at any time in
 * the Accessibility Center (/settings).
 */

export interface Preset {
  id: string;
  iconName: BwIconName;
  icon?: string;
  label: string;
  description: string;
  patch: Partial<Settings>;
  confirmation: string;
}

export const A11Y_PRESETS: Preset[] = [
  {
    id: "see",
    iconName: "eye",
    label: "Text is hard to see",
    description: "Larger text, wider spacing, bigger buttons.",
    patch: { textSize: "large", letterSpacing: true, lineSpacing: true, bigTargets: true },
    confirmation:
      "Done — larger text, wider spacing, and bigger buttons are on. High contrast is one switch away in the Accessibility Center.",
  },
  {
    id: "hear",
    iconName: "ear",
    label: "I prefer visual information",
    description: "Everything important appears as text and banners, never sound alone.",
    patch: {},
    confirmation:
      "PFVB already shows every spoken cue as text and banners. Live Captions and Sound Alerts are in the menu — and they run fully on your device.",
  },
  {
    id: "touch",
    iconName: "hand",
    label: "Touch is difficult",
    description: "Bigger buttons, more room between controls.",
    patch: { bigTargets: true, textSize: "large" },
    confirmation: "Done — buttons and targets are larger across the whole app.",
  },
  {
    id: "simple",
    iconName: "brain",
    label: "I prefer a simpler interface",
    description: "Larger text, bigger buttons, calmer layout.",
    patch: { simpleMode: true, textSize: "large", bigTargets: true },
    confirmation: "Done — Simple mode is on. You can turn it off any time in the Accessibility Center.",
  },
  {
    id: "voice",
    iconName: "voice",
    label: "I prefer voice",
    description: "Spoken menus and a read-aloud button on every page.",
    patch: { cloudVoice: true, readAloud: true, alertFeedback: true },
    confirmation:
      "Done — the read-aloud button appears on pages, and voice features are ready on Navigate, Ask, and Access Mode.",
  },
];

/** Hook: apply a preset and remember that onboarding was answered. */
export function usePresetApplier() {
  const [, update] = useSettings();
  return useCallback(
    (preset: Preset) => {
      update(preset.patch);
      try {
        window.localStorage.setItem("pathfinder_onboarding", "done");
      } catch {
        /* private mode — onboarding will simply show again */
      }
    },
    [update]
  );
}

/** The preset chooser — rendered by the first-use onboarding and reused
 *  (collapsed behind a details element) inside the Control Center. */
export default function AccessibilityPresets({ compact = false }: { compact?: boolean }) {
  const apply = usePresetApplier();
  const [applied, setApplied] = useState<string | null>(null);

  const choose = (preset: Preset) => {
    apply(preset);
    setApplied(preset.id);
  };

  const body = (
    <>
      <div className="preset-grid" role="group" aria-label="Accessibility presets">
        {A11Y_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="preset-card"
            onClick={() => choose(preset)}
            aria-pressed={applied === preset.id}
          >
            <span className="preset-icon" aria-hidden="true">
              <BwIcon name={preset.iconName} size={28} />
            </span>
            <span className="preset-label">{preset.label}</span>
            {!compact && <span className="preset-desc">{preset.description}</span>}
          </button>
        ))}
        <Link href="/settings" className="preset-card preset-customize" onClick={() => {
          try {
            window.localStorage.setItem("pathfinder_onboarding", "done");
          } catch {
            /* ignore */
          }
        }}>
          <span className="preset-icon" aria-hidden="true">
            <BwIcon name="settings" size={28} />
          </span>
          <span className="preset-label">Customize myself</span>
          {!compact && <span className="preset-desc">Open the full Accessibility Center</span>}
        </Link>
      </div>
      <p className="preset-note" role="status">
        {applied
          ? (A11Y_PRESETS.find((p) => p.id === applied)?.confirmation ??
            "Preference saved — change it any time in the Accessibility Center.")
          : "These describe what helps you — not why. Nothing is required, and every choice can be changed later."}
      </p>
    </>
  );

  return body;
}
