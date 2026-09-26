import Link from "next/link";

/**
 * /assist — the assistive-tools directory: every PFVB capability mapped to
 * the real-world problem it solves, grouped by who it serves. Static page,
 * no client state — it's a router table for users, judges, and teammates.
 */

function Card({
  href,
  title,
  problem,
  body,
  live,
}: {
  href: string;
  title: string;
  problem: string;
  body: string;
  live: boolean;
}) {
  return (
    <Link href={href} className="assist-card">
      <span className={`assist-status ${live ? "assist-live" : "assist-soon"}`}>
        {live ? "Live" : "Coming soon"}
      </span>
      <h3>{title}</h3>
      <p className="assist-problem">Solves: {problem}</p>
      <p>{body}</p>
    </Link>
  );
}

const FOR_BLIND = [
  {
    href: "/navigate",
    title: "Walk safely",
    problem: "detecting obstacles while walking",
    body: "Camera watches the path ahead; dangers are spoken instantly in your language, with a fast local motion pre-alert.",
    live: true,
  },
  {
    href: "/money",
    title: "Read currency",
    problem: "identifying banknotes",
    body: "Photograph an Indian note; PFVB speaks the denomination and one identifying detail. Never guesses when unsure.",
    live: true,
  },
  {
    href: "/document",
    title: "Read documents",
    problem: "reading printed text",
    body: "Photograph any card, letter, or notice; hear what it is and what to do next, read aloud.",
    live: true,
  },
  {
    href: "/guide",
    title: "Government services, step by step",
    problem: "following step-by-step instructions online",
    body: "Guided playbooks for Aadhaar, ration card, MGNREGA and more — show PFVB the portal screen and it tells you where you are and what to enter.",
    live: true,
  },
  {
    href: "/ask",
    title: "Ask anything",
    problem: "understanding complex written information",
    body: "Speak a question about any government process; get a plain-language spoken answer.",
    live: true,
  },
  {
    href: "/navigate",
    title: "Hands-free control",
    problem: "controlling the phone while walking",
    body: 'Say "Pathfinder, repeat / stop / start / home" — no tapping needed while cane in one hand, phone in the other.',
    live: true,
  },
];

const FOR_DEAF = [
  {
    href: "/captions",
    title: "Live captions",
    problem: "understanding spoken conversations",
    body: "Real-time speech-to-text captions on screen — words appear while the person is still speaking.",
    live: true,
  },
  {
    href: "/sound",
    title: "Sound alerts",
    problem: "missing alarms, doorbells, or important sounds",
    body: "The mic watches for loud or sustained sounds and turns them into a big visual banner and vibration. Runs fully on-device.",
    live: true,
  },
];

const FOR_EVERYONE = [
  {
    href: "/journey",
    title: "Guided journey (turn-by-turn)",
    problem: "being guided all the way to a destination",
    body: "PFVB plans the route, announces every turn by voice and vibration with distance remaining, and celebrates on arrival — until you get there.",
    live: true,
  },
  {
    href: "/travel",
    title: "Navigate with Google Maps",
    problem: "navigating unfamiliar places",
    body: "Say or type the destination; PFVB opens Google Maps with directions set — walking, vehicle or public transport, spoken turn-by-turn.",
    live: true,
  },
  {
    href: "/weather",
    title: "Weather",
    problem: "knowing today's conditions before going out",
    body: "Spoken and visual weather at your location with practical advice — umbrella, heat, storms. Free Open-Meteo data.",
    live: true,
  },
  {
    href: "/modes",
    title: "My mode (eye / ear / hand)",
    problem: "alerts that don't match the user's body",
    body: "Blind, Deaf, DeafBlind or motor profile — every alert in the app then arrives as voice, ring, vibration, or screen flash, your choice, tested live.",
    live: true,
  },
  {
    href: "/jobs",
    title: "Jobs & freelance",
    problem: "finding work for persons with disabilities",
    body: "Government schemes (NHFDC), inclusive portals, freelance-from-home — guided steps spoken aloud, official sites one tap away.",
    live: true,
  },
  {
    href: "/lost",
    title: "Lost phone",
    problem: "finding a lost phone or getting it returned",
    body: "Find My Device links that ring a silent phone, plus an \"if found, tap to call\" banner shown app-wide with the owner's contact.",
    live: true,
  },
  {
    href: "/access",
    title: "Access Mode (front door)",
    problem: "using the app at all without sight",
    body: "The app speaks the menu, you say where to go. Face-unlock keeps voice control with the owner. Vibration language for DeafBlind users.",
    live: true,
  },
  {
    href: "/transport",
    title: "Transport hub",
    problem: "booking trains, buses and cabs accessibly",
    body: "Divyangjan quota and concession steps for IRCTC, state buses, Uber/Ola pickup deep links, metro accessibility — spoken and guided.",
    live: true,
  },
  {
    href: "/sos",
    title: "Emergency help (SOS)",
    problem: "requesting help during emergencies",
    body: "One giant button opens your saved emergency contacts as huge call and message buttons, with your location ready to share. Nothing is sent automatically — you stay in control.",
    live: true,
  },
  {
    href: "/simplify",
    title: "Simplify text",
    problem: "understanding complex written information",
    body: "Paste a dense government letter or notice; PFVB rewrites it in very simple words (keeping every fact) and reads it aloud.",
    live: true,
  },
  {
    href: "/reminders",
    title: "Reminders",
    problem: "remembering tasks, appointments, and medicines",
    body: "Type or speak a reminder with a time; PFVB announces it with voice and vibration when it's due. Saved in your browser.",
    live: true,
  },
  {
    href: "/grievance",
    title: "File complaints",
    problem: "reporting accessibility and service problems",
    body: "Speak your problem in your own words; PFVB formats it into a formal complaint ready for CPGRAMS.",
    live: true,
  },
  {
    href: "/impact",
    title: "Transparent impact",
    problem: "trust and accountability",
    body: "Live usage dashboard: sessions, cues spoken, languages used, response times.",
    live: true,
  },
];

export default function AssistPage() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Assistive tools</h1>
      </header>

      <section className="features" aria-labelledby="deaf-title">
        <h2 id="deaf-title" className="section-title">
          For Deaf &amp; hard-of-hearing users
        </h2>
        <p className="vb-hint">
          New in PFVB — the same app now serves the Deaf community, not only
          blind users.
        </p>
        <div className="features-grid">
          {FOR_DEAF.map((f) => (
            <Card key={f.title} {...f} href={f.href} live={f.live} />
          ))}
        </div>
      </section>

      <section className="features" aria-labelledby="blind-title">
        <h2 id="blind-title" className="section-title">
          For blind &amp; low-vision users
        </h2>
        <div className="features-grid">
          {FOR_BLIND.map((f) => (
            <Card key={f.title} {...f} href={f.href} live={f.live} />
          ))}
        </div>
      </section>

      <section className="features" aria-labelledby="everyone-title">
        <h2 id="everyone-title" className="section-title">
          Daily life &amp; work
        </h2>
        <div className="features-grid">
          {FOR_EVERYONE.map((f) => (
            <Card key={f.title} {...f} href={f.href} live={f.live} />
          ))}
        </div>
      </section>
    </main>
  );
}
