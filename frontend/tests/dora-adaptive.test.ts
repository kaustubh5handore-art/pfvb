/**
 * Dora adaptive consumption tests (V2 Phase 2).
 *
 * Verifies the initial Dora experience derives from the resolved
 * CapabilityProfile + InteractionStrategy: voice-first vs text-first vs
 * voice-unavailable vs offline variants, honest offline state, unchanged
 * intent routing, no permission requests, no diagnosis labels, no
 * biometric behavior.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDoraIntro } from "@/lib/dora/intro";
import { matchIntent } from "@/lib/dora/intents";
import { getCapabilityProfile, getInteractionStrategy } from "@/lib/capabilities";
import { doraStrings } from "@/lib/dora/i18n";
import { DEFAULT_SETTINGS } from "@/lib/settings";

interface StubOptions {
  mediaDevices?: boolean;
  speechRecognition?: boolean;
  speechSynthesis?: boolean;
  maxTouchPoints?: number;
  onLine?: boolean;
  media?: Record<string, boolean>;
}

function stubBrowser(options: StubOptions = {}) {
  const {
    mediaDevices = true,
    speechRecognition = true,
    speechSynthesis = true,
    maxTouchPoints = 0,
    onLine = true,
    media = {},
  } = options;
  // Preserve the real jsdom storage: the engine reads persisted settings
  // from window.localStorage.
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

function profileFor(prefs: Partial<typeof DEFAULT_SETTINGS>) {
  const profile = getCapabilityProfile({ ...DEFAULT_SETTINGS, ...prefs });
  return { profile, strategy: getInteractionStrategy(profile) };
}

beforeEach(() => {
  stubBrowser();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("adaptive intro variants", () => {
  it("voice preferred + voice available → voice may lead", () => {
    const { profile, strategy } = profileFor({ interactionPreference: "voice" });
    expect(strategy.primary).toBe("voice");
    const intro = getDoraIntro(profile, true);
    expect(intro.variant).toBe("voice");
    expect(intro.voiceOffered).toBe(true);
    expect(doraStrings("english").greetingVoice).toMatch(/microphone/i);
  });

  it("voice preferred + voice unavailable → text and quick actions lead", () => {
    stubBrowser({ mediaDevices: false, speechRecognition: false });
    const { profile, strategy } = profileFor({ interactionPreference: "voice" });
    expect(strategy.primary).toBe("text");
    const intro = getDoraIntro(profile, true);
    expect(intro.variant).toBe("no-voice");
    expect(intro.voiceOffered).toBe(false);
    expect(doraStrings("english").voiceNoteNoVoice).toMatch(/typing/i);
  });

  it("text/visual preference → visual/text leads", () => {
    const { profile, strategy } = profileFor({ interactionPreference: "visual" });
    expect(strategy.primary).toBe("text");
    const intro = getDoraIntro(profile, true);
    expect(intro.variant).toBe("text");
    expect(doraStrings("english").greetingText).toMatch(/Voice is optional/i);
  });

  it("offline → honest offline intro naming on-device tools", () => {
    const { profile, strategy } = profileFor({});
    const intro = getDoraIntro(profile, false);
    expect(intro.variant).toBe("offline");
    expect(intro.offline).toBe(true);
    expect(doraStrings("english").offline).toMatch(/offline/i);
    expect(doraStrings("english").offline).toMatch(/SOS/);
  });
});

describe("honest states and protected behavior", () => {
  it("no permission request during intro/intent resolution", () => {
    const getUserMedia = vi.fn();
    stubBrowser({ mediaDevices: true });
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia },
      maxTouchPoints: 0,
      onLine: true,
    } as unknown as Navigator);
    getDoraIntro(getCapabilityProfile(DEFAULT_SETTINGS), true);
    matchIntent("file a complaint");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("no diagnosis or disability labels in Dora wording", () => {
    const { profile, strategy } = profileFor({ interactionPreference: "voice" });
    const intro = getDoraIntro(profile, true);
    const text = `${intro.greeting} ${intro.voiceNote ?? ""}`.toLowerCase();
    for (const banned of ["blind", "deaf", "disability", "disabled", "impair"]) {
      expect(text).not.toContain(banned);
    }
  });

  it("no biometric behavior: no MediaRecorder, no voice storage", () => {
    const recorderSpy = vi.fn();
    vi.stubGlobal(
      "MediaRecorder",
      class {
        constructor() {
          recorderSpy();
        }
      }
    );
    getDoraIntro(getCapabilityProfile(DEFAULT_SETTINGS), true);
    matchIntent("file a complaint");
    expect(recorderSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem("pathfinder_settings")).toBeNull();
  });

  it("same intents remain reachable after the adaptive layer", () => {
    expect(matchIntent("I want to file a complaint")?.type).toBe("start_grievance");
    expect(matchIntent("Open navigation")?.type).toBe("navigate_to");
    expect(matchIntent("What can I do?")?.type).toBe("open_assist");
    expect(matchIntent("How do I get emergency help?")?.type).toBe("open_sos");
  });
});
