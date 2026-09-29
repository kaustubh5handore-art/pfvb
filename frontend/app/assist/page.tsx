import Link from "next/link";

/**
 * /assist — the complete PFVB feature directory (Phase 5 IA).
 * Every capability is grouped by category with anchors so Home cards,
 * Dora, and menus can deep-link: /assist#navigate, #read, #civic,
 * #communicate, #assist, #safety, #about. Descriptions are factual and
 * match what each route really does.
 */

function Icon({ name }: { name: string }) {
  // Small stroke icon set in the shared .feature-icon style. Decorative:
  // the text label always carries the meaning.
  const common = {
    className: "feature-icon",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "compass":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" />
          <path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z" />
        </svg>
      );
    case "map":
      return (
        <svg {...common}>
          <path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3Z" />
          <path d="M9 3v15M15 6v15" />
        </svg>
      );
    case "cloud":
      return (
        <svg {...common}>
          <path d="M17.5 19a4.5 4.5 0 1 0-.9-8.9A6 6 0 1 0 6 16.5h11.5Z" />
        </svg>
      );
    case "bus":
      return (
        <svg {...common}>
          <rect x="4" y="3" width="16" height="14" rx="2" />
          <path d="M4 10h16M8 21v-4M16 21v-4M8 17h.01M16 17h.01" />
        </svg>
      );
    case "suitcase":
      return (
        <svg {...common}>
          <rect x="4" y="7" width="16" height="13" rx="2" />
          <path d="M9 7V4h6v3M9 11v5M15 11v5" />
        </svg>
      );
    case "file":
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <path d="M14 2v6h6M9 13h6M9 17h6" />
        </svg>
      );
    case "align":
      return (
        <svg {...common}>
          <path d="M4 6h16M4 10h10M4 14h16M4 18h10" />
        </svg>
      );
    case "banknote":
      return (
        <svg {...common}>
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M6 12h.01M18 12h.01" />
        </svg>
      );
    case "clipboard":
      return (
        <svg {...common}>
          <rect x="5" y="4" width="14" height="17" rx="2" />
          <path d="M9 2h6v4H9zM9 11l2 2 4-4" />
        </svg>
      );
    case "mic":
      return (
        <svg {...common}>
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 10a7 7 0 0 0 14 0M12 17v4" />
        </svg>
      );
    case "captions":
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <path d="M10 10a2 2 0 1 0 0 4M17 10a2 2 0 1 0 0 4" />
        </svg>
      );
    case "bell":
      return (
        <svg {...common}>
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        </svg>
      );
    case "reminders":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 3" />
        </svg>
      );
    case "sos":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v4M12 16h.01" />
        </svg>
      );
    case "phone":
      return (
        <svg {...common}>
          <rect x="5" y="2" width="14" height="20" rx="2" />
          <path d="M12 18h.01" />
        </svg>
      );
    case "gear":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
    case "chart":
      return (
        <svg {...common}>
          <path d="M3 3v18h18M8 16v-5M13 16V8M18 16v-3" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
        </svg>
      );
  }
}

interface Tool {
  href: string;
  title: string;
  problem: string;
  body: string;
  icon: string;
}

