import Link from "next/link";
import dynamic from "next/dynamic";

import AccessibilityOnboarding from "@/components/AccessibilityOnboarding";
import SiteHeader from "@/components/SiteHeader";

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

function IconEye() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="feature-icon">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function IconLanguages() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="feature-icon">
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20Z" />
    </svg>
  );
}

function IconAlert() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="feature-icon">
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

function IconPhone() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="feature-icon">
      <rect x="5" y="2" width="14" height="20" rx="2" />
      <path d="M12 18h.01" />
    </svg>
  );
}

const FEATURES = [
  {
    icon: <IconEye />,
    title: "Sees 2 metres ahead",
    body: "Your phone camera sends a frame every 2 seconds. AI vision describes only what matters: stairs, vehicles, pits, poles, people.",
  },
  {
    icon: <IconLanguages />,
    title: "Speaks your language",
    body: "Warnings in Hindi, Marathi, Tamil, or English — spoken aloud instantly, no reading required.",
  },
  {
    icon: <IconAlert />,
    title: "Danger interrupts",
    body: "When something is critical — RUKO! — it interrupts whatever is playing, vibrates, and beeps. Danger always speaks first.",
  },
  {
    icon: <IconPhone />,
    title: "Works on any phone",
    body: "No wearable, no extra hardware, no white cane upgrade. A browser and a camera are enough.",
  },
];

const STEPS = [
  {
    n: "1",
    title: "Open PathFinder",
    body: "Tap Start Navigating and allow the camera. That is the entire setup.",
  },
  {
    n: "2",
    title: "Hold the phone ahead",
    body: "The rear camera watches the path in front of you, frame by frame, every 2 seconds.",
  },
  {
    n: "3",
    title: "Listen and walk",
    body: "RUKO! means stop now. A calm cue means keep going. Nothing to read, nothing to touch.",
  },
];

const STATS = [
  { value: "6 cr+", label: "visually impaired Indians" },
  { value: "4", label: "Indian languages" },
  { value: "2 s", label: "refresh rate" },
  { value: "₹0", label: "extra hardware" },
];

