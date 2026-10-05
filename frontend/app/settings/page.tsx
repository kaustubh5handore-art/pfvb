"use client";

import Link from "next/link";

import AccessibilityPresets from "@/components/AccessibilityPresets";
import GestureControlPanel from "@/components/GestureControlPanel";
import GazeControlPanel from "@/components/GazeControlPanel";
import ReadAloudWidget from "@/components/ReadAloudWidget";
import SettingsPanel from "@/components/SettingsPanel";
import { getCapabilityProfile, getInteractionStrategy } from "@/lib/capabilities";
import { useSettings } from "@/lib/settings";

/**
 * /settings — the PFVB Accessibility Control Center. One page, one
 * settings store: preference presets, every display/interaction
 * setting, the read-aloud control, and honest links to the features
 * that have their own accessibility (captions, sound alerts, Access
 * Mode). Device-level integrations (eye tracking, switches, system
 * captions) are controlled by the device itself and are not faked here.
 */
export default function AccessibilityCenterPage() {
  const [settings, update] = useSettings();
  // Live strategy line — recomputed as settings change (V2 Phase 9: the
  // Control Center is the source of truth; the engine reads it).
  const profile = getCapabilityProfile(settings);
  const strategy = getInteractionStrategy(profile);
  const leadLine =
    strategy.primary === "voice"
      ? "Dora will lead with voice — typing stays available."
      : "Dora will lead with text and buttons — voice stays available where supported.";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Accessibility Center</h1>
      </header>

      <p className="vb-hint" style={{ marginTop: "0.75rem" }} role="status">
        {leadLine}
      </p>
      <section className="vb-panel" aria-labelledby="presets-title">
        <h2 id="presets-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          Quick setup
        </h2>
        <p className="vb-hint" style={{ marginTop: 0 }}>
          Choose what helps you — every option below can be switched off
          again at any time.
        </p>
        <AccessibilityPresets compact />
      </section>

      <section aria-labelledby="panel-title">
        <h2 id="panel-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          All settings
        </h2>
        <SettingsPanel settings={settings} onChange={update} language="english" />
      </section>

      <GestureControlPanel />

      <GazeControlPanel />

      <section className="vb-panel" aria-labelledby="feature-a11y-title">
        <h2 id="feature-a11y-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          Built-in accessibility by feature
        </h2>
        <ul className="a11y-feature-list">
          <li>
            <Link href="/access">Access Mode</Link> — spoken menu, voice
            commands, vibration language, owner face-unlock.
          </li>
          <li>
            <Link href="/captions">Live captions</Link> — conversations as
            on-screen text, on-device.
          </li>
          <li>
            <Link href="/sound">Sound alerts</Link> — alarms and doorbells as
            banners + vibration.
          </li>
          <li>
            Every spoken cue on <Link href="/navigate">Navigate</Link> also
            appears as large on-screen text.
          </li>
        </ul>
        <p className="setting-hint">
          Device-level features (screen readers, system captions, switch
          access, eye tracking) are managed by your phone or computer&apos;s
          own accessibility settings — PFVB is built to work alongside them.
        </p>
      </section>

      <ReadAloudWidget />
    </main>
  );
}
