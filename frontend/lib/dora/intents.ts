"use client";

import { DoraAction, doraActions, DORA_LANGUAGES, DoraSettingKey } from "./actions";
import { detectDestinationNavigation } from "./navigationGoal";

/**
 * Deterministic intent matching for Dora — keyword tables first, then a
 * Levenshtein fallback (same approach as the existing useVoiceCommands
 * hook). NO LLM here: unmatched text falls through to the existing
 * /api/ask endpoint by the caller, which has its own safety wrapping.
 *
 * Multilingual keywords cover the core intents in the four supported
 * languages; longer free-form utterances match on contained keywords so
 * "I want to file a complaint about the road" still resolves.
 */

/** Minimum length for fuzzy (Levenshtein) word matching. */
const FUZZY_MIN_LENGTH = 4;
/** Normalized token distance that still counts as a keyword match. */
const FUZZY_DISTANCE = 1;

interface IntentRule {
  /** Any of these keywords/phrases (case-insensitive, contained) triggers. */
  keywords: string[];
  build: () => DoraAction;
}

const RULES: IntentRule[] = [
  {
    keywords: ["emergency", "sos", "help me now", "ambulance", "police", "आपातकाल", "पुलिस", "आपत्काल"],
    build: () => doraActions.openSos(),
  },
  {
    keywords: ["complaint", "grievance", "file a complaint", "शिकायत", "शिकायत", "तक्रार", "புகார்"],
    build: () => doraActions.startGrievance(),
  },
  {
    // Destination navigation (/journey asks for the destination when it is
    // not specific — see the /journey screen guide; the /dora page documents
    // "I want to go to college." → Journey). Keywords include the Marathi
    // "want to go" inflections (जायचा/जायचं/जायची — जायचंय alone missed real
    // utterances like "मला कॉलेजला जायचा रस्ता दाखव") and romanized forms,
    // because recognizers sometimes transcribe Indic speech as roman text.
    // This rule sits BEFORE the bare walk rule deliberately: both "जायचा"
    // and "रस्ता" are 5 code points, and longest-contained-keyword matching
    // resolves ties by rule order — a destination-bearing request must
    // enter the journey flow that asks for the exact place, never generic
    // Ask. Bare show-me-the-way phrases (no destination marker) still
    // match only the walk rule below and keep opening the camera walk.
    keywords: [
      "go to", "journey", "route to", "मैं जाना", "जाना है", "जायचंय",
      "जायचा", "जायचं", "जायची", "जाणार",
      "रास्ता दिखाओ", "रास्ता बताओ", "रास्ता दिखाइए",
      "போகணும்", "போக வேண்டும்", "வழி காட்டு",
      // Agglutinated Tamil destination forms: "கல்லூரிக்கு செல்லும்
      // வழியைக் காட்டு" (show me the way that goes to college). The bare
      // walk keyword "வழி" stays camera-only; these longer variants make
      // destination-bearing requests reach /journey.
      "செல்லும்", "வழியைக்", "காட்டு",
      "jaycha", "jaychay", "rasta dikhao", "raasta dikhao", "rasta batao",
      "poganum",
    ],
    build: () => doraActions.openFeature("/journey"),
  },
  {
    keywords: ["navigate", "navigation", "navigate", "take me", "walk", "directions", "camera", "path", "रास्ता", "नेविगेट", "रस्ता", "नेव्हिगेट", "வழி", "rasta", "raasta"],
    build: () => doraActions.navigateTo(),
  },
  {
    keywords: ["weather", "rain", "बारिश", "मौसम", "हवामान", "வானிலை"],
    build: () => doraActions.openFeature("/weather"),
  },
  {
    keywords: ["transport", "bus stop", "railway station", "atm", "hospital", "toilet", "बस स्टैंड", "स्टेशन", "स्टेशन"],
    build: () => doraActions.openFeature("/transport"),
  },
  {
    keywords: ["read document", "read this", "document", "photo", "इसे पढ़ो", "दस्तावेज़", "दस्तावेज", "दस्तऐवज", "ஆவண"],
    build: () => doraActions.openFeature("/document"),
  },
  {
    keywords: ["money", "note", "banknote", "currency", "पैसे", "नोट", "नोट"],
    build: () => doraActions.openFeature("/money"),
  },
  {
    keywords: ["simplify", "simpler words", "explain simply", "सरल"],
    build: () => doraActions.openFeature("/simplify"),
  },
  {
    keywords: ["captions", "caption", "subtitle", "कैप्शन", "कैप्शन"],
    build: () => doraActions.openFeature("/captions"),
  },
  {
    keywords: ["sound alert", "doorbell", "alarm", "घंटी", "अलार्म"],
    build: () => doraActions.openFeature("/sound"),
  },
  {
    keywords: ["remind", "reminder", "याद", "रिमाइंडर"],
    build: () => doraActions.openFeature("/reminders"),
  },
  {
    keywords: ["jobs", "job", "work", "mgnrega", "नौकरी", "काम", "नोकरी"],
    build: () => doraActions.openFeature("/jobs"),
  },
  {
    keywords: ["what can you do", "what can i do", "what can dora do", "all features", "all options", "everything", "सब कुछ"],
    build: () => doraActions.openAssist(),
  },
  {
    keywords: ["civic services", "government services list", "show me civic", "civic"],
    build: () => doraActions.openFeature("/assist#civic"),
  },
  {
    keywords: ["navigation tools", "show me navigation", "navigation category"],
    build: () => doraActions.openFeature("/assist#navigate"),
  },
  {
    keywords: ["reading tools", "show me reading", "read and understand"],
    build: () => doraActions.openFeature("/assist#read"),
  },
  {
    keywords: ["access mode", "access", "एक्सेस", "एक्सेस"],
    build: () => doraActions.openFeature("/access"),
  },
  {
    keywords: ["settings", "preferences", "सेटिंग", "सेटिंग्ज", "सेटिंग्स"],
    build: () => doraActions.openSettings(),
  },
  {
    keywords: ["help", "where am i", "मदद", "मदत", "உதவி", "मी कुठे आहे", "நான் எங்கே"],
    build: () => doraActions.showHelp(),
  },
  {
    keywords: ["start over", "start again", "फिर से शुरू", "पुन्हा सुरू"],
    build: () => doraActions.startOver(),
  },
  {
    keywords: ["cancel", "stop that", "रद्द", "रद्द करा", "ரத்து"],
    build: () => doraActions.cancelPending(),
  },
  {
    keywords: ["continue", "go on", "जारी रखें", "सुरू ठेवा", "தொடர்"],
    build: () => doraActions.continueLastFeature(),
  },
  {
    keywords: ["go back", "back", "पीछे", "मागे"],
    build: () => doraActions.goBack(),
  },
  {
    keywords: ["repeat", "say again", "फिर", "दोबारा", "पुन्हा"],
    build: () => doraActions.repeatLast(),
  },
  {
    keywords: ["stop", "quiet", "be quiet", "रुको", "चुप", "थांब"],
    build: () => doraActions.stopSpeech(),
  },
  {
    keywords: ["read aloud", "read the page", "read out"],
    build: () => doraActions.readPageAloud(),
  },
];

