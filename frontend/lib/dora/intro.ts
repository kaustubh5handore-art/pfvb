"use client";

/**
 * Dora adaptive intro (V2 Phase 2/3) — decides WHICH intro variant fits
 * the resolved CapabilityProfile + runtime state. The variant is pure
 * logic; the localized greeting text lives in lib/dora/i18n.ts.
 *
 * No disability labels: the wording describes channels and preferences.
 * No listening claims: the mic only listens after the user presses it.
 */

import { CapabilityProfile, getInteractionStrategy } from "@/lib/capabilities";

export type DoraIntroVariant = "offline" | "no-voice" | "voice" | "text";

export interface DoraIntro {
  variant: DoraIntroVariant;
  /** Whether the microphone control should be offered on this surface. */
  voiceOffered: boolean;
  /** Whether the device is currently offline (honest runtime state). */
  offline: boolean;
}

export function getDoraIntro(
  profile: CapabilityProfile,
  online: boolean
): DoraIntro {
  const strategy = getInteractionStrategy(profile);

  if (!online) {
    return { variant: "offline", voiceOffered: strategy.voiceUsable, offline: true };
  }

  if (!strategy.voiceUsable) {
    return { variant: "no-voice", voiceOffered: false, offline: false };
  }

  if (profile.interactionPreference === "voice") {
    return { variant: "voice", voiceOffered: true, offline: false };
  }

  return { variant: "text", voiceOffered: true, offline: false };
}
