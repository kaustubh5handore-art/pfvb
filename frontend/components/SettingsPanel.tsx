"use client";

import { useEffect, useState } from "react";

import { Settings } from "@/lib/settings";

interface SettingsPanelProps {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  language: string;
}

const TEXT_SIZES: { value: Settings["textSize"]; label: string }[] = [
  { value: "normal", label: "A" },
  { value: "large", label: "A+" },
  { value: "xl", label: "A++" },
];

// Which installed voices are relevant for each app language.
const RELEVANT_PREFIXES: Record<string, string[]> = {
  hindi: ["hi", "en-in", "en-gb", "en"],
  marathi: ["mr", "hi", "en-in", "en-gb", "en"],
  tamil: ["ta", "en-in", "en-gb", "en"],
  english: ["en-in", "en-gb", "en"],
};

/**
 * Accessibility Control Center editor: voice choice, high contrast, text
 * size, speech speed, vibration/sound feedback, reading aids (dyslexia
 * text, letter/line spacing), vision & motion (grayscale, reduce motion,
 * sensory mode, focus mode), and interaction (bigger targets, simple
 * mode, confirmation mode, read-aloud). Collapsible; single source of
 * truth is lib/settings.ts — this panel is embedded on feature pages
 * AND rendered full-width on /settings.
 */
