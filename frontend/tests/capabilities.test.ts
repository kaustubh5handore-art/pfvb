/**
 * Capability Engine tests (V2 Phase 1).
 *
 * Verifies: default profile, honest signal detection, explicit unknown
 * states, preference overrides, passive detection (NO permission
 * prompts), no biometric anything, and Dora consumption.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CapabilityProfile,
  getCapabilityProfile,
  getInteractionStrategy,
} from "@/lib/capabilities";
import { DEFAULT_SETTINGS } from "@/lib/settings";

// --- Test browser fixture --------------------------------------------------

interface StubBrowserOptions {
  mediaDevices?: boolean;
  speechRecognition?: boolean;
  speechSynthesis?: boolean;
  maxTouchPoints?: number;
  onLine?: boolean;
  media?: Record<string, boolean>;
}

function stubBrowser(options: StubBrowserOptions = {}) {
  const {
    mediaDevices = true,
    speechRecognition = true,
    speechSynthesis = true,
    maxTouchPoints = 0,
    onLine = true,
    media = {},
  } = options;
  // Preserve the real jsdom storage: the engine reads persisted settings
  // from window.localStorage, so tests must exercise the same store.
  const storage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  vi.stubGlobal("navigator", {
    mediaDevices: mediaDevices ? { getUserMedia: vi.fn() } : undefined,
    maxTouchPoints,
    onLine,
  } as unknown as Navigator);
  vi.stubGlobal("window", {
    matchMedia: (q: string) => ({ matches: media[q] ?? false }),
    localStorage: storage,
    ...(speechRecognition ? { SpeechRecognition: function () {} } : {}),
    ...(speechSynthesis ? { speechSynthesis: {} } : {}),
  } as unknown as Window & typeof globalThis);
}

beforeEach(() => {
  stubBrowser();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("capability profile defaults", () => {
  it("1. returns a complete default profile with a full desktop browser", () => {
    const profile = getCapabilityProfile(DEFAULT_SETTINGS);
    const expectedKeys: Array<keyof CapabilityProfile> = [
      "voiceInput", "textInput", "keyboardInput", "touchInput", "pointerInput",
      "cameraAvailable", "microphoneAvailable", "speechOutput", "online",
      "reducedMotion", "highContrast", "largeTargets", "readAloud",
      "simplifiedMode", "screenReader", "interactionPreference",
    ];
    for (const key of expectedKeys) {
      expect(profile[key], `missing capability: ${key}`).toBeDefined();
    }
    expect(profile.textInput).toBe("available");
    expect(profile.keyboardInput).toBe("available");
  });

  it("11. keeps screenReader unknown — never guessed from heuristics", () => {
    // Even with every plausible signal present, screen reader stays unknown.
    stubBrowser({ media: { "(forced-colors: active)": true } });
    const profile = getCapabilityProfile(DEFAULT_SETTINGS);
    expect(profile.screenReader).toBe("unknown");
  });

  it("12. detects passively — never calls getUserMedia", () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia },
      maxTouchPoints: 5,
      onLine: true,
    } as unknown as Navigator);
    getCapabilityProfile(DEFAULT_SETTINGS);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("13. creates and stores no biometric or capability-history data", () => {
    getCapabilityProfile(DEFAULT_SETTINGS);
    getCapabilityProfile(DEFAULT_SETTINGS);
    const keys = Object.keys(localStorage);
    expect(keys.filter((k) => /voice|biometric|capabilit|audio/i.test(k))).toHaveLength(0);
  });
});

describe("signal detection", () => {
  it("2. detects touch via maxTouchPoints", () => {
    stubBrowser({ maxTouchPoints: 5 });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).touchInput).toBe("available");
  });

  it("2b. reports touch unavailable on a zero-touch desktop", () => {
    stubBrowser({ maxTouchPoints: 0, media: { "(any-pointer: fine)": true } });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).touchInput).toBe("unavailable");
  });

  it("3. detects fine pointer via media queries", () => {
    stubBrowser({ media: { "(any-pointer: fine)": true } });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).pointerInput).toBe("available");
  });

  it("4. keyboardInput is available (PFVB UI affordance, by design)", () => {
    expect(getCapabilityProfile(DEFAULT_SETTINGS).keyboardInput).toBe("available");
  });

  it("5. reflects online and offline runtime state", () => {
    stubBrowser({ onLine: true });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).online).toBe("available");
    stubBrowser({ onLine: false });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).online).toBe("unavailable");
  });

  it("6. honors prefers-reduced-motion", () => {
    stubBrowser({ media: { "(prefers-reduced-motion: reduce)": true } });
    expect(getCapabilityProfile(DEFAULT_SETTINGS).reducedMotion).toBe("preferred");
  });

  it("7. honors forced-colors where the environment supports it", () => {
    stubBrowser({ media: { "(forced-colors: active)": true } });
    const profile = getCapabilityProfile(DEFAULT_SETTINGS);
    expect(profile.highContrast).toBe("available"); // in effect, not user-set here
  });

  it("8. camera/microphone availability follows mediaDevices presence", () => {
    const withApis = getCapabilityProfile(DEFAULT_SETTINGS);
    expect(withApis.cameraAvailable).toBe("available");
    expect(withApis.microphoneAvailable).toBe("available");

    stubBrowser({ mediaDevices: false, speechRecognition: false });
    const withoutApis = getCapabilityProfile(DEFAULT_SETTINGS);
    expect(withoutApis.cameraAvailable).toBe("unavailable");
    expect(withoutApis.microphoneAvailable).toBe("unavailable");
    expect(withoutApis.voiceInput).toBe("unavailable");
  });
});

describe("explicit user preferences (existing store)", () => {
  it("10. preference overrides mirror into the profile as preferred", () => {
    const profile = getCapabilityProfile({
      ...DEFAULT_SETTINGS,
      bigTargets: true,
      readAloud: true,
      simpleMode: true,
      reduceMotion: true,
    });
    expect(profile.largeTargets).toBe("preferred");
    expect(profile.readAloud).toBe("preferred");
    expect(profile.simplifiedMode).toBe("preferred");
    expect(profile.reducedMotion).toBe("preferred");
  });

  it("reads the SAME persisted pathfinder_settings store when no settings passed", () => {
    localStorage.setItem(
      "pathfinder_settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, bigTargets: true, interactionPreference: "voice" })
    );
    const profile = getCapabilityProfile();
    expect(profile.largeTargets).toBe("preferred");
    expect(profile.interactionPreference).toBe("voice");
  });
});

describe("Dora consumption + fallback chain", () => {
  it("14. Dora consumes the normalized profile (voice preferred + available → voice)", () => {
    const profile = getCapabilityProfile({
      ...DEFAULT_SETTINGS,
      interactionPreference: "voice",
    });
    const strategy = getInteractionStrategy(profile);
    expect(strategy.primary).toBe("voice");
    expect(strategy.voiceUsable).toBe(true);
  });

  it("14b. voice preferred but unavailable → text fallback with a plain reason", () => {
    stubBrowser({ mediaDevices: false, speechRecognition: false });
    const profile = getCapabilityProfile({
      ...DEFAULT_SETTINGS,
      interactionPreference: "voice",
    });
    const strategy = getInteractionStrategy(profile);
    expect(strategy.primary).toBe("text");
    expect(strategy.reason).toContain("typing");
  });

  it("14c. speech output unavailable → visible text remains the channel", () => {
    stubBrowser({ speechSynthesis: false });
    const profile = getCapabilityProfile(DEFAULT_SETTINGS);
    expect(profile.speechOutput).toBe("unavailable");
    expect(getInteractionStrategy(profile).speechUsable).toBe(false);
  });

  it("15. default (visual) preference → text leads, voice stays available", () => {
    const strategy = getInteractionStrategy(getCapabilityProfile(DEFAULT_SETTINGS));
    expect(strategy.primary).toBe("text");
    expect(strategy.voiceUsable).toBe(true);
  });
});
