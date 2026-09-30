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

function Switch({
  id,
  label,
  sub,
  checked,
  onToggle,
}: {
  id: string;
  label: string;
  sub?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="setting-row">
      <span id={id}>
        {label}
        {sub && <span className="setting-sub">{sub}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        className={`switch ${checked ? "switch-on" : ""}`}
        onClick={onToggle}
      >
        <span className="switch-knob" aria-hidden="true" />
      </button>
    </div>
  );
}

function GroupTitle({ children }: { children: string }) {
  return <h3 className="settings-group-title">{children}</h3>;
}

function Affects({ channel }: { channel: string }) {
  return (
    <span className="setting-sub">
      Affects: {channel}
    </span>
  );
}

/**
 * Accessibility Control Center editor — the single source of truth for
 * user preferences (pathfinder_settings). Controls are grouped by the
 * need they serve (Vision / Hearing / Motor / Cognitive / Communication
 * / Safety) and every control explains what it changes and where it
 * applies. No medical labels.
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
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0 .33-1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        Accessibility settings
      </button>

      {open && (
        <div id="settings-body" className="settings-body">
          <GroupTitle>Vision</GroupTitle>
          <Switch
            id="contrast-label"
            label="High contrast"
            sub="Affects: all text and colors"
            checked={settings.highContrast}
            onToggle={() => onChange({ highContrast: !settings.highContrast })}
          />
          <div className="setting-row setting-col">
            <label htmlFor="textsize-select">Text size</label>
            <Affects channel="all text" />
            <div className="segmented" role="radiogroup" aria-labelledby="textsize-label">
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
          <Switch
            id="grayscale-label"
            label="Grayscale"
            sub="Affects: all colors"
            checked={settings.grayscale}
            onToggle={() => onChange({ grayscale: !settings.grayscale })}
          />
          <Switch
            id="dyslexia-label"
            label="Dyslexia-friendly text"
            sub="Affects: all text (spacing + rounded font)"
            checked={settings.dyslexiaFont}
            onToggle={() => onChange({ dyslexiaFont: !settings.dyslexiaFont })}
          />
          <Switch
            id="letterspacing-label"
            label="Extra letter spacing"
            sub="Affects: all text"
            checked={settings.letterSpacing}
            onToggle={() => onChange({ letterSpacing: !settings.letterSpacing })}
          />
          <Switch
            id="linespacing-label"
            label="Extra line spacing"
            sub="Affects: all text"
            checked={settings.lineSpacing}
            onToggle={() => onChange({ lineSpacing: !settings.lineSpacing })}
          />

          <GroupTitle>Hearing</GroupTitle>
          <p className="setting-hint">
            Every spoken message is also shown as on-screen text. Live
            Captions and Sound Alerts (visual + vibration) live in the
            Communicate tools.
          </p>

          <GroupTitle>Motor</GroupTitle>
          <Switch
            id="bigtargets-label"
            label="Larger buttons and targets"
            sub="Affects: every button and control"
            checked={settings.bigTargets}
            onToggle={() => onChange({ bigTargets: !settings.bigTargets })}
          />

          <GroupTitle>Cognitive</GroupTitle>
          <Switch
            id="simple-label"
            label="Simple mode"
            sub="Affects: the whole app (larger text, calmer layout)"
            checked={settings.simpleMode}
            onToggle={() => onChange({ simpleMode: !settings.simpleMode })}
          />
          <Switch
            id="focusmode-label"
            label="Focus mode"
            sub="Affects: decoration is hidden on every page"
            checked={settings.focusMode}
            onToggle={() => onChange({ focusMode: !settings.focusMode })}
          />

          <GroupTitle>Communication</GroupTitle>
          <Switch
            id="cloud-label"
            label="Natural Indian voice"
            sub="Affects: spoken replies"
            checked={settings.cloudVoice}
            onToggle={() => onChange({ cloudVoice: !settings.cloudVoice })}
          />
          <div className="setting-row setting-col">
            <label htmlFor="voice-select">Device voice (fallback)</label>
            <Affects channel="spoken replies" />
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
          <div className="setting-row setting-col">
            <label htmlFor="rate-slider">
              Voice speed: {settings.speechRate.toFixed(2)}×
            </label>
            <Affects channel="spoken replies" />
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
          <Switch
            id="readaloud-label"
            label="Read-aloud button"
            sub="Affects: a floating control on every page"
            checked={settings.readAloud}
            onToggle={() => onChange({ readAloud: !settings.readAloud })}
          />

          <GroupTitle>Safety</GroupTitle>
          <Switch
            id="feedback-label"
            label="Vibration + beep on danger"
            sub="Affects: danger alerts (plus the spoken cue and on-screen banner)"
            checked={settings.alertFeedback}
            onToggle={() => onChange({ alertFeedback: !settings.alertFeedback })}
          />
          <Switch
            id="confirm-label"
            label="Confirmation mode"
            sub="Affects: high-stakes actions ask twice"
            checked={settings.confirmMode}
            onToggle={() => onChange({ confirmMode: !settings.confirmMode })}
          />
        </div>
      )}
    </section>
  );
}