export default function SettingsPanel({ settings, onChange, language }: SettingsPanelProps) {
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    const load = () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        setVoices(window.speechSynthesis.getVoices());
      }
    };
    load();
    window.speechSynthesis?.addEventListener?.("voiceschanged", load);
    const retry = window.setInterval(load, 1000);
    const stop = window.setTimeout(() => window.clearInterval(retry), 10000);
    return () => {
      window.speechSynthesis?.removeEventListener?.("voiceschanged", load);
      window.clearInterval(retry);
      window.clearTimeout(stop);
    };
  }, []);

  const prefixes = RELEVANT_PREFIXES[language] ?? ["en"];
  const relevant = voices
    .filter((v) => {
      const lang = v.lang.replace("_", "-").toLowerCase();
      return prefixes.some((p) => lang === p || lang.startsWith(p + "-"));
    })
    // Native-language voices first, then by name.
    .sort((a, b) => {
      const aNative = prefixes.some((p) =>
        a.lang.replace("_", "-").toLowerCase().startsWith(p)
      )
        ? 0
        : 1;
      const bNative = prefixes.some((p) =>
        b.lang.replace("_", "-").toLowerCase().startsWith(p)
      )
        ? 0
        : 1;
      return aNative - bNative || a.name.localeCompare(b.name);
    });

  return (
    <section className="settings-panel" aria-label="Accessibility settings">
      <button
        type="button"
        className="settings-toggle"
        aria-expanded={open}
        aria-controls="settings-body"
        onClick={() => setOpen((v) => !v)}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="icon">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        Accessibility settings
      </button>

      {open && (
        <div id="settings-body" className="settings-body">
          <div className="setting-row">
            <span id="cloud-label">
              Natural Indian voice
              <span className="setting-sub">Cloud voices — real Hindi/Marathi/Tamil pronunciation</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.cloudVoice}
              aria-labelledby="cloud-label"
              className={`switch ${settings.cloudVoice ? "switch-on" : ""}`}
              onClick={() => onChange({ cloudVoice: !settings.cloudVoice })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row setting-col">
            <label htmlFor="voice-select">Device voice (fallback)</label>
            <select
              id="voice-select"
              className="voice-select"
              value={settings.voiceURI ?? ""}
              onChange={(e) => onChange({ voiceURI: e.target.value || null })}
            >
              <option value="">Auto (best match)</option>
              {relevant.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <p className="setting-hint">
              Used when the natural voice is off or unreachable. No
              Hindi/Marathi/Tamil voice listed? Install it: Windows → Settings →
              Time &amp; Language → Language → add with Text-to-Speech. Android:
              Settings → Google Text-to-Speech.
            </p>
          </div>

          <div className="setting-row">
            <span id="contrast-label">High contrast</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.highContrast}
              aria-labelledby="contrast-label"
              className={`switch ${settings.highContrast ? "switch-on" : ""}`}
              onClick={() => onChange({ highContrast: !settings.highContrast })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="textsize-label">Text size</span>
            <div
              className="segmented"
              role="radiogroup"
              aria-labelledby="textsize-label"
            >
              {TEXT_SIZES.map((size) => (
                <button
                  key={size.value}
                  type="button"
                  role="radio"
                  aria-checked={settings.textSize === size.value}
                  className={`segment ${settings.textSize === size.value ? "segment-on" : ""}`}
                  onClick={() => onChange({ textSize: size.value })}
                >
                  {size.label}
                </button>
              ))}
            </div>
          </div>

          <div className="setting-row setting-col">
            <label htmlFor="rate-slider">
              Voice speed: {settings.speechRate.toFixed(2)}×
            </label>
            <input
              id="rate-slider"
              type="range"
              min={0.7}
              max={1.3}
              step={0.05}
              value={settings.speechRate}
              onChange={(e) => onChange({ speechRate: Number(e.target.value) })}
            />
          </div>

          <div className="setting-row">
            <span id="feedback-label">Vibration + beep on danger</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.alertFeedback}
              aria-labelledby="feedback-label"
              className={`switch ${settings.alertFeedback ? "switch-on" : ""}`}
              onClick={() => onChange({ alertFeedback: !settings.alertFeedback })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <h3 className="settings-group-title">Reading</h3>

          <div className="setting-row">
            <span id="dyslexia-label">
              Dyslexia-friendly text
              <span className="setting-sub">
                Wider spacing and a rounded, widely installed font
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.dyslexiaFont}
              aria-labelledby="dyslexia-label"
              className={`switch ${settings.dyslexiaFont ? "switch-on" : ""}`}
              onClick={() => onChange({ dyslexiaFont: !settings.dyslexiaFont })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="letterspacing-label">Extra letter spacing</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.letterSpacing}
              aria-labelledby="letterspacing-label"
              className={`switch ${settings.letterSpacing ? "switch-on" : ""}`}
              onClick={() => onChange({ letterSpacing: !settings.letterSpacing })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="linespacing-label">Extra line spacing</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.lineSpacing}
              aria-labelledby="linespacing-label"
              className={`switch ${settings.lineSpacing ? "switch-on" : ""}`}
              onClick={() => onChange({ lineSpacing: !settings.lineSpacing })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <h3 className="settings-group-title">Vision &amp; motion</h3>

          <div className="setting-row">
            <span id="grayscale-label">
              Grayscale
              <span className="setting-sub">Remove all color from the interface</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.grayscale}
              aria-labelledby="grayscale-label"
              className={`switch ${settings.grayscale ? "switch-on" : ""}`}
              onClick={() => onChange({ grayscale: !settings.grayscale })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="reducemotion-label">
              Reduce motion
              <span className="setting-sub">No flashes, pulses, or press animation</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.reduceMotion}
              aria-labelledby="reducemotion-label"
              className={`switch ${settings.reduceMotion ? "switch-on" : ""}`}
              onClick={() => onChange({ reduceMotion: !settings.reduceMotion })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="sensory-label">
              Sensory-friendly (quiet) mode
              <span className="setting-sub">
                Calmest possible interface — everything still works
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.sensoryMode}
              aria-labelledby="sensory-label"
              className={`switch ${settings.sensoryMode ? "switch-on" : ""}`}
              onClick={() => onChange({ sensoryMode: !settings.sensoryMode })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="focusmode-label">
              Focus mode
              <span className="setting-sub">Hide decoration, narrow the page</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.focusMode}
              aria-labelledby="focusmode-label"
              className={`switch ${settings.focusMode ? "switch-on" : ""}`}
              onClick={() => onChange({ focusMode: !settings.focusMode })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <h3 className="settings-group-title">Interaction</h3>

          <div className="setting-row">
            <span id="bigtargets-label">
              Larger buttons and targets
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.bigTargets}
              aria-labelledby="bigtargets-label"
              className={`switch ${settings.bigTargets ? "switch-on" : ""}`}
              onClick={() => onChange({ bigTargets: !settings.bigTargets })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="simple-label">
              Simple mode
              <span className="setting-sub">
                Larger text, bigger buttons, calmer layout
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.simpleMode}
              aria-labelledby="simple-label"
              className={`switch ${settings.simpleMode ? "switch-on" : ""}`}
              onClick={() => onChange({ simpleMode: !settings.simpleMode })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="confirm-label">
              Confirmation mode
              <span className="setting-sub">
                High-stakes actions ask before doing anything
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.confirmMode}
              aria-labelledby="confirm-label"
              className={`switch ${settings.confirmMode ? "switch-on" : ""}`}
              onClick={() => onChange({ confirmMode: !settings.confirmMode })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>

          <div className="setting-row">
            <span id="readaloud-label">
              Read-aloud button
              <span className="setting-sub">
                Floating control that reads the page out loud
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.readAloud}
              aria-labelledby="readaloud-label"
              className={`switch ${settings.readAloud ? "switch-on" : ""}`}
              onClick={() => onChange({ readAloud: !settings.readAloud })}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
