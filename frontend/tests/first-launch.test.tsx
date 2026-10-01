import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pushSpy = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), back: vi.fn() }),
}));

import VoiceWelcome from "@/components/VoiceWelcome";
import { matchIntent } from "@/lib/dora/intents";
import { doraStrings } from "@/lib/dora/i18n";
import { detectLanguage } from "@/lib/dora/languageDetect";
import { isFirstLaunch, ONBOARDING_DONE, ONBOARDING_FLAG, ONBOARDING_VOICE_DONE } from "@/lib/firstLaunch";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * V3 first-launch voice welcome — covers the 16 required behaviors:
 * welcome on first launch, skip for returning users, mic permission only
 * after a user action, per-language detection, low-confidence fallback,
 * settings-store integration, Dora response language, voice-unavailable
 * and text fallbacks, and untouched Dora intents / onboarding / settings.
 */

// --- jsdom/React act environment -------------------------------------------
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// --- Fake SpeechRecognition -------------------------------------------------
class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  interimResults = false;
  maxAlternatives = 1;
  startCount = 0;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.startCount += 1;
  }
  stop() {
    /* no-op */
  }
}

function installFakeRecognition() {
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
}

function lastInstance(): FakeRecognition {
  const inst = FakeRecognition.instances[FakeRecognition.instances.length - 1];
  if (!inst) throw new Error("no recognition instance created");
  return inst;
}

/** Simulate the recognizer delivering one utterance. */
function say(text: string) {
  const inst = lastInstance();
  act(() => {
    inst.onresult?.({ results: [[{ transcript: text }]] });
  });
}

// --- Render harness ----------------------------------------------------------
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function renderWelcome() {
  container = document.body.appendChild(document.createElement("div"));
  act(() => {
    root = createRoot(container!);
    root!.render(<VoiceWelcome />);
  });
}

function clickButton(label: string) {
  const button = Array.from(container?.querySelectorAll("button") ?? []).find((b) =>
    b.textContent?.includes(label)
  );
  if (!button) throw new Error(`button not found: ${label}`);
  act(() => {
    button.click();
  });
  return button;
}

function storedSettings(): Record<string, unknown> {
  return JSON.parse(window.localStorage.getItem("pathfinder_settings") ?? "{}");
}

beforeEach(() => {
  window.localStorage.clear();
  pushSpy.mockClear();
  FakeRecognition.instances = [];
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
});

describe("first-launch gating (existing onboarding flag, no second store)", () => {
  it("1. first launch (no flag) shows the welcome experience", () => {
    installFakeRecognition(); // voice-capable device → full welcome with Talk
    renderWelcome();
    const text = container!.textContent ?? "";
    expect(text).toContain("Welcome to PFVB");
    expect(text).toContain("Dora is here to help you.");
    expect(text).toContain("Just speak naturally.");
    expect(text).toContain("Talk to Dora");
    // All four example utterances, exactly as specified.
    expect(text).toContain("Help me");
    expect(text).toContain("मला मदत करा");
    expect(text).toContain("मेरी मदद करो");
    expect(text).toContain("எனக்கு உதவி வேண்டும்");
  });

  it("2. returning users skip: flag 'done' or 'voice-done' means no welcome", () => {
    expect(isFirstLaunch(null)).toBe(true);
    expect(isFirstLaunch(undefined)).toBe(true);
    expect(isFirstLaunch(ONBOARDING_DONE)).toBe(false);
    expect(isFirstLaunch(ONBOARDING_VOICE_DONE)).toBe(false);

    window.localStorage.setItem(ONBOARDING_FLAG, ONBOARDING_DONE);
    renderWelcome();
    expect(container!.textContent).toBe("");
  });
});

describe("voice-first flow (mic only after explicit user action)", () => {
  it("3. no microphone/recognition at open; created and started only on the tap", () => {
    installFakeRecognition();
    renderWelcome();
    expect(FakeRecognition.instances.length).toBe(0);

    clickButton("Talk to Dora");
    expect(FakeRecognition.instances.length).toBe(1);
    expect(lastInstance().startCount).toBe(1);
    // The recognition locale hint is the device locale, not a hard-coded language.
    expect(lastInstance().lang).toBe("en-IN");
  });

  it("11. voice unavailable → honest notice + Type/Choose fallbacks, no Talk button", () => {
    renderWelcome(); // no SpeechRecognition on window
    const text = container!.textContent ?? "";
    expect(text).toContain("Voice input isn't available right now.");
    expect(text).toContain("Type to Dora");
    expect(text).toContain("Choose Language");
    const talk = Array.from(container!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Talk to Dora")
    );
    expect(talk).toBeUndefined();
  });
});

