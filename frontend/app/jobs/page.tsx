"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { BwIcon, type BwIconName } from "@/components/icons/BwIcon";

import { vibrate } from "@/lib/haptics";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";

/**
 * /jobs — Jobs & freelance for people with disabilities.
 *
 * HONEST SCOPE: there is no public disability-jobs API, so PFVB does not
 * fake a job feed. It is a spoken, guided directory: government schemes,
 * disability-friendly job portals, and freelance platforms — each with
 * concrete first steps and a one-tap deep link to the official site.
 */

interface JobCard {
  id: string;
  iconName: BwIconName;
  emoji?: string;
  title: string;
  speak: string;
  link: string;
  linkLabel: string;
  steps: string[];
}

const CARDS: JobCard[] = [
  {
    id: "nhfdc",
    iconName: "building",
    title: "Government: NHFDC",
    speak:
      "N H F D C — the government corporation for persons with disabilities. Skill training, loans for self-employment, and job assistance.",
    link: "https://nhfdc.nic.in",
    linkLabel: "Open NHFDC website",
    steps: [
      "NHFDC runs free skill-training programmes for persons with disabilities.",
      "It gives concessional loans for self-employment and small business.",
      "Apply through their website or a State Channelising Agency; keep your UDID and disability certificate ready.",
    ],
  },
  {
    id: "youth4jobs",
    iconName: "handshake",
    title: "Youth4Jobs",
    speak:
      "Youth4Jobs — a non-profit that trains and places persons with disabilities in companies, free of cost.",
    link: "https://youth4jobs.org",
    linkLabel: "Open Youth4Jobs",
    steps: [
      "Register on their site — training and placement support is free.",
      "They place candidates in retail, IT, BPO, and data roles across India.",
      "Keep a soft copy of your UDID, resume, and education certificates ready.",
    ],
  },
  {
    id: "linkedin",
    iconName: "briefcase",
    title: "LinkedIn — disability jobs",
    speak:
      "LinkedIn job search with the word disability-friendly. Companies with inclusive hiring policies post here.",
    link: "https://www.linkedin.com/jobs/search/?keywords=disability%20inclusive",
    linkLabel: "Open LinkedIn search",
    steps: [
      "Create a free LinkedIn profile with your skills — many inclusive employers search there.",
      "Search keywords: 'disability inclusive', 'accessible workplace', 'work from home'.",
      "Your profile can mention accommodations you need — inclusive employers expect this.",
    ],
  },
  {
    id: "freelance",
    iconName: "laptop",
    title: "Freelance from home",
    speak:
      "Freelancing — work from home on Upwork, Fiverr, or Freelancer. Writing, data entry, design, coding, translation.",
    link: "https://www.upwork.com/nx/search/talent-details--disability/?q=disability",
    linkLabel: "Open Upwork",
    steps: [
      "Freelance platforms pay per project — start with small jobs to build ratings.",
      "Pick skills you already have: writing, translation (Hindi/English), data entry, voice-over, coding.",
      "Payments come through the platform — never pay anyone upfront for a 'job'. That is always a scam.",
    ],
  },
  {
    id: "swayam",
    iconName: "graduation",
    title: "Free skill courses",
    speak:
      "S W A Y A M — the government's free online course platform. Certificates from recognized universities, free to learn.",
    link: "https://swayam.gov.in",
    linkLabel: "Open SWAYAM",
    steps: [
      "Free courses in computers, languages, business, and more — learn at your own pace.",
      "Courses have subtitles and transcripts; certificates help your resume.",
      "Register free with just an email address.",
    ],
  },
  {
    id: "search",
    iconName: "search",
    title: "More options near me",
    speak:
      "Search for disability jobs and work-from-home jobs near your city.",
    link: "https://www.google.com/search?q=jobs+for+persons+with+disabilities+near+me",
    linkLabel: "Search Google",
    steps: [
      "Search: 'jobs for persons with disabilities' plus your city name.",
      "Also search 'work from home jobs without investment' — but never pay a joining fee.",
      "Your state's employment exchange (NCS: nationalcareerservice.gov.in) also lists jobs.",
    ],
  },
];

export default function JobsPage() {
  const [language, setLanguage] = useState<"hindi" | "english">("english");
  const { speak, unlockSpeech } = useVoiceOutput(language);
  const [openCard, setOpenCard] = useState<string | null>(null);

  const toggleCard = useCallback(
    (card: JobCard) => {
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
        <h1 className="navigate-title">Jobs &amp; freelance</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Work and earning — for people with disabilities. Honest note: PFVB
          does not host job listings; it guides you to real government schemes
          and inclusive platforms, with the steps spoken aloud, and launches
          them in one tap. Never pay anyone for a job.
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
                    className="btn-primary transport-open-btn"
                    href={card.link}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => vibrate("confirm")}
                  >
                    {card.linkLabel} ↗
                  </a>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
