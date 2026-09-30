/**
 * Multilingual Dora tests (V2 Phase 3).
 *
 * Four languages, honest voice/locale handling, Marathi priority
 * validation, question-safe routing (multilingual), and catalog
 * completeness.
 */
import { describe, expect, it } from "vitest";

import { matchIntent } from "@/lib/dora/intents";
import {
  DORA_STRINGS,
  doraStrings,
  pickVoice,
  recognitionLocale,
} from "@/lib/dora/i18n";
import { readStoredSettings } from "@/lib/settings";

const LANGUAGES = ["english", "hindi", "marathi", "tamil"] as const;

// --- Four language preference states ----------------------------------------

it("catalog covers all four languages with complete, non-empty strings", () => {
  for (const lang of LANGUAGES) {
    const strings = doraStrings(lang);
    for (const [key, value] of Object.entries(strings)) {
      expect(typeof value, `${lang}.${key} type`).toBe("string");
      expect(value.length, `${lang}.${key} empty`).toBeGreaterThan(0);
    }
  }
  // The greetings must actually differ per language.
  const greetings = LANGUAGES.map((l) => doraStrings(l).greetingText);
  expect(new Set(greetings).size).toBe(4);
});

it("recognition locale follows the primary language", () => {
  expect(recognitionLocale("english")).toBe("en-IN");
  expect(recognitionLocale("hindi")).toBe("hi-IN");
  expect(recognitionLocale("marathi")).toBe("mr-IN");
  expect(recognitionLocale("tamil")).toBe("ta-IN");
});

it("primary language persists through the existing settings store", () => {
  localStorage.setItem(
    "pathfinder_settings",
    JSON.stringify({ ...readStoredSettings(), primaryLanguage: "marathi" })
  );
  expect(readStoredSettings().primaryLanguage).toBe("marathi");
  localStorage.removeItem("pathfinder_settings");
});

// --- Marathi priority validation (matchIntent matrix) ------------------------

it("Marathi: help reaches the screen guide", () => {
  expect(matchIntent("मदद")?.type).toBe("show_help");
});

it("Marathi: navigating somewhere opens Navigation", () => {
  expect(matchIntent("रस्ता दाखव")?.type).toBe("navigate_to");
});

it("Marathi: opening documents opens Document Reader", () => {
  expect(matchIntent("दस्तावेज उघड")?.route).toBe("/document");
});

it("Marathi: repeating an answer repeats", () => {
  expect(matchIntent("पुन्हा सांग")?.type).toBe("repeat_last");
});

it("Marathi: going back goes back", () => {
  expect(matchIntent("मागे जा")?.type).toBe("go_back");
});

it("Marathi: opening accessibility settings opens settings", () => {
  expect(matchIntent("सेटिंग्ज उघड")?.type).toBe("open_settings");
});

// --- Question-safe routing (multilingual regression) ------------------------

it("Marathi question about documents goes to Ask, not Document Reader", () => {
  const action = matchIntent("रेशन कार्डसाठी कोणती कागदपत्रे लागतात?");
  // null = no deterministic action → the caller routes it to Ask.
  expect(action).toBeNull();
});

it("Hindi question about documents goes to Ask, not Document Reader", () => {
  expect(matchIntent("रेशन कार्ड के लिए क्या दस्तावेज़ चाहिए?")).toBeNull();
});

it("imperative document command still opens Document Reader", () => {
  expect(matchIntent("Open document reader")?.route).toBe("/document");
});

// --- Speech output: honest voice handling ------------------------------------

it("prefers an installed voice matching the primary language", () => {
  const voices = [
    { lang: "en-US", voiceURI: "v-en" },
    { lang: "hi-IN", voiceURI: "v-hi" },
  ];
  expect(pickVoice(voices, "hindi", null).voiceURI).toBe("v-hi");
  expect(pickVoice(voices, "english", null).voiceURI).toBe("v-en");
  expect(pickVoice(voices, "hindi", "v-en").voiceURI).toBe("v-en"); // explicit choice wins
});

it("no matching voice for a non-English language → text stays the channel", () => {
  const voices = [{ lang: "en-US", voiceURI: "v-en" }];
  expect(pickVoice(voices, "tamil", null).voiceURI).toBeNull();
});

// --- Dora fixed strings localize (spot checks) -------------------------------

it("greeting text localizes per language", () => {
  expect(doraStrings("english").greetingText).toMatch(/Dora/);
  expect(doraStrings("hindi").greetingText).toMatch(/डोरा/);
  expect(doraStrings("marathi").greetingText).toMatch(/डोरा/);
  expect(doraStrings("tamil").greetingText).toMatch(/டோரா/);
});
