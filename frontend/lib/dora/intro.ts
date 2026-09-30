"use client";

/**
 * Dora adaptive intro (V2 Phase 2) — the initial Dora message derives from
 * the resolved CapabilityProfile + InteractionStrategy, so the first thing
 * a user reads reflects what actually works on their device right now.
 *
 * No disability labels: the wording describes channels and preferences.
 * No listening claims: the mic only listens after the user presses it.
 */

import { CapabilityProfile, getInteractionStrategy } from "@/lib/capabilities";

export interface DoraIntro {
  greeting: string;
  /** Whether the microphone control should be offered on this surface. */
  voiceOffered: boolean;
  /** Plain-language note shown near the input when voice is unavailable. */
  voiceNote: string | null;
  /** Whether the device is currently offline (honest runtime state). */
  offline: boolean;
}

export function getDoraIntro(
  profile: CapabilityProfile,
  online: boolean
): DoraIntro {
  const strategy = getInteractionStrategy(profile);

  if (!online) {
    return {
      greeting:
        "You appear to be offline. On-device tools (SOS, reminders, captions, sound alerts) still work — AI answers and saving need the internet.",
      voiceOffered: strategy.voiceUsable,
      voiceNote: null,
      offline: true,
    };
  }

  if (!strategy.voiceUsable) {
    return {
      greeting:
        "Hi, I'm Dora. Voice isn't available right now — type below or use the quick buttons. Everything works.",
      voiceOffered: false,
      voiceNote: "Voice input isn't available in this browser. Typing works fully.",
      offline: false,
    };
  }

  if (profile.interactionPreference === "voice") {
    return {
      greeting:
        "Hi, I'm Dora. Press the microphone and tell me what you need — or type below. I can navigate, read documents, file complaints, and more.",
      voiceOffered: true,
      voiceNote: null,
      offline: false,
    };
  }

  return {
    greeting:
      "Hi, I'm Dora. Tell me what you need — navigate, read a document, file a complaint, or ask anything. Voice is optional.",
    voiceOffered: true,
    voiceNote: null,
    offline: false,
  };
}
