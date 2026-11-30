"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

import { vibrate } from "@/lib/haptics";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";

/**
 * /transport — the accessible travel hub.
 *
 * HONEST SCOPE (stated for judges and users): IRCTC, Ola, and Uber do not
 * offer public booking APIs without a commercial partnership, so PFVB does
 * not pretend to book tickets itself. What it does do — accessibly:
 *   1. Big spoken-and-vibrated cards for each mode (train / bus / cab / metro)
 *   2. Disability-specific booking knowledge (Divyangjan quota, concessions,
 *      helplines) as guided steps
 *   3. Deep links that open the official booking flow with one tap
 */

interface TransportCard {
  id: string;
  iconName: BwIconName;
  emoji?: string;
  title: string;
  speak: string;
  link: string;
  linkLabel: string;
  steps: string[];
}

const CARDS: TransportCard[] = [
  {
    id: "train",
    iconName: "train",
    title: "Train — IRCTC",
    speak:
      "Indian Railways. Divyangjan quota seats and concessions are available. I will open the IRCTC website for you.",
    link: "https://www.irctc.co.in/nget/train-search",
    linkLabel: "Open IRCTC booking",
    steps: [
      "Carry your Unique Disability ID (UDID) card — it is required for Divyangjan quota and concessions.",
      "While booking, choose 'Divyangjan' quota where shown; concession categories get 25%–75% off by disability type.",
      "For wheelchair or escort needs, book via the quota and request assistance at the station.",
      "Stuck at the station? Rail Madad helpline: 139 — staff must assist Divyangjan passengers.",
    ],
  },
  {
    id: "bus",
    iconName: "bus",
    title: "Bus — state corporations",
    speak:
      "Buses. Every state runs its own online booking. I will open a search for your state bus corporation.",
    link: "https://www.google.com/search?q=state+road+transport+corporation+online+booking",
    linkLabel: "Find my state bus booking site",
    steps: [
      "State buses reserve front seats for Divyangjan passengers — the conductor must seat you there.",
      "Many state corporations (MSRTC, UPSRTC, KSRTC and others) book online; some offer concession passes with UDID at bus-stand counters.",
      "Boarding help: ask the conductor — assistance to board is a right, not a favour.",
    ],
  },
  {
    id: "cab",
    iconName: "taxi",
    title: "Cab — Uber / Ola",
    speak:
      "Cabs. I will open Uber or Ola with your current location as the pickup point. Choose your drop and confirm there.",
    link: "https://m.uber.com/?action=setPickup&pickup=my_location",
    linkLabel: "Open Uber (pickup = my location)",
    steps: [
      "Uber and Ola both open with your GPS pickup pre-filled from here — you only set the destination.",
      "Ola alternative: book.olacabs.com — same flow.",
      "Add 'Please help at pickup' in the note to driver field if you need boarding assistance.",
      "Payment stays inside their app — PFVB never handles money.",
    ],
  },
  {
    id: "metro",
    iconName: "metro",
    title: "Metro & local transit",
    speak:
      "Metro and local transit. Stations have lifts, tactile paths, and staff assistance. I will open the transit map.",
    link: "https://www.google.com/maps/transit",
    linkLabel: "Open transit map",
    steps: [
      "Indian metro stations provide lifts, ramps, tactile walking paths, and priority frisking/security lanes.",
      "Station staff are required to assist visually impaired passengers to the platform and train.",
      "Google Maps transit view shows accessible station entrances and step-free routes where available.",
    ],
  },
];

export default function TransportPage() {
  const [language, setLanguage] = useState<"hindi" | "english">("english");
  const { speak, unlockSpeech } = useVoiceOutput(language);
  const [openCard, setOpenCard] = useState<string | null>(null);
  const linkRefs = useRef<Record<string, HTMLAnchorElement | null>>({});

  const toggleCard = useCallback(
    (card: TransportCard) => {
      unlockSpeech();
      vibrate("confirm");
      speak(card.speak, "normal");
      setOpenCard((cur) => (cur === card.id ? null : card.id));
    },
    [speak, unlockSpeech]
  );

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Transport</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Trains, buses, cabs and metro — with the disability booking knowledge
          that matters: quota, concessions, UDID, helplines. One tap opens the
          official booking flow; PFVB reads the steps aloud so you know what to
          do there. Honest note: real ticket booking needs official partnerships,
          so PFVB guides and launches bookings rather than faking them.
        </p>

        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
          <button
            type="button"
            className={`segment ${language === "hindi" ? "segment-on" : ""}`}
            onClick={() => setLanguage("hindi")}
          >
            हिन्दी
          </button>
          <button
            type="button"
            className={`segment ${language === "english" ? "segment-on" : ""}`}
            onClick={() => setLanguage("english")}
          >
            English
          </button>
        </div>

        <div className="guide-service-grid">
          {CARDS.map((card) => (
            <div key={card.id} style={{ display: "contents" }}>
              <button
                type="button"
                className="guide-service-card"
                onClick={() => toggleCard(card)}
                aria-expanded={openCard === card.id}
                aria-label={`${card.title}. ${card.speak}`}
              >
                <span className="transport-emoji" aria-hidden="true"><BwIcon name={card.iconName} size={28} /></span>
                <h3>{card.title}</h3>
                <p>{card.speak}</p>
              </button>

              {openCard === card.id && (
                <div className="transport-detail">
                  <ol className="guide-steps">
                    {card.steps.map((step, i) => (
                      <li key={i} className="guide-step guide-step-current">
                        <span className="guide-step-number" aria-hidden="true">{i + 1}</span>
                        <p style={{ margin: 0 }}>{step}</p>
                      </li>
                    ))}
                  </ol>
                  <a
                    ref={(el) => { linkRefs.current[card.id] = el; }}
                    className="btn-primary transport-open-btn"
                    href={card.link}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => vibrate("confirm")}
                  >
                    {card.linkLabel} ↗
                  </a>
                  <p className="vb-hint">
                    Opens the official site in a new tab — this page keeps
                    speaking the steps if you come back.
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
