"use client";

/**
 * PFVB Capability Engine (V2 Phase 1) — one normalized profile answering:
 *
 *   "What interaction channels appear to be available right now, and what
 *    interaction preferences has the user explicitly selected?"
 *
 * Hard rules:
 *  - PASSIVE detection only. This module NEVER calls getUserMedia, never
 *    triggers a permission prompt, never records audio, and never stores
 *    capability history. It reads existing browser properties and the
 *    existing pathfinder_settings store — nothing else.
 *  - It does NOT detect or infer disabilities, screen readers, hearing,
 *    speech ability, or medical conditions. `screenReader` is always
 *    "unknown" because browsers do not reliably expose it.
 *  - Voice input "available" means: PFVB can *potentially request*
 *    microphone/speech interaction through supported browser APIs. It
 *    does NOT mean the mic is active, consented, recorded, or that any
 *    voiceprint exists.
 *  - `keyboardInput` is a product affordance statement (PFVB's UI is
 *    keyboard-operable), not a device-sniffing claim.
 *
 * Preference-mirrored fields use "preferred" when the user enabled them
 * and "unavailable" when they did not — Dora reads `=== "preferred"`.
 */

import { Settings, readStoredSettings } from "./settings";

export type CapabilityState =
  | "available" // signal or preference is in effect
  | "unavailable" // signal absent, or preference not enabled
  | "preferred" // user explicitly selected this (subset of in-effect)
  | "unknown"; // the browser cannot honestly tell

export interface CapabilityProfile {
  // Input channels
  voiceInput: CapabilityState;
  textInput: CapabilityState;
  keyboardInput: CapabilityState;
  touchInput: CapabilityState;
  pointerInput: CapabilityState;
  // Device APIs (passive availability — no permission requested)
  cameraAvailable: CapabilityState;
  microphoneAvailable: CapabilityState;
  // Output
  speechOutput: CapabilityState;
  // Runtime
  online: CapabilityState;
  // Preference-mirrored (in effect / not in effect)
  reducedMotion: CapabilityState;
  highContrast: CapabilityState;
  largeTargets: CapabilityState;
  readAloud: CapabilityState;
  simplifiedMode: CapabilityState;
  // Deliberately unknown
  screenReader: CapabilityState;
  // Platform device-authentication API (WebAuthn) — passive presence check.
  // "available" means the platform COULD offer device authentication if a
  // future product adds accounts; it is NOT a login and PFVB stores no
  // biometric templates (future native-shell capability).
  platformAuth: CapabilityState;
  // Echo of the user's selected interaction preference
  interactionPreference: "voice" | "visual";
}

/** Safe matchMedia read — null when the environment can't answer. */
function mediaQuery(query: string): boolean | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  try {
    return window.matchMedia(query).matches;
  } catch {
    return null;
  }
}

function fromPreference(enabled: boolean): CapabilityState {
  return enabled ? "preferred" : "unavailable";
}

/**
 * Resolve the normalized capability profile. Pure and side-effect free:
 * reads navigator/window properties and (optionally) the caller's
 * already-loaded settings; when omitted it reads the SAME
 * pathfinder_settings store the rest of PFVB uses.
 */
