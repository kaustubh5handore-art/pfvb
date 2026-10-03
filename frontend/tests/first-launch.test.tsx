import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pushSpy = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), back: vi.fn() }),
}));

// The home page lazy-loads the real DoraChat (speech + AI client) — stubbed
// so the skip-transition tests stay hermetic and fast.
vi.mock("@/components/dora/DoraChat", () => ({
  default: () => <div data-testid="dora-chat-stub" />,
}));

import VoiceWelcome from "@/components/VoiceWelcome";
import HomePage from "@/app/page";
import { matchIntent } from "@/lib/dora/intents";
import { doraStrings } from "@/lib/dora/i18n";
import { useDora } from "@/lib/dora/useDora";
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
  delete (window as unknown as Record<string, unknown>).speechSynthesis;
  delete (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance;
  vi.unstubAllGlobals();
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

describe("welcome skip → immediate home (Phase 1 preview bug fix)", () => {
  // Full-page level: the real gating in app/page.tsx, with only the lazy
  // DoraChat stubbed. A fresh render() ≙ a browser load of "/".
  async function renderHome() {
    container = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      root = createRoot(container!);
      root!.render(<HomePage />);
    });
  }

  it("2a. fresh first launch → the welcome shows in place of the home", async () => {
    await renderHome();
    const text = container!.textContent ?? "";
    expect(text).toContain("Welcome to PFVB");
    expect(text).not.toContain("Hello Dora");
  });

  it("2b. click Skip → persisted → welcome gone → home visible immediately (no reload)", async () => {
    await renderHome();
    clickButton("Skip for now");
    // Flush the lazy DoraChat load that the home render starts.
    await act(async () => {});

    expect(window.localStorage.getItem(ONBOARDING_FLAG)).toBe(ONBOARDING_VOICE_DONE);
    const text = container!.textContent ?? "";
    expect(text).toContain("Hello Dora");
    expect(text).toContain("Quick actions");
    expect(text).not.toContain("Welcome to PFVB");
    // The same-URL push still runs (harmless no-op); the UI swap came from
    // component state in the same tick — never a page reload.
    expect(pushSpy).toHaveBeenCalledWith("/");
  });

  it("2c. after skip, a reload (fresh mount) stays skipped — home directly", async () => {
    await renderHome();
    clickButton("Skip for now");
    await act(async () => {});
    act(() => root?.unmount());
    container?.remove();
    root = null;

    await renderHome();
    const text = container!.textContent ?? "";
    expect(text).not.toContain("Welcome to PFVB");
    expect(text).toContain("Hello Dora");
  });

  it("2d. returning user (flag already set) opens home directly", async () => {
    window.localStorage.setItem(ONBOARDING_FLAG, ONBOARDING_VOICE_DONE);
    await renderHome();
    const text = container!.textContent ?? "";
    expect(text).not.toContain("Welcome to PFVB");
    expect(text).toContain("Hello Dora");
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
    // Voice completion (requirement D): the user chose to talk, so Dora
    // speaks its replies — the same settings the /welcome "Voice first"
    // choice writes. Text output always remains visible.
    expect(after.doraVoiceMode).toBe(true);
    expect(after.interactionPreference).toBe("voice");
    // Every other setting stays at its default — the store shape is intact.
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (["primaryLanguage", "doraVoiceMode", "interactionPreference"].includes(key)) continue;
      expect(after[key]).toEqual(DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS]);
    }
  });

  it("9b. English utterance selects english the same way", () => {
    installFakeRecognition();
    renderWelcome();
    clickButton("Talk to Dora");
    say("Help me");
    expect(storedSettings().primaryLanguage).toBe("english");
    expect(storedSettings().doraVoiceMode).toBe(true);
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
    // Typed completion never assumes voice (accessibility-first): text-first.
    expect(storedSettings().doraVoiceMode).toBe(false);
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
    expect(storedSettings().doraVoiceMode).toBe(false);
  });
});

describe("existing behavior untouched (canaries)", () => {
  it("13. existing Dora intents still resolve exactly as before", () => {
    // "take me to <place>" is destination navigation (Step 14): journey,
    // with the place extracted as a hint — not the camera walk.
    expect(matchIntent("take me to the station")).toMatchObject({
      type: "open_feature",
      route: "/journey",
      destinationHint: "station",
    });
    expect(matchIntent("I want to file a complaint")).toMatchObject({
      type: "start_grievance",
      route: "/grievance",
    });
    expect(matchIntent("emergency")).toMatchObject({ type: "open_sos", route: "/sos" });
  });

  it("bare 'रस्ता' still opens the camera walk (Marathi chip behavior unchanged)", () => {
    expect(matchIntent("रस्ता")).toMatchObject({ type: "navigate_to", route: "/navigate" });
  });
});