// Settings intents: "make the text bigger" / "high contrast" / "read aloud"…
const SETTING_RULES: Array<{
  keywords: string[];
  key: DoraSettingKey;
  value: boolean | string;
  phrase: RegExp;
}> = [
  {
    keywords: ["bigger text", "text bigger", "larger text", "increase text", "text size", "बड़ा टेक्स्ट", "मोठा मजकूर"],
    key: "textSize",
    value: "large",
    phrase: /bigger|larger|increase/i,
  },
  {
    keywords: ["high contrast", "contrast", "कंट्रास्ट"],
    key: "highContrast",
    value: true,
    phrase: /on|enable|turn/i,
  },
  {
    keywords: ["read aloud", "read the page"],
    key: "readAloud",
    value: true,
    phrase: /turn on|enable|show/i,
  },
  {
    keywords: ["bigger buttons", "large buttons", "बड़े बटन"],
    key: "bigTargets",
    value: true,
    phrase: /bigger|larger|on/i,
  },
];

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = curr;
  }
  return prev[n];
}

function normalize(text: string): string {
  return text.toLowerCase().trim().replace(/\s+/g, " ");
}

/** Intents that stay valid even inside a question ("How do I get
 *  emergency help?", "What can I do?") — everything else yields to Ask
 *  when the utterance is question-shaped. */
