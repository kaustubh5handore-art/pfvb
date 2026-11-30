"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Settings, useSettings } from "@/lib/settings";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";
import { AgentExpression } from "@/components/agent/AgentExpression";

/**
 * /welcome — the first-use journey (approved Phase 1 flow):
 *
 *   Welcome → Language → How can PFVB help you? → Recommended settings
 *   → Meet Dora → personalized home.
 *
 * Rules honored here:
 *  - ONE primary language, from the four PFVB actually supports.
 *  - "How can we help" asks about PREFERENCES, never disabilities, and
 *    allows multiple selections; each maps to real existing settings.
 *  - All preferences persist through the SAME central store
 *    (pathfinder_settings) — no per-page preference logic.
 *  - Returning users never see this flow (pathfinder_onboarding flag).
 */

type Step = 0 | 1 | 2 | 3 | 4;

const LANGUAGES: Array<{
  value: Settings["primaryLanguage"];
  native: string;
  english: string;
}> = [
  { value: "english", native: "English", english: "English" },
  { value: "hindi", native: "हिन्दी", english: "Hindi" },
  { value: "marathi", native: "मराठी", english: "Marathi" },
  { value: "tamil", native: "தமிழ்", english: "Tamil" },
];

/** Help categories — preferences, not medical labels. Each maps to REAL
 *  existing settings only (nothing invented). */
interface HelpCategory {
  id: string;
  iconName: BwIconName;
  icon?: string;
  label: string;
  description: string;
  patch: Partial<Settings>;
  /** Human-readable summary lines shown in the recommendations step. */
  summary: string[];
}

const HELP_CATEGORIES: HelpCategory[] = [
  {
    id: "seeing",
    iconName: "eye",
    label: "Seeing & reading",
    description: "Larger text, stronger contrast, bigger buttons",
    patch: { textSize: "large", highContrast: true, bigTargets: true },
    summary: ["Large text", "High contrast", "Bigger buttons"],
  },
  {
    id: "hearing",
    iconName: "ear",
    label: "Hearing & understanding",
    description: "Visual equivalents for everything PFVB speaks",
    patch: {},
    summary: [
      "Every spoken message is already shown as text and banners",
      "Live Captions and Sound Alerts are in your tools",
    ],
  },
  {
    id: "touch",
    iconName: "hand",
    label: "Touch & movement",
    description: "Larger buttons, more room between controls",
    patch: { bigTargets: true },
    summary: ["Bigger buttons and targets"],
  },
  {
    id: "speaking",
    iconName: "voice",
    label: "Speaking & communication",
    description: "Natural Indian voices, voice-first where supported",
    patch: { cloudVoice: true, alertFeedback: true },
    summary: ["Natural Indian voices", "Spoken danger alerts with vibration"],
  },
  {
    id: "reading",
    iconName: "document",
    label: "Reading & understanding",
    description: "Extra spacing, easier-to-read text",
    patch: { dyslexiaFont: true, lineSpacing: true, letterSpacing: true },
    summary: ["Easier-to-read font", "Extra letter and line spacing"],
  },
  {
    id: "safety",
    iconName: "shield",
    label: "Safety & emergency",
    description: "Confirmations before important actions",
    patch: { confirmMode: true },
    summary: ["Ask before opening emergency help"],
  },
  {
    id: "standard",
    iconName: "sparkles",
    label: "Standard experience",
    description: "Keep PFVB's default settings",
    patch: {},
    summary: ["PFVB's default, balanced settings"],
  },
];

const STEP_TITLES = [
  "Welcome to PFVB",
  "Choose your language",
  "How would you like PFVB to help you?",
  "Recommended settings for you",
  "Meet Dora",
];

