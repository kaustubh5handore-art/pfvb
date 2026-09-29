"use client";

/**
 * Dora Screen Guide — per-route context scripts.
 *
 * Each entry describes what the user is looking at and what they can do,
 * in plain language. These are hand-written to match the REAL page
 * contents (the Phase 1 feature map) — Dora never invents capabilities,
 * so the guide can be quoted as ground truth for "Help" on any screen.
 */

import { DoraAction, doraActions } from "./actions";

export interface ScreenGuide {
  /** Literal route this guide describes. */
  route: string;
  /** Screen name, announced/spoken: "You are on Navigation." */
  screenName: string;
  /** What this screen is for — one plain sentence. */
  purpose: string;
  /** What the user can do here, step-oriented. */
  steps: string[];
  /** The exact phrases Dora accepts on this screen. */
  canSay: string[];
  /** Quick actions offered by the guide. */
  actions: DoraAction[];
}

const guides: ScreenGuide[] = [
  {
    route: "/",
    screenName: "Home",
    purpose:
      "This is your PFVB home — Dora, quick actions, and your tools by category.",
    steps: [
      "Tell Dora what you need — say it or type it.",
      "Quick actions: Navigate, Ask, Grievance, and SOS.",
      "Your tools are grouped by category — Navigate, Read, Civic, Communicate, Assist.",
      "The Accessibility Center adapts the whole app to you.",
    ],
    canSay: ["Navigate", "File a complaint", "Emergency", "Help", "Open settings"],
    actions: [
      doraActions.navigateTo(),
      doraActions.startGrievance(),
      doraActions.openAssist(),
      doraActions.openSettings(),
    ],
  },
  {
    route: "/assist",
    screenName: "Assistive tools",
    purpose: "The complete PFVB directory, grouped by category.",
    steps: [
      "Navigate: walking, journeys, weather, transport.",
      "Read & understand: documents, simplify, money.",
      "Civic services: complaints, portal guides, jobs.",
      "Communicate: captions and sound alerts.",
      "Safety: SOS and finding your phone.",
    ],
    canSay: ["Open settings", "Go back", "Help"],
    actions: [doraActions.openSettings(), doraActions.goBack()],
  },
  {
    route: "/navigate",
    screenName: "Navigation",
    purpose:
      "Point the camera ahead and PathFinder describes what is in front of you, out loud.",
    steps: [
      "Tap Start Navigation and allow the camera.",
      "Hold the phone ahead — cues are spoken every 2 seconds.",
      "RUKO! means stop now; a calm cue means keep going.",
      "Use Pause to stop, or Repeat to hear the last cue again.",
    ],
    canSay: ["Repeat", "Pause", "Stop", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.stopSpeech(), doraActions.goBack()],
  },
  {
    route: "/guide",
    screenName: "Portal Guide",
    purpose:
      "Step-by-step guidance through government portals like Aadhaar, ration card, and MGNREGA.",
    steps: [
      "Choose a service to see its steps.",
      "Each step is read aloud as you reach it.",
      "For OTPs and passwords: type them yourself — Dora never asks for them.",
    ],
    canSay: ["Next", "Repeat", "Go back", "Help"],
    actions: [doraActions.goBack(), doraActions.repeatLast()],
  },
  {
    route: "/grievance",
    screenName: "Grievance",
    purpose:
      "Say your problem in your own words and PFVB turns it into a formal complaint you can submit.",
    steps: [
      "Speak or type your complaint.",
      "Review the formal version PFVB prepares.",
      "Only submit when you are satisfied — submission always asks first.",
      "Past complaints are listed below and stay private to your session.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/ask",
    screenName: "Ask",
    purpose: "Ask any question about government processes and hear a plain-language answer.",
    steps: [
      "Type or speak your question.",
      "The answer is read aloud and shown as text.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/document",
    screenName: "Document Reader",
    purpose: "Photograph a card, letter, or notice and hear what it is and what to do next.",
    steps: [
      "Take a photo in good light.",
      "PFVB names the document and lists the next steps.",
      "If the photo is unclear, retake it — PFVB never guesses.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/sos",
    screenName: "Emergency help",
    purpose: "Reach your trusted contacts and national emergency numbers with huge buttons.",
    steps: [
      "Tap SOS to open your emergency panel.",
      "Tap a person to call, or SMS to message them with your location.",
      "112, 100 are always available without setup.",
    ],
    canSay: ["Go back", "Help"],
    actions: [doraActions.goBack()],
  },
  {
    route: "/journey",
    screenName: "Journey",
    purpose:
      "Tell PFVB where you want to go and it plans the route with spoken turn-by-turn guidance.",
    steps: [
      "Say or type your destination.",
      "Review the distance and route summary.",
      "Follow the spoken steps while walking.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/captions",
    screenName: "Live captions",
    purpose: "Turn spoken conversation into on-screen text in real time.",
    steps: [
      "Tap start and allow the microphone.",
      "Words appear as text while people speak.",
    ],
    canSay: ["Stop", "Go back", "Help"],
    actions: [doraActions.stopSpeech(), doraActions.goBack()],
  },
  {
    route: "/sound",
    screenName: "Sound alerts",
    purpose: "Get a big visual banner and vibration when important sounds happen around you.",
    steps: [
      "Tap start and allow the microphone.",
      "Doorbells, alarms, and loud sounds appear as banners.",
    ],
    canSay: ["Stop", "Go back", "Help"],
    actions: [doraActions.stopSpeech(), doraActions.goBack()],
  },
  {
    route: "/money",
    screenName: "Money reader",
    purpose: "Photograph an Indian banknote and hear which denomination it is.",
    steps: [
      "Lay the note flat and take a clear photo.",
      "PFVB speaks the denomination — it never guesses.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/simplify",
    screenName: "Simplify",
    purpose: "Turn difficult text into simple words you can act on.",
    steps: [
      "Paste or type the difficult text.",
      "PFVB returns a simple version, read aloud.",
    ],
    canSay: ["Repeat", "Go back", "Help"],
    actions: [doraActions.repeatLast(), doraActions.goBack()],
  },
  {
    route: "/access",
    screenName: "Access Mode",
    purpose:
      "The voice-first menu for blind users: PFVB speaks the options and you say where to go.",
    steps: [
      "Tap Start and allow the microphone.",
      "Say where you want to go — for example 'Navigate'.",
      "Owner face-unlock keeps voice control yours.",
    ],
    canSay: ["Navigate", "Help", "Go back"],
    actions: [doraActions.navigateTo(), doraActions.goBack()],
  },
  {
    route: "/settings",
    screenName: "Accessibility Center",
    purpose: "Every PFVB accessibility preference in one place, plus quick setup presets.",
    steps: [
      "Use Quick setup to apply a recommended combination.",
      "Adjust text, contrast, spacing, motion, and button sizes below.",
      "The read-aloud button appears when you enable it.",
    ],
    canSay: ["Bigger text", "High contrast", "Help"],
    actions: [doraActions.changeSetting("textSize", "large"), doraActions.changeSetting("highContrast", true)],
  },
  {
    route: "/reminders",
    screenName: "Reminders",
    purpose: "Spoken reminders for medicines, appointments, and tasks.",
    steps: [
      "Add a reminder with a time.",
      "Keep this page open — PFVB speaks the reminder when it is due.",
    ],
    canSay: ["Go back", "Help"],
    actions: [doraActions.goBack()],
  },
  {
    route: "/weather",
    screenName: "Weather",
    purpose: "Today's weather with practical advice — umbrella, heat, storms.",
    steps: ["Allow location, or check the summary directly."],
    canSay: ["Go back", "Help"],
    actions: [doraActions.goBack()],
  },
  {
    route: "/transport",
    screenName: "Transport help",
    purpose: "Find the nearest bus stop, railway station, ATM, hospital, or accessible toilet.",
    steps: ["Tap what you are looking for to see it on a map."],
    canSay: ["Go back", "Help"],
    actions: [doraActions.goBack()],
  },
];

const FALLBACK: ScreenGuide = {
  route: "*",
  screenName: "PFVB",
  purpose: "You are using PFVB — PathFinder navigation plus VoiceBridge assistance.",
  steps: [
    "Use Dora to say or type what you need.",
    "Open the menu to see all tools, or the Accessibility Center for settings.",
  ],
  canSay: ["Help", "Navigate", "Open settings"],
  actions: [doraActions.showHelp(), doraActions.openAssist()],
};

/** Exact-match lookup with a safe fallback for unknown routes. */
export function guideFor(pathname: string): ScreenGuide {
  return guides.find((g) => g.route === pathname) ?? FALLBACK;
}

export const ALL_GUIDES = guides;