export default function LandingPage() {
  return (
    <main className="landing-page">
      <SiteHeader />

      <section className="hero" aria-labelledby="hero-title">        <div className="hero-copy">
          <span className="badge">Accessible India · CodeMyFYP Hack26</span>
          <h1 id="hero-title">
            6 crore visually impaired Indians.
            <br />
            One navigator that speaks.
          </h1>
          <p className="hero-subtitle">
            Real-time AI navigation for blind Indians — point your phone camera
            ahead, and PathFinder says what is in front of you, in your language,
            every 2 seconds.
          </p>
          <div className="cta-row">
            <Link
              href="/navigate"
              className="btn-primary btn-large"
              aria-label="Start navigation now"
            >
              Start Navigating — Free
            </Link>
            <a href="#how" className="btn-secondary btn-large">
              See how it works
            </a>
          </div>
        </div>
        <div className="phone-mockup" aria-hidden="true">
          <div className="phone-notch" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/screens/navigate.png"
            alt=""
            className="phone-screen"
            width="390"
            height="844"
          />
        </div>
      </section>

      <AccessibilityOnboarding />

      {/* HELLO DORA — the primary assistance entry point (Phase 1 IA). */}
      <section className="dora-home" aria-labelledby="dora-home-title">
        <h2 id="dora-home-title" className="section-title">
          Hello Dora
        </h2>
        <p className="vb-hint" style={{ marginTop: 0 }}>
          Tell Dora what you need — she opens the right PFVB tool for you.
        </p>
        <DoraChat />
      </section>

      <section className="quick-actions" aria-label="Quick actions">
        <h2 className="section-title">Quick actions</h2>
        <div className="quick-grid">
          <Link href="/navigate" className="quick-card">
            <span aria-hidden="true">🧭</span>
            <span>Navigate</span>
          </Link>
          <Link href="/ask" className="quick-card">
            <span aria-hidden="true">💬</span>
            <span>Ask</span>
          </Link>
          <Link href="/grievance" className="quick-card">
            <span aria-hidden="true">📄</span>
            <span>Grievance</span>
          </Link>
          <Link href="/sos" className="quick-card quick-card-sos">
            <span aria-hidden="true">🆘</span>
            <span>SOS</span>
          </Link>
        </div>
      </section>

      <section className="stats-strip" aria-label="PathFinder in numbers">
        {STATS.map((stat) => (
          <div key={stat.label} className="stat-item">
            <span className="stat-number">{stat.value}</span>
            <span className="stat-caption">{stat.label}</span>
          </div>
        ))}
      </section>

      {/* Blind user's front door — first thing a helper taps after opening
          the app. Leads to the voice menu, visual menu, vibration language. */}
      <Link href="/access" className="access-banner" aria-label="Open Access Mode — voice menu for blind users, visual menu, vibration language">
        <span className="access-banner-title">🔊 Access Mode</span>
        <span className="access-banner-sub">
          Blind? The app speaks the menu — just say where to go. Deaf? Big
          visual buttons. DeafBlind? Vibration language. Owner face-unlock
          keeps voice control yours alone.
        </span>
        <span className="access-banner-cta">Open Access Mode →</span>
      </Link>

      <section id="how" className="steps" aria-labelledby="how-title">
        <h2 id="how-title" className="section-title">
          How it works
        </h2>
        <ol className="steps-grid">
          {STEPS.map((step) => (
            <li key={step.n} className="step-card">
              <span className="step-number" aria-hidden="true">
                {step.n}
              </span>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="features" aria-label="Features">
        <h2 className="section-title">Built for the street, not the lab</h2>
        <div className="features-grid">
          {FEATURES.map((feature) => (
            <article key={feature.title} className="feature-card">
              {feature.icon}
              <h3>{feature.title}</h3>
              <p>{feature.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="features section-tint" aria-label="New assistive tools">
        <h2 className="section-title">New: serving more communities</h2>
        <div className="features-grid">
          <article className="feature-card">
            <IconEye />
            <h3>For Deaf users too</h3>
            <p>Live captions turn conversations into on-screen text, and sound alerts turn doorbells, alarms, and shouts into big visual banners and vibration — running fully on-device.</p>
            <div className="cta-row" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
              <Link href="/captions" className="nav-link" style={{ paddingLeft: 0 }}>Live captions →</Link>
              <Link href="/sound" className="nav-link" style={{ paddingLeft: 0 }}>Sound alerts →</Link>
            </div>
          </article>
          <article className="feature-card">
            <IconPhone />
            <h3>Read money by photo</h3>
            <p>Photograph an Indian banknote and PFVB speaks the denomination — it never guesses when the photo is unclear.</p>
            <Link href="/money" className="nav-link" style={{ paddingLeft: 0 }}>Currency reader →</Link>
          </article>
          <article className="feature-card">
            <IconLanguages />
            <h3>Every tool in one place</h3>
            <p>See all of PFVB's assistive tools mapped to the real problems they solve, for blind, Deaf, and everyone.</p>
            <Link href="/assist" className="nav-link" style={{ paddingLeft: 0 }}>Browse tools →</Link>
          </article>
        </div>
      </section>

      <section className="features section-tint" aria-label="Beyond navigation">
        <h2 className="section-title">More than navigation: government services, spoken</h2>
        <div className="features-grid">
          <article className="feature-card">
            <IconEye />
            <h3>Step-by-step portal guide</h3>
            <p>Pick a service — Aadhaar, ration card, MGNREGA, certificates — and PFVB walks you through every step aloud. Show it the portal screen and it tells you what to enter, where, and what comes next. OTPs and passwords always stay in your hands.</p>
            <Link href="/guide" className="nav-link" style={{ paddingLeft: 0 }}>Try it →</Link>
          </article>
          <article className="feature-card">
            <IconAlert />
            <h3>Ask any question</h3>
            <p>Speak a question about Aadhaar, ration cards, MGNREGA, or any government process, and get a plain-language spoken answer.</p>
            <Link href="/ask" className="nav-link" style={{ paddingLeft: 0 }}>Try it →</Link>
          </article>
          <article className="feature-card">
            <IconPhone />
            <h3>Photograph a document</h3>
            <p>Point your camera at a card or notice and hear exactly what it is and what to do next.</p>
            <Link href="/document" className="nav-link" style={{ paddingLeft: 0 }}>Try it →</Link>
          </article>
          <article className="feature-card">
            <IconLanguages />
            <h3>File a complaint</h3>
            <p>Speak your problem in your own words - PFVB turns it into a formal complaint ready for CPGRAMS.</p>
            <Link href="/grievance" className="nav-link" style={{ paddingLeft: 0 }}>Try it →</Link>
          </article>
        </div>
      </section>

      <section className="cta-banner" aria-labelledby="cta-title">
        <h2 id="cta-title">Ready to walk independently?</h2>
        <p>No signup. No cost. Just your phone camera and a speaker.</p>
        <Link href="/navigate" className="btn-primary btn-large">
          Start Navigating — Free
        </Link>
      </section>

      <footer className="landing-footer">
        <p>
          Built for Accessible India — CodeMyFYP Hack26. AI assistance declared
          in{" "}
          <Link href="/AI_DECLARATION.md" aria-label="Read the AI declaration">
            AI_DECLARATION.md
          </Link>
          .
        </p>
      </footer>
    </main>
  );
}