describe("language detection (deterministic, existing registry family)", () => {
  it("4. English utterance → english", () => {
    expect(detectLanguage("Help me")).toEqual({ language: "english", confidence: "high" });
  });
  it("5. Hindi utterance → hindi", () => {
    expect(detectLanguage("मेरी मदद करो")).toEqual({ language: "hindi", confidence: "high" });
  });
  it("6. Marathi utterance → marathi", () => {
    expect(detectLanguage("मला मदत करा")).toEqual({ language: "marathi", confidence: "high" });
  });
  it("7. Tamil utterance → tamil", () => {
    expect(detectLanguage("எனக்கு உதவி வேண்டும்")).toEqual({ language: "tamil", confidence: "high" });
  });
  it("8. unknown / ambiguous → low confidence (never a guess)", () => {
    expect(detectLanguage("xyzzy qwerty").confidence).toBe("low");
    // Devanagari but no disambiguating words and no usable locale hint → low.
    expect(detectLanguage("नमस्ते").confidence).toBe("low");
    // Empty input → low.
    expect(detectLanguage("   ").confidence).toBe("low");
  });
  it("platform locale breaks ties (browser capability preferred)", () => {
    expect(detectLanguage("नमस्ते", "mr-IN")).toEqual({ language: "marathi", confidence: "high" });
    expect(detectLanguage("नमस्ते", "hi-IN")).toEqual({ language: "hindi", confidence: "high" });
  });
});

describe("completion → existing settings store + Dora continuation", () => {
  it("9. detected language updates the existing primaryLanguage (and nothing else)", () => {
    installFakeRecognition();
    renderWelcome();
    clickButton("Talk to Dora");
    say("मला मदत करा");

    const after = storedSettings();
    expect(after.primaryLanguage).toBe("marathi");
    // Every other setting stays at its default — the store shape is intact.
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key === "primaryLanguage") continue;
      expect(after[key]).toEqual(DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS]);
    }
  });

  it("9b. English utterance selects english the same way", () => {
    installFakeRecognition();
    renderWelcome();
    clickButton("Talk to Dora");
    say("Help me");
    expect(storedSettings().primaryLanguage).toBe("english");
  });

  it("10. Dora responds in the selected language: continue to /dora with localized greeting", () => {
    installFakeRecognition();
    renderWelcome();
    clickButton("Talk to Dora");
    say("मला मदत करा");

    expect(pushSpy).toHaveBeenCalledWith("/dora");
    // The existing Dora catalog greets in Marathi on that surface.
    expect(doraStrings("marathi").greetingText).toContain("मी डोरा");
    expect(doraStrings("hindi").greetingText).toContain("डोरा");
    expect(doraStrings("tamil").greetingText).toContain("டோரா");
    expect(doraStrings("english").greetingText).toContain("I'm Dora");
  });

  it("14. onboarding stays compatible: 'voice-done' milestone, not 'done'", () => {
    installFakeRecognition();
    renderWelcome();
    clickButton("Talk to Dora");
    say("Help me");

    expect(window.localStorage.getItem(ONBOARDING_FLAG)).toBe(ONBOARDING_VOICE_DONE);
    // 'done' is reserved for the existing flows, so the accessibility-preset
    // onboarding still shows afterwards and /welcome remains reachable.
    expect(window.localStorage.getItem(ONBOARDING_FLAG)).not.toBe(ONBOARDING_DONE);
  });
});

describe("fallbacks", () => {
  it("8b. low-confidence utterance shows the language-choice fallback", () => {
    Object.defineProperty(window.navigator, "language", {
      value: "fr-FR",
      configurable: true,
    });
    renderWelcome();
    clickButton("Type to Dora");
    const input = container!.querySelector<HTMLInputElement>("#voice-welcome-typed");
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(input, "xyzzy qwerty");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    clickButton("Continue");

    const text = container!.textContent ?? "";
    expect(text).toContain("Which language would you like to use?");
    // The four native-language choices, from the existing LanguagePicker.
    expect(text).toContain("हिन्दी");
    expect(text).toContain("मराठी");
    expect(text).toContain("தமிழ்");
    expect(text).toContain("English");
  });

  it("12. typed utterance in Marathi completes via the text fallback", () => {
    renderWelcome();
    clickButton("Type to Dora");
    const input = container!.querySelector<HTMLInputElement>("#voice-welcome-typed")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(input, "मला मदत करा");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    clickButton("Continue");

    expect(storedSettings().primaryLanguage).toBe("marathi");
    expect(pushSpy).toHaveBeenCalledWith("/dora");
  });

  it("fallback chooser selection completes immediately", () => {
    renderWelcome();
    clickButton("Choose Language");
    // Pick Tamil from the existing LanguagePicker radios.
    const tamil = Array.from(container!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("தமிழ்")
    );
    act(() => {
      tamil!.click();
    });
    expect(storedSettings().primaryLanguage).toBe("tamil");
    expect(pushSpy).toHaveBeenCalledWith("/dora");
  });
});

describe("existing behavior untouched (canaries)", () => {
  it("13. existing Dora intents still resolve exactly as before", () => {
    expect(matchIntent("take me to the station")).toMatchObject({
      type: "navigate_to",
      route: "/navigate",
    });
    expect(matchIntent("I want to file a complaint")).toMatchObject({
      type: "start_grievance",
      route: "/grievance",
    });
    expect(matchIntent("emergency")).toMatchObject({ type: "open_sos", route: "/sos" });
  });
});