describe("V3 M2 regression — destination navigation routing (requirement B)", () => {
  it("3. the exact failed Marathi command routes to the destination journey flow", () => {
    expect(matchIntent("मला कॉलेजला जायचा रस्ता दाखव")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
  });

  it("3b. romanized Marathi (en-IN recognizer fallback) routes to journey, never Ask", () => {
    expect(matchIntent("mala collegala jaycha rasta dakhav")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
  });

  it("4. Hindi navigation phrases route to journey", () => {
    expect(matchIntent("मुझे कॉलेज जाना है")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
    expect(matchIntent("रास्ता दिखाओ")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
  });

  it("5. English navigation phrases route correctly", () => {
    expect(matchIntent("go to college")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
    expect(matchIntent("Show me the route to college")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
    expect(matchIntent("navigate")).toMatchObject({ type: "navigate_to", route: "/navigate" });
  });

  it("6. Tamil navigation phrases route to journey; bare way stays camera-only", () => {
    expect(matchIntent("எனக்கு கல்லூரிக்கு போகணும்")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
    expect(matchIntent("கல்லூரிக்கு செல்லும் வழியைக் காட்டு")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
    // Genuinely bare camera-navigation request keeps the existing behavior.
    expect(matchIntent("வழி")).toMatchObject({ type: "navigate_to", route: "/navigate" });
  });

  it("8. generic questions remain routed to Ask (null intent)", () => {
    expect(matchIntent("who is the prime minister of india")).toBeNull();
    expect(matchIntent("what documents do I need for a pension?")).toBeNull();
  });

  it("romanized Marathi welcome utterance is detected as Marathi", () => {
    expect(detectLanguage("mala college la jaycha rasta dakhav")).toEqual({
      language: "marathi",
      confidence: "high",
    });
  });

  it("English navigation phrase is detected as english/high", () => {
    expect(detectLanguage("Show me the route to college")).toEqual({
      language: "english",
      confidence: "high",
    });
    // The added tokens stay narrow: romanized Marathi still wins over them.
    expect(detectLanguage("mala college la jaycha rasta dakhav")).toEqual({
      language: "marathi",
      confidence: "high",
    });
  });
});

describe("voice output (requirement D — existing speech system)", () => {
  // jsdom lacks AbortSignal.any/.timeout, which the existing API clients use;
  // production browsers have them. Minimal test-only stand-in.
  beforeAll(() => {
    const AS = (window as unknown as Record<string, unknown>).AbortSignal as
      | (typeof AbortSignal & Record<string, unknown>)
      | undefined;
    if (AS && typeof AS.any !== "function") {
      AS.any = ((signals: AbortSignal[]) => signals[0]) as unknown as never;
    }
    if (AS && typeof AS.timeout !== "function") {
      AS.timeout = (() => new AbortController().signal) as unknown as never;
    }
  });

  function installSpeechOutput(speakCalls: string[]) {
    (window as unknown as Record<string, unknown>).speechSynthesis = {
      getVoices: () => [
        { lang: "mr-IN", voiceURI: "mr-voice" },
        { lang: "en-IN", voiceURI: "en-voice" },
      ],
      cancel: () => {},
      speak: (utterance: { text: string }) => speakCalls.push(utterance.text),
    };
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    };
  }

  it("7. voice mode: Dora greets aloud on entry and speaks its reply; text stays visible", async () => {
    const speakCalls: string[] = [];
    installSpeechOutput(speakCalls);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ answer: "नमस्कार! मी डोरा आहे.", risk_flag: "low" }),
      }))
    );
    window.localStorage.setItem(
      "pathfinder_settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, doraVoiceMode: true, primaryLanguage: "marathi" })
    );

    let latest: ReturnType<typeof useDora> | null = null;
    function Harness() {
      const dora = useDora();
      latest = dora;
      return (
        <div>
          {dora.messages.map((message, index) => (
            <p key={index}>{message.text}</p>
          ))}
        </div>
      );
    }
    container = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      root = createRoot(container!);
      root!.render(<Harness />);
    });

    // Greeting spoken ONCE on entry, in Marathi, from the existing catalog.
    expect(speakCalls.length).toBe(1);
    expect(speakCalls[0]).toContain("डोरा");

    // Generic utterance → existing Ask (mocked) → reply is spoken in the
    // primary language AND remains visible as text (accessibility).
    await act(async () => {
      await latest!.submit("नमस्कार");
    });
    expect(speakCalls.length).toBe(2);
    expect(speakCalls[1]).toBe("नमस्कार! मी डोरा आहे.");
    expect(container!.textContent).toContain("नमस्कार! मी डोरा आहे.");
  });

  it("7b. text mode (typed/chooser welcome): no spoken greeting, text only", async () => {
    const speakCalls: string[] = [];
    installSpeechOutput(speakCalls);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ answer: "प्लॅन उपलब्ध आहे.", risk_flag: "low" }),
      }))
    );
    window.localStorage.setItem(
      "pathfinder_settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, doraVoiceMode: false, primaryLanguage: "marathi" })
    );

    let latest: ReturnType<typeof useDora> | null = null;
    function Harness() {
      const dora = useDora();
      latest = dora;
      return <div>{dora.messages.map((m, i) => <p key={i}>{m.text}</p>)}</div>;
    }
    container = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      root = createRoot(container!);
      root!.render(<Harness />);
    });
    await act(async () => {
      await latest!.submit("नमस्कार");
    });

    expect(speakCalls.length).toBe(0); // honest text-first behavior
    expect(container!.textContent).toContain("प्लॅन उपलब्ध आहे.");
  });
});