const QUESTION_SAFE_TYPES = new Set([
  "open_sos",
  "show_help",
  "open_settings",
  "go_back",
  "open_assist", // "What can I do?" is a capability question → the directory answers it
]);

function isQuestionShaped(text: string): boolean {
  // Multilingual question markers (V2 Phase 3): Devanagari and Tamil word
  // boundaries are unreliable with ASCII \b, so question words are matched
  // as contained substrings — each is distinctive enough in context.
  const markers = ["क्या", "कैसे", "कौन", "कहाँ", "काय", "कसे", "कोणती", "என்ன", "எப்படி", "எந்த"];
  return (
    text.includes("?") ||
    /^(what|how|when|where|why|who|is|are|do|does|can|which)\b/i.test(text) ||
    markers.some((m) => text.includes(m))
  );
}

/**
 * Match free text to a Dora action. Returns null when nothing matches —
 * the caller then falls back to the existing /api/ask for a real answer
 * (never to a fabricated capability).
 */
export function matchIntent(rawText: string): DoraAction | null {
  const text = normalize(rawText);
  if (!text) return null;

  // 1. Language change: "switch to hindi" / "भाषा हिंदी"
  for (const lang of DORA_LANGUAGES) {
    if (
      (text.includes("language") || text.includes("भाषा") || text.includes("भाषा")) &&
      text.includes(lang)
    ) {
      return doraActions.changeLanguage(lang);
    }
  }

  // Questions are answered by Ask, not by opening tools — except safety.
  const questionShaped = isQuestionShaped(text);

  // 2. Contained-keyword rules (longest phrase wins for precision).
  let best: { rule: IntentRule; len: number } | null = null;
  for (const rule of RULES) {
    for (const keyword of rule.keywords) {
      if (text.includes(keyword) && (!best || keyword.length > best.len)) {
        best = { rule, len: keyword.length };
      }
    }
  }

  // 2b. Destination-navigation goal refinement (Step 14, deterministic).
  // A clear "get to <place>" / "<place> का रास्ता दाखव" goal upgrades the
  // camera walk to the Journey flow and rescues destination phrases that
  // the question gate would otherwise drop to Ask ("कॉलेजला कसे जायचे?",
  // "how do I get to college?"). It deliberately does NOT override safety
  // or workflow intents (SOS, grievance, settings, help): those always win.
  const bestType = best ? best.rule.build().type : null;
  const goal =
    !best || bestType === "navigate_to" || bestType === "open_feature"
      ? detectDestinationNavigation(text)
      : null;
  if (goal) {
    return doraActions.openFeature("/journey", goal.destination || undefined);
  }

  if (best) {
    const action = best.rule.build();
    if (!questionShaped || QUESTION_SAFE_TYPES.has(action.type)) {
      return action;
    }
  }

  // 3. Settings rules (phrase + keyword together).
  for (const rule of SETTING_RULES) {
    if (rule.keywords.some((k) => text.includes(k)) && rule.phrase.test(text)) {
      return doraActions.changeSetting(rule.key, rule.value);
    }
  }

  // 4. Fuzzy single-word fallback for close typos ("naviagte", "grevance").
  const words = text.split(" ");
  for (const rule of RULES) {
    for (const keyword of rule.keywords) {
      if (keyword.length < FUZZY_MIN_LENGTH || keyword.includes(" ")) continue;
      for (const word of words) {
        if (Math.abs(word.length - keyword.length) > FUZZY_DISTANCE) continue;
        if (levenshtein(word, keyword) <= FUZZY_DISTANCE) {
          const action = rule.build();
          if (questionShaped && !QUESTION_SAFE_TYPES.has(action.type)) continue;
          return action;
        }
      }
    }
  }

  return null;
}
