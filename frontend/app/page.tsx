"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import AccessibilityOnboarding from "@/components/AccessibilityOnboarding";
import SiteHeader from "@/components/SiteHeader";
import VoiceWelcome from "@/components/VoiceWelcome";
import { isFirstLaunch, ONBOARDING_FLAG } from "@/lib/firstLaunch";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

// Dora's chat panel carries speech + AI code — lazy-load it so the home
// page never pays that cost until Dora is actually opened (rule 19).
const DoraChat = dynamic(() => import("@/components/dora/DoraChat"), {
  ssr: false,
  loading: () => (
    <div className="dora-panel" style={{ minHeight: 220 }} aria-busy="true">
      <div className="dora-head">
        <span className="dora-name">HELLO DORA</span>
      </div>
    </div>
  ),
});

/** The five approved categories — each anchors into the /assist directory. */
const CATEGORIES = [
  {
    id: "navigate",
    iconName: "compass" as BwIconName,
    title: "Navigate",
    description: "Walk safely, plan a journey, weather, transport.",
  },
  {
    id: "read",
    iconName: "document" as BwIconName,
    title: "Read & understand",
    description: "Documents, simplify text, read money.",
  },
  {
    id: "civic",
    iconName: "building" as BwIconName,
    title: "Civic services",
    description: "Complaints, portal guides, jobs.",
  },
  {
    id: "communicate",
    iconName: "message" as BwIconName,
    title: "Communicate",
    description: "Live captions and sound alerts.",
  },
  {
    id: "assist",
    iconName: "hand" as BwIconName,
    title: "Assist",
    description: "Ask anything, reminders, access mode.",
  },
];

const QUICK_ACTIONS = [
  { href: "/navigate", iconName: "compass" as BwIconName, label: "Navigate", description: "Point the camera ahead — PFVB speaks the path." },
  { href: "/ask", iconName: "message" as BwIconName, label: "Ask", description: "Questions about government services, answered simply." },
  { href: "/grievance", iconName: "gavel" as BwIconName, label: "Grievance", description: "File a formal complaint by speaking." },
];

export default function HomePage() {
  // First-launch voice welcome (V3): returning users get the normal home,
  // first-timers get the "open → talk → Dora understands" screen. The flag
  // is client-only state, so SSR/hydration render the standard home first —
  // the swap happens after mount exactly like AccessibilityOnboarding's
  // lazy flag check.
  const [showVoiceWelcome, setShowVoiceWelcome] = useState(false);
  useEffect(() => {
    try {
      setShowVoiceWelcome(isFirstLaunch(window.localStorage.getItem(ONBOARDING_FLAG)));
    } catch {
      setShowVoiceWelcome(false);
    }
  }, []);

  if (showVoiceWelcome) {
    return (
      <main className="landing-page">
        <SiteHeader />
        <VoiceWelcome onDismissed={() => setShowVoiceWelcome(false)} />
      </main>
    );
  }

  return (
    <main className="landing-page">
      <SiteHeader />

      {/* 1. HELLO DORA — the primary assistance entry point. */}
      <section className="dora-home" aria-labelledby="dora-home-title">
        <h1 id="dora-home-title" className="section-title">
          Hello Dora
        </h1>
        <p className="vb-hint" style={{ marginTop: 0 }}>
          Tell Dora what you need — she opens the right PFVB tool for you.
        </p>
        <DoraChat />
      </section>

      <AccessibilityOnboarding />

      {/* 2. Primary quick actions. */}
      <section className="quick-actions" aria-labelledby="quick-title">
        <h2 id="quick-title" className="section-title">
          Quick actions
        </h2>
        <div className="quick-grid">
          {QUICK_ACTIONS.map((action) => (
            <Link key={action.href} href={action.href} className="quick-card" data-pfvb-control={action.href.replace("/", "")}>
              <span className="quick-icon" aria-hidden="true">
                <BwIcon name={action.iconName} size={28} />
              </span>
              <span className="quick-label">{action.label}</span>
              <span className="quick-desc">{action.description}</span>
            </Link>
          ))}
          {/* Safety is deliberately its own high-visibility card. */}
          <Link href="/sos" className="quick-card quick-card-sos" data-pfvb-control="sos">
            <span className="quick-icon" aria-hidden="true">
              <BwIcon name="sos" size={28} />
            </span>
            <span className="quick-label">SOS</span>
            <span className="quick-desc">Emergency help, your contacts.</span>
          </Link>
        </div>
      </section>

      {/* 3. Categorized tools — the full directory lives in /assist. */}
      <section className="features section-tint" aria-labelledby="categories-title">
        <h2 id="categories-title" className="section-title">
          Your tools
        </h2>
        <div className="features-grid">
          {CATEGORIES.map((category) => (
            <Link
              key={category.id}
              href={`/assist#${category.id}`}
              className="feature-card category-card"
            >
              <span className="category-icon" aria-hidden="true">
                <BwIcon name={category.iconName} size={30} />
              </span>
              <h3>{category.title}</h3>
              <p>{category.description}</p>
              <span className="category-open" aria-hidden="true">
                Open →
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* 4. Accessibility entry — distinct from tool cards. */}
      <section className="access-banner" aria-label="Accessibility">
        <span className="access-banner-title">Accessibility Center</span>
        <span className="access-banner-sub">
          Text size, contrast, reading aids, larger buttons, read aloud,
          confirmation mode — everything adapts to you.
        </span>
        <span className="access-banner-cta">
          <Link href="/settings" className="access-settings-link">
            Open Accessibility Center →
          </Link>
        </span>
      </section>

      {/* 5. Footer — secondary and about information. */}
      <footer className="landing-footer">
        <nav aria-label="Footer" className="footer-nav">
          <Link href="/impact">Impact</Link>
          <Link href="/assist">All features</Link>
          <Link href="/settings">Accessibility</Link>
          <Link href="/welcome">Setup again</Link>
        </nav>
        <p>
          Built for Accessible India — CodeMyFYP Hack26. AI assistance
          declared in{" "}
          <Link href="/AI_DECLARATION.md" aria-label="Read the AI declaration">
            AI_DECLARATION.md
          </Link>
          .
        </p>
        <p className="footer-mission">
          Technology should adapt to the person — not the person to the
          technology.
        </p>
      </footer>
    </main>
  );
}