export default function WelcomePage() {
  const router = useRouter();
  const [, update] = useSettings();
  const [step, setStep] = useState<Step>(0);
  const [language, setLanguage] = useState<Settings["primaryLanguage"] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [doraChoice, setDoraChoice] = useState<"voice" | "type" | "visual" | "keyboard" | null>(
    null
  );
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Returning users skip straight home.
  useEffect(() => {
    try {
      if (window.localStorage.getItem("pathfinder_onboarding") === "done") {
        router.replace("/");
      }
    } catch {
      /* ignore */
    }
  }, [router]);

  // Move focus to the step heading on every step change so screen-reader
  // and keyboard users always know where they are.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const toggleCategory = (id: string) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const combinedPatch = (): Partial<Settings> => {
    const patch: Partial<Settings> = {};
    for (const id of selected) {
      const category = HELP_CATEGORIES.find((c) => c.id === id);
      if (category) Object.assign(patch, category.patch);
    }
    return patch;
  };

  const recommendationLines = (): string[] => {
    if (selected.length === 0) return HELP_CATEGORIES[HELP_CATEGORIES.length - 1].summary;
    const lines: string[] = [];
    for (const id of selected) {
      const category = HELP_CATEGORIES.find((c) => c.id === id);
      if (category) lines.push(...category.summary);
    }
    return lines.filter((line, index) => lines.indexOf(line) === index);
  };

  const finish = () => {
    const patch: Partial<Settings> = combinedPatch();
    if (language) patch.primaryLanguage = language;
    // Interaction choice → real settings (V2 Phase 4). Each option changes
    // how Dora leads; no option fakes a capability.
    if (doraChoice === "voice") {
      patch.doraVoiceMode = true;
      patch.interactionPreference = "voice";
    } else if (doraChoice === "type") {
      patch.interactionPreference = "visual";
    } else if (doraChoice === "visual") {
      patch.interactionPreference = "visual";
      patch.textSize = "large";
    } else if (doraChoice === "keyboard") {
      patch.interactionPreference = "visual";
      patch.bigTargets = true;
    }
    update(patch);
    try {
      window.localStorage.setItem("pathfinder_onboarding", "done");
    } catch {
      /* ignore */
    }
    router.push("/");
  };

  const skip = () => {
    try {
      window.localStorage.setItem("pathfinder_onboarding", "done");
    } catch {
      /* ignore */
    }
    router.push("/");
  };

  const nextEnabled =
    (step === 0) ||
    (step === 1 && language !== null) ||
    (step === 2 && selected.length > 0) ||
    (step === 3) ||
    (step === 4 && doraChoice !== null);

  const canGoBack = step > 0;

  return (
    <main className="welcome-page">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.png" alt="" className="welcome-logo" />
      <p className="welcome-progress" aria-live="polite">
        Step {step + 1} of {STEP_TITLES.length}
      </p>
      <section className="vb-panel welcome-card" aria-label={STEP_TITLES[step]}>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="welcome-title"
        >
          {STEP_TITLES[step]}
        </h1>

        {step === 0 && (
          <>
            <p className="vb-hint">
              Let&apos;s personalize your experience. This takes about a
              minute, you can skip anything, and every choice can be
              changed later in the Accessibility Center.
            </p>
            <div className="cta-row">
              <button
                type="button"
                className="btn-primary btn-large"
                onClick={() => setStep(1)}
              >
                Start Setup
              </button>
              <button type="button" className="btn-secondary btn-large" onClick={skip}>
                Skip for now
              </button>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <p className="vb-hint">
              Pick the ONE language PFVB should use by default. You can
              change it any time in settings.
            </p>
            <div className="preset-grid" role="group" aria-label="Language">
              {LANGUAGES.map((lang) => (
                <button
                  key={lang.value}
                  type="button"
                  className="preset-card"
                  aria-pressed={language === lang.value}
                  onClick={() => setLanguage(lang.value)}
                >
                  <span className="preset-label" style={{ fontSize: "1.15rem" }}>
                    {lang.native}
                  </span>
                  <span className="preset-desc">{lang.english}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <p className="vb-hint">
              Choose everything that helps you — you can pick more than
              one, and nothing here is a medical question.
            </p>
            <div className="preset-grid" role="group" aria-label="How PFVB can help">
              {HELP_CATEGORIES.filter((c) => c.id !== "standard").map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className="preset-card"
                  aria-pressed={selected.includes(category.id)}
                  onClick={() => toggleCategory(category.id)}
                >
                  <span className="preset-icon" aria-hidden="true">
                    <BwIcon name={category.iconName} size={28} />
                  </span>
                  <span className="preset-label">{category.label}</span>
                  <span className="preset-desc">{category.description}</span>
                </button>
              ))}
              <button
                type="button"
                className="preset-card"
                aria-pressed={selected.includes("standard")}
                onClick={() =>
                  setSelected(selected.includes("standard") ? [] : ["standard"])
                }
              >
                <span className="preset-icon" aria-hidden="true">
                  <BwIcon name="sparkles" size={28} />
                </span>
                <span className="preset-label">Standard experience</span>
                <span className="preset-desc">Keep the default settings</span>
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <ul className="welcome-recommendations" aria-label="Recommended settings">
              {recommendationLines().map((line) => (
                <li key={line}><BwIcon name="check" size={14} style={{ marginRight: 6 }} />{line}</li>
              ))}
            </ul>
            <div className="cta-row">
              <button
                type="button"
                className="btn-primary btn-large"
                onClick={() => setStep(4)}
              >
                Use Recommended Settings
              </button>
              <Link
                href="/settings"
                className="btn-secondary btn-large"
                onClick={() => {
                  try {
                    window.localStorage.setItem("pathfinder_onboarding", "done");
                  } catch {
                    /* ignore */
                  }
                  update({ ...combinedPatch(), ...(language ? { primaryLanguage: language } : {}) });
                }}
              >
                Customize myself
              </Link>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <p className="vb-hint">
              Dora is PFVB&apos;s assistant. Say or type what you need —
              &quot;I want to go to college&quot;, &quot;read this&quot;,
              &quot;help me file a complaint&quot; — and Dora takes you to
              the right tool. How would you like to start?
            </p>
            <div className="preset-grid" role="group" aria-label="Interaction preference">
              <button
                type="button"
                className="preset-card"
                aria-pressed={doraChoice === "voice"}
                onClick={() => setDoraChoice("voice")}
              >
                <span className="preset-icon" aria-hidden="true">
                  <BwIcon name="mic" size={28} />
                </span>
                <span className="preset-label">Voice first</span>
                <span className="preset-desc">
                  Dora greets you and listens — just say &quot;Hello Dora&quot;
                </span>
              </button>
              <button
                type="button"
                className="preset-card"
                aria-pressed={doraChoice === "type"}
                onClick={() => setDoraChoice("type")}
              >
                <span className="preset-icon" aria-hidden="true">
                  <BwIcon name="keyboard" size={28} />
                </span>
                <span className="preset-label">Type first</span>
                <span className="preset-desc">Type to Dora — buttons stay one tap away</span>
              </button>
              <button
                type="button"
                className="preset-card"
                aria-pressed={doraChoice === "visual"}
                onClick={() => setDoraChoice("visual")}
              >
                <span className="preset-icon" aria-hidden="true">
                  <BwIcon name="eye" size={28} />
                </span>
                <span className="preset-label">Visual first</span>
                <span className="preset-desc">
                  Big cards and clear labels — nothing is sound-only
                </span>
              </button>
              <button
                type="button"
                className="preset-card"
                aria-pressed={doraChoice === "keyboard"}
                onClick={() => setDoraChoice("keyboard")}
              >
                <span className="preset-icon" aria-hidden="true">
                  <BwIcon name="sliders" size={28} />
                </span>
                <span className="preset-label">Accessible controls</span>
                <span className="preset-desc">
                  Larger buttons, keyboard-friendly, generous spacing
                </span>
              </button>
            </div>
            {/* Short Dora orientation — what it can do and how to steer it. */}
            <div className="welcome-orientation" aria-label="How Dora works">
              <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "1rem 0 0.5rem" }}>
                <AgentExpression
                  state={doraChoice === "voice" ? "speaking" : doraChoice === "type" ? "listening" : "helping"}
                  size={44}
                  variant="avatar"
                  animated
                />
                <h2 style={{ fontSize: "1.05rem", margin: 0 }}>Meet Dora</h2>
              </div>






              <ul className="welcome-recommendations">
                <li>Dora opens the right PFVB tool — navigation, documents, complaints, and more.</li>
                <li>Voice is optional: type or use buttons any time.</li>
                <li>Say &quot;help&quot; if you get lost, or &quot;repeat&quot; to hear something again.</li>
              </ul>
            </div>
            <button
              type="button"
              className="btn-primary btn-large"
              style={{ marginTop: "1rem" }}
              disabled={doraChoice === null}
              onClick={finish}
            >
              Finish and open PFVB
            </button>
          </>
        )}

        <div className="welcome-nav">
          {canGoBack ? (
            <button type="button" className="btn-secondary" onClick={() => setStep((s) => (s - 1) as Step)}>
              ← Back
            </button>
          ) : (
            <span />
          )}
          {step < 4 && (
            <button
              type="button"
              className="btn-primary"
              disabled={!nextEnabled}
              onClick={() => setStep((s) => (s + 1) as Step)}
            >
              Next →
            </button>
          )}
        </div>
      </section>
      <p className="setting-hint">
        Already set up? <Link href="/">Go to the home screen</Link>.
      </p>
    </main>
  );
}
