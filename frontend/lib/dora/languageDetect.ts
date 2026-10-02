/**
 * First-launch language detection (V3 voice welcome) — deterministic,
 * offline, keyword/script scoring in the same family as the Dora intent
 * registry (lib/dora/intents.ts). No AI, no network, no new system.
 *
 * HONEST SCOPE: this is a heuristic for ONE welcome utterance, not perfect
 * language identification. It is right most of the time for the languages
 * PFVB supports and deliberately answers "low confidence" whenever it
 * cannot honestly decide — the caller then shows the language-choice
 * fallback. The user can always change the language later in settings.
 *
 * Signals, in order:
 *  1. Script: Tamil unicode range → tamil (unambiguous).
 *  2. Script: Devanagari → Hindi vs Marathi via distinctive-word scoring
 *     (both scripts share the range, so words must disambiguate).
 *  3. Latin/romanized text → token scoring across all four languages.
 *  4. The recognizer/device locale (e.g. mr-IN from navigator.language) is
 *     the platform's own signal — used ONLY to break ties, per the V3 rule
 *     "prefer the browser/platform speech recognition language capabilities".
 */

import type { Settings } from "@/lib/settings";

export type WelcomeLanguage = Settings["primaryLanguage"];

export interface LanguageDetection {
  language: WelcomeLanguage;
  confidence: "high" | "low";
}

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/;
const DEVANAGARI_SCRIPT = /[\u0900-\u097F]/;

/**
 * Distinctive words separating Hindi from Marathi inside the shared
 * Devanagari script. Chosen so a single marker is strong evidence;
 * common words usable in both languages are deliberately excluded.
 */
const HINDI_MARKERS = [
  "मदद", "मुझे", "मेरा", "मेरी", "मेरे", "करो", "करना", "करोगे",
  "हूँ", "हूं", "है", "हैं", "क्या", "आपकी", "आपका", "कैसे",
  "चाहिए", "बताओ", "दीजिए", "सकती",
];
const MARATHI_MARKERS = [
  "मला", "माझा", "माझी", "माझं", "आहे", "आहेत", "करा", "कशी", "काय",
  "तुमची", "तुमचं", "हवंय", "हवे", "पाहिजे", "तक्रार", "मदत",
  "सांगा", "लिहा", "शकते",
];

/** Latin-script (English or romanized) markers, matched on word tokens. */
const LATIN_MARKERS: Record<WelcomeLanguage, string[]> = {
  english: [
    "help", "hello", "hi", "start", "navigate", "complaint", "read",
    "money", "sos", "emergency", "please", "thanks", "thank", "need",
    "document", "want",
    // Distinctive navigation-request words real users say first — kept
    // narrow on purpose (no generic everyday words) so English detection
    // stays honest without swallowing romanized Indic speech.
    "show", "route", "college",
  ],
  hindi: [
    "madad", "karo", "karna", "karna", "mujhe", "mera", "meri", "mere",
    "kaise", "chahiye", "batao", "dikhao", "jana", "hai", "hun",
    // "rasta/raasta" is shared Hindi–Marathi vocabulary: listing it in both
    // keeps either language's phrase scoring honest — distinct words or the
    // device locale break the tie (never a silent guess).
    "rasta", "raasta",
  ],
  marathi: [
    "mala", "madat", "kara", "ahe", "aahes", "kashi", "kay", "majha",
    "maji", "tumcha", "tumchi", "sanga", "pahije", "have", "takrar",
    "jaycha", "jaychay", "dakhav", "dakhva", "rasta", "raasta",
  ],
  tamil: [
    "uthavi", "vendum", "venum", "enakku", "ennai", "seium", "seiya",
    "thoongal", "vaanga",
  ],
};

/** Recognition locale for a first utterance, before any language is known:
 *  the device's own locale when PFVB supports it, else Indian English. */
export function hintLocaleFromNavigator(
  navigatorLanguage: string | null | undefined
): string {
  const lang = (navigatorLanguage ?? "").toLowerCase();
  if (lang.startsWith("hi")) return "hi-IN";
  if (lang.startsWith("mr")) return "mr-IN";
  if (lang.startsWith("ta")) return "ta-IN";
  return "en-IN";
}

/** Map a BCP-47 locale to a supported language, or null. */
function languageFromLocale(locale: string | undefined): WelcomeLanguage | null {
  const prefix = (locale ?? "").toLowerCase().split(/[-_]/)[0];
  if (prefix === "hi") return "hindi";
  if (prefix === "mr") return "marathi";
  if (prefix === "ta") return "tamil";
  if (prefix === "en") return "english";
  return null;
}

function countIncludes(text: string, markers: string[]): number {
  let count = 0;
  for (const marker of markers) {
    if (text.includes(marker)) count += 1;
  }
  return count;
}

function countLatinTokens(text: string, markers: string[]): number {
  const tokens = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let count = 0;
  for (const token of tokens) {
    for (const marker of markers) {
      if (token === marker || (marker.length >= 4 && token.startsWith(marker))) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

const LOW_ENGLISH: LanguageDetection = { language: "english", confidence: "low" };

/**
 * Detect the PFVB language of one welcome utterance (typed or spoken and
 * transcribed). `recognizerLocale` is the locale the speech recognizer (or
 * the device) is operating in — used only as a tie-break signal.
 */
export function detectLanguage(
  rawText: string,
  recognizerLocale?: string
): LanguageDetection {
  const text = (rawText ?? "").trim();
  if (!text) return LOW_ENGLISH;

  const hasTamil = TAMIL_SCRIPT.test(text);
  const hasDevanagari = DEVANAGARI_SCRIPT.test(text);

  if (hasTamil && hasDevanagari) {
    // Mixed scripts in one utterance — cannot honestly decide.
    return LOW_ENGLISH;
  }
  if (hasTamil) return { language: "tamil", confidence: "high" };

  if (hasDevanagari) {
    const hindi = countIncludes(text, HINDI_MARKERS);
    const marathi = countIncludes(text, MARATHI_MARKERS);
    if (hindi > 0 && hindi > marathi) return { language: "hindi", confidence: "high" };
    if (marathi > 0 && marathi > hindi) return { language: "marathi", confidence: "high" };
    // Tie (or unknown words): only hi-/mr- locales can honestly disambiguate
    // the shared Devanagari script.
    const fromLocale = languageFromLocale(recognizerLocale);
    if (fromLocale === "hindi" || fromLocale === "marathi") {
      return { language: fromLocale, confidence: "high" };
    }
    return LOW_ENGLISH;
  }

  // Latin / romanized text — token scoring across all four languages.
  const scores: Array<{ language: WelcomeLanguage; score: number }> = (
    Object.keys(LATIN_MARKERS) as WelcomeLanguage[]
  ).map((language) => ({
    language,
    score: countLatinTokens(text, LATIN_MARKERS[language]),
  }));
  scores.sort((a, b) => b.score - a.score);
  if (scores[0].score === 0) {
    // No recognizable words at all — never guess from zero evidence, even
    // when a locale is known (gibberish typed on an English device is
    // still unknown, and honesty here is the fallback chooser's job).
    return LOW_ENGLISH;
  }
  if (scores[0].score > scores[1].score) {
    return { language: scores[0].language, confidence: "high" };
  }
  // Positive-but-tied evidence: the platform locale breaks the tie.
  const fromLocale = languageFromLocale(recognizerLocale);
  if (fromLocale) return { language: fromLocale, confidence: "high" };
  return LOW_ENGLISH;
}