export function getCapabilityProfile(settings?: Settings): CapabilityProfile {
  const prefs = settings ?? readStoredSettings();
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const w = typeof window !== "undefined" ? window : undefined;

  // --- Passive browser signals -------------------------------------------
  const hasMediaDevices = Boolean(nav && nav.mediaDevices && nav.mediaDevices.getUserMedia);
  const hasSpeechRecognition = Boolean(
    w &&
      ((w as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ||
        (w as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition)
  );
  const hasSpeechSynthesis = Boolean(w && "speechSynthesis" in w);
  const touchPoints = nav && typeof nav.maxTouchPoints === "number" ? nav.maxTouchPoints : null;

  const coarsePointer = mediaQuery("(any-pointer: coarse)");
  const finePointer = mediaQuery("(any-pointer: fine)");
  const prefersReducedMotion = mediaQuery("(prefers-reduced-motion: reduce)");
  const forcedColors = mediaQuery("(forced-colors: active)");

  // --- Input channels ------------------------------------------------------
  // Voice: the APIs exist so PFVB *could* ask later — permission is a
  // separate, explicit, user-initiated step on the feature pages.
  const voiceInput: CapabilityState =
    hasMediaDevices && hasSpeechRecognition ? "available" : "unavailable";

  const touchInput: CapabilityState =
    coarsePointer === true || (touchPoints !== null && touchPoints > 0)
      ? "available"
      : coarsePointer === false && touchPoints === 0
        ? "unavailable"
        : "unknown"; // environment can't answer honestly

  const pointerInput: CapabilityState =
    finePointer === true || coarsePointer === true
      ? "available"
      : finePointer === false && coarsePointer === false
        ? "unavailable"
        : "unknown";

  // --- Output --------------------------------------------------------------
  const speechOutput: CapabilityState = hasSpeechSynthesis ? "available" : "unavailable";

  // --- Runtime -------------------------------------------------------------
  const online: CapabilityState =
    nav && typeof nav.onLine === "boolean" ? (nav.onLine ? "available" : "unavailable") : "available";

  // --- Preference-mirrored -------------------------------------------------
  const reducedMotion: CapabilityState =
    prefs.reduceMotion || prefersReducedMotion === true ? "preferred" : "unavailable";

  const highContrast: CapabilityState =
    prefs.highContrast || forcedColors === true
      ? prefs.highContrast
        ? "preferred"
        : "available" // system-level forced colors — in effect, not user-selected here
      : "unavailable";

  return {
    voiceInput,
    textInput: "available", // typing is inherent to the web UI (product affordance)
    keyboardInput: "available", // PFVB's UI is keyboard-operable by design
    touchInput,
    pointerInput,
    cameraAvailable: hasMediaDevices ? "available" : "unavailable",
    microphoneAvailable: hasMediaDevices ? "available" : "unavailable",
    speechOutput,
    online,
    reducedMotion,
    highContrast,
    largeTargets: fromPreference(prefs.bigTargets),
    readAloud: fromPreference(prefs.readAloud),
    simplifiedMode: fromPreference(prefs.simpleMode),
    screenReader: "unknown", // browsers do not reliably expose this — never guessed
    platformAuth:
      typeof PublicKeyCredential !== "undefined" ? "available" : "unknown",
    interactionPreference: prefs.interactionPreference,
  };
}

export interface InteractionStrategy {
  /** The channel Dora should lead with on this surface. */
  primary: "voice" | "text";
  /** Voice input can actually be offered right now. */
  voiceUsable: boolean;
  /** Spoken output can actually be offered right now. */
  speechUsable: boolean;
  /** Plain-language reason — safe to show or speak to the user. */
  reason: string;
}

/**
 * Fallback chain: preferred interaction → available alternative →
 * accessible UI. Voice preference with no voice channel degrades to
 * text/quick actions; missing speech output degrades to visible text.
 */
export function getInteractionStrategy(profile: CapabilityProfile): InteractionStrategy {
  const voiceUsable = profile.voiceInput === "available";
  const speechUsable = profile.speechOutput === "available";

  if (profile.interactionPreference === "voice" && voiceUsable) {
    return {
      primary: "voice",
      voiceUsable,
      speechUsable,
      reason: "Voice preferred and available.",
    };
  }
  if (profile.interactionPreference === "voice" && !voiceUsable) {
    return {
      primary: "text",
      voiceUsable: false,
      speechUsable,
      reason: "Voice isn't available right now — typing and quick actions work fully.",
    };
  }
  // Visual preference, or no preference expressed: text leads, voice stays
  // available as an option on the surfaces that offer it.
  return {
    primary: "text",
    voiceUsable,
    speechUsable,
    reason: "Text and buttons lead; voice remains available where supported.",
  };
}