const CATEGORIES: Array<{
  id: string;
  title: string;
  intro: string;
  tools: Tool[];
}> = [
  {
    id: "navigate",
    title: "Navigate",
    intro: "Walk safely, plan a journey, and know before you go.",
    tools: [
      {
        href: "/navigate",
        title: "Walk safely",
        problem: "detecting obstacles while walking",
        body: "Camera watches the path ahead; dangers are spoken instantly in your language, with a fast local motion pre-alert.",
        icon: "compass",
      },
      {
        href: "/journey",
        title: "Guided journey (turn-by-turn)",
        problem: "being guided all the way to a destination",
        body: "PFVB plans the route, announces every turn by voice and vibration with distance remaining, and celebrates on arrival — until you get there.",
        icon: "map",
      },
      {
        href: "/weather",
        title: "Weather",
        problem: "knowing today's conditions before going out",
        body: "Spoken and visual weather at your location with practical advice — umbrella, heat, storms. Free Open-Meteo data.",
        icon: "cloud",
      },
      {
        href: "/transport",
        title: "Transport hub",
        problem: "booking trains, buses and cabs accessibly",
        body: "Divyangjan quota and concession steps for IRCTC, state buses, Uber/Ola pickup deep links, metro accessibility — spoken and guided.",
        icon: "bus",
      },
      {
        href: "/travel",
        title: "Navigate with Google Maps",
        problem: "navigating unfamiliar places",
        body: "Say or type the destination; PFVB opens Google Maps with directions set — walking, vehicle or public transport, spoken turn-by-turn.",
        icon: "suitcase",
      },
    ],
  },
  {
    id: "read",
    title: "Read & understand",
    intro: "Make printed text, notices, and money speak.",
    tools: [
      {
        href: "/document",
        title: "Read documents",
        problem: "reading printed text",
        body: "Photograph any card, letter, or notice; hear what it is and what to do next, read aloud.",
        icon: "file",
      },
      {
        href: "/simplify",
        title: "Simplify text",
        problem: "understanding complex written information",
        body: "Paste a dense government letter or notice; PFVB rewrites it in very simple words (keeping every fact) and reads it aloud.",
        icon: "align",
      },
      {
        href: "/money",
        title: "Read currency",
        problem: "identifying banknotes",
        body: "Photograph an Indian note; PFVB speaks the denomination and one identifying detail. Never guesses when unsure.",
        icon: "banknote",
      },
    ],
  },
  {
    id: "civic",
    title: "Civic services",
    intro: "Government processes, complaints, and work — guided aloud.",
    tools: [
      {
        href: "/grievance",
        title: "File complaints",
        problem: "reporting accessibility and service problems",
        body: "Speak your problem in your own words; PFVB formats it into a formal complaint ready for CPGRAMS.",
        icon: "clipboard",
      },
      {
        href: "/guide",
        title: "Government services, step by step",
        problem: "following step-by-step instructions online",
        body: "Guided playbooks for Aadhaar, ration card, MGNREGA and more — show PFVB the portal screen and it tells you where you are and what to enter.",
        icon: "file",
      },
      {
        href: "/jobs",
        title: "Jobs & freelance",
        problem: "finding work for persons with disabilities",
        body: "Government schemes (NHFDC), inclusive portals, freelance-from-home — guided steps spoken aloud, official sites one tap away.",
        icon: "suitcase",
      },
    ],
  },
  {
    id: "communicate",
    title: "Communicate",
    intro: "Visual and vibrating equivalents for sound.",
    tools: [
      {
        href: "/captions",
        title: "Live captions",
        problem: "understanding spoken conversations",
        body: "Real-time speech-to-text captions on screen — words appear while the person is still speaking.",
        icon: "captions",
      },
      {
        href: "/sound",
        title: "Sound alerts",
        problem: "missing alarms, doorbells, or important sounds",
        body: "The mic watches for loud or sustained sounds and turns them into a big visual banner and vibration. Runs fully on-device.",
        icon: "bell",
      },
    ],
  },
  {
    id: "assist",
    title: "Assist",
    intro: "Everyday help: ask, remember, speak, and be understood.",
    tools: [
      {
        href: "/ask",
        title: "Ask anything",
        problem: "understanding complex written information",
        body: "Speak a question about any government process; get a plain-language spoken answer.",
        icon: "mic",
      },
      {
        href: "/reminders",
        title: "Reminders",
        problem: "remembering tasks, appointments, and medicines",
        body: "Type or speak a reminder with a time; PFVB announces it with voice and vibration when it's due (while the page is open). Saved in your browser.",
        icon: "reminders",
      },
      {
        href: "/access",
        title: "Access Mode (front door)",
        problem: "using the app at all without sight",
        body: "The app speaks the menu, you say where to go. Face-unlock keeps voice control with the owner. Vibration language for DeafBlind users.",
        icon: "mic",
      },
      {
        href: "/modes",
        title: "My mode (eye / ear / hand)",
        problem: "alerts that don't match the user's body",
        body: "Blind, Deaf, DeafBlind or motor profile — every alert in the app then arrives as voice, ring, vibration, or screen flash, your choice, tested live.",
        icon: "gear",
      },
      {
        href: "/navigate",
        title: "Hands-free control",
        problem: "controlling the phone while walking",
        body: 'Say "Pathfinder, repeat / stop / start / home" — no tapping needed while cane in one hand, phone in the other.',
        icon: "mic",
      },
    ],
  },
  {
    id: "safety",
    title: "Safety",
    intro: "Emergency help and finding your phone.",
    tools: [
      {
        href: "/sos",
        title: "Emergency help (SOS)",
        problem: "requesting help during emergencies",
        body: "One giant button opens your saved emergency contacts as huge call and message buttons, with your location ready to share. Nothing is sent automatically — you stay in control.",
        icon: "sos",
      },
      {
        href: "/lost",
        title: "Lost phone",
        problem: "finding a lost phone or getting it returned",
        body: "Find My Device links that ring a silent phone, plus an \"if found, tap to call\" banner shown app-wide with the owner's contact.",
        icon: "phone",
      },
    ],
  },
];

export default function AssistPage() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">All PFVB features</h1>
      </header>

      <p className="vb-hint">
        Every PFVB capability, grouped by what it does. Open the
        <Link href="/settings"> Accessibility Center</Link> to adapt the
        whole app to you, or ask <Link href="/dora">Dora</Link> in your own
        words.
      </p>

      <section className="access-banner" aria-label="Accessibility Center">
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

      {CATEGORIES.map((category) => (
        <section
          key={category.id}
          id={category.id}
          className="features section-tint assist-category"
          aria-labelledby={`${category.id}-title`}
        >
          <h2 id={`${category.id}-title`} className="section-title">
            <span className="category-icon" aria-hidden="true">
              <Icon name={category.tools[0].icon} />
            </span>
            {category.title}
          </h2>
          <p className="vb-hint">{category.intro}</p>
          <div className="features-grid">
            {category.tools.map((tool) => (
              <Link key={tool.href + tool.title} href={tool.href} className="assist-card">
                <span className="assist-card-icon" aria-hidden="true">
                  <Icon name={tool.icon} />
                </span>
                <h3>{tool.title}</h3>
                <p className="assist-problem">Solves: {tool.problem}</p>
                <p>{tool.body}</p>
              </Link>
            ))}
          </div>
        </section>
      ))}

      <section id="about" className="features" aria-labelledby="about-title">
        <h2 id="about-title" className="section-title">
          About
        </h2>
        <div className="features-grid">
          <Link href="/impact" className="assist-card">
            <span className="assist-card-icon" aria-hidden="true">
              <Icon name="chart" />
            </span>
            <h3>Transparent impact</h3>
            <p className="assist-problem">Solves: trust and accountability</p>
            <p>Live usage dashboard: sessions, cues spoken, languages used, response times.</p>
          </Link>
          <Link href="/settings" className="assist-card">
            <span className="assist-card-icon" aria-hidden="true">
              <Icon name="gear" />
            </span>
            <h3>Accessibility Center</h3>
            <p className="assist-problem">Solves: adapting PFVB to you</p>
            <p>All preferences in one place — text, contrast, spacing, targets, motion, read aloud.</p>
          </Link>
        </div>
      </section>
    </main>
  );
}
