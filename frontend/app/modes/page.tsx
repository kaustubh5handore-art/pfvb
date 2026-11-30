"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

import {
  loadPrefs,
  savePrefs,
  applyMode,
  MODE_PRESETS,
  AlertMode,
  AlertPrefs,
  deliver,
} from "@/lib/deliver";

/**
 * /modes — "Different mode for eye, ear, hand disability."
 * One page that adapts PFVB's alerts to the user's body:
 *   blind / deaf / deafblind / motor / auto.
 * Each mode sets which channels every alert uses — voice, ring tone,
 * vibration, screen flash — and the user can fine-tune and test each
 * channel live.
 */

const MODE_INFO: Record<AlertMode, { label: string; iconName: BwIconName; emoji?: string; desc: string }> = {
  auto: { label: "Auto (default)", iconName: "lightning", desc: "Voice + vibration + flash — sensible for everyone." },
  blind: { label: "Blind / low vision", iconName: "eye", desc: "Everything is spoken; vibration confirms. No reliance on sight." },
  deaf: { label: "Deaf / hard of hearing", iconName: "ear", desc: "Big screen flash + vibration + audible ring (useful if you wear hearing aids)." },
  deafblind: { label: "DeafBlind", iconName: "vibrate", desc: "Vibration and screen flash only — the vibration language carries meaning." },
  motor: { label: "Motor disability", iconName: "hand", desc: "Spoken + visual cues; no dependence on quick or precise tapping." },
};

export default function ModesPage() {
  const [prefs, setPrefs] = useState<AlertPrefs>({ mode: "auto", ...MODE_PRESETS.auto });

  useEffect(() => {
    setPrefs(loadPrefs());
  }, []);

  const setMode = (mode: AlertMode) => {
    setPrefs(applyMode(mode));
  };

  const toggle = (key: "voice" | "ring" | "vibrate" | "flash") => {
    const next = { ...prefs, [key]: !prefs[key], mode: "auto" as AlertMode };
    // Manual toggles switch to a custom state but keep the label honest:
    // store as auto preset overridden — simplest is to keep mode but the
    // toggles are what count at delivery time.
    next.mode = prefs.mode;
    setPrefs(next);
    savePrefs(next);
  };

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">My mode</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Choose how PFVB should talk to <strong>you</strong>. Your choice
          changes how every alert in the app is delivered — spoken, ringing,
          vibration, or screen flash — everywhere in PFVB, instantly.
        </p>

        <div className="modes-grid">
          {(Object.keys(MODE_INFO) as AlertMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`access-menu-btn ${prefs.mode === mode ? "mode-selected" : ""}`}
              onClick={() => setMode(mode)}
              aria-pressed={prefs.mode === mode}
            >
              <span className="transport-emoji" aria-hidden="true"><BwIcon name={MODE_INFO[mode].iconName} size={28} /></span>
              <span>{MODE_INFO[mode].label}</span>
              <span className="vb-hint" style={{ fontSize: "0.78rem" }}>
                {MODE_INFO[mode].desc}
              </span>
            </button>
          ))}
        </div>

        <h3 className="guide-service-title">Fine-tune channels</h3>
        <div className="guide-steps">
          {(
            [
              ["voice", "Voice", "Alerts are spoken aloud", "volume" as BwIconName],
              ["ring", "Ring tone", "A beeping tone plays", "bell" as BwIconName],
              ["vibrate", "Vibration", "Distinct patterns per alert type", "vibrate" as BwIconName],
              ["flash", "Screen flash", "Full-screen colour flash (green/amber/red)", "lightning" as BwIconName],
            ] as const
          ).map(([key, label, desc, iconName]) => (
            <div key={key} className="setting-row" style={{ paddingLeft: "1rem", paddingRight: "1rem" }}>
              <div>
                <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><BwIcon name={iconName} size={16} />{label}</strong>
                <p className="setting-hint">{desc}</p>
              </div>
              <button
                type="button"
                className={`switch ${prefs[key] ? "switch-on" : ""}`}
                role="switch"
                aria-checked={prefs[key]}
                aria-label={label}
                onClick={() => toggle(key)}
              >
                <span className="switch-knob" />
              </button>
            </div>
          ))}
        </div>

        <h3 className="guide-service-title">Test it now</h3>
        <div className="guide-step-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              deliver({ title: "This is an information alert", kind: "info", prefs })
            }
          >
            ▶ Info alert
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              deliver({ title: "Careful — this is a warning", kind: "warning", prefs })
            }
          >
            ▶ Warning alert
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              deliver({ title: "Danger — stop", kind: "critical", prefs })
            }
          >
            ▶ Critical alert
          </button>
        </div>
        <p className="vb-hint">
          Each test fires through exactly the channels enabled above — flash
          colours: green = info, amber = warning, red = danger.
        </p>
      </div>
    </main>
  );
}
