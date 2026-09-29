"use client";

import Link from "next/link";

import AccessibilityPresets from "@/components/AccessibilityPresets";
import ReadAloudWidget from "@/components/ReadAloudWidget";
import SettingsPanel from "@/components/SettingsPanel";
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

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Accessibility Center</h1>
      </header>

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
