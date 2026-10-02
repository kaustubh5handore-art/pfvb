import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// DoraChat mounts useDora → useRouter (app router) — jsdom has no router.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

import { matchIntent } from "@/lib/dora/intents";
import { extractDestination } from "@/lib/dora/navigationGoal";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * Step 14 — natural multilingual navigation intent hardening.
 * Goal-based deterministic classification, question-gate safety for
 * destination navigation, रस्ता collision precedence, romanized coverage,
 * destination extraction, and the raw-transcript diagnostic contract.
 */

beforeEach(() => {
  window.localStorage.clear();
  // jsdom does not implement Element.scrollTo (used by DoraChat's scroll
  // effect). Production browsers all have it — stub it here only.
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = (() => {}) as never;
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function routeOf(text: string): string {
  const action = matchIntent(text);
  return action?.route ?? "(Ask)";
}

// ---------------------------------------------------------------------------
// Marathi natural variants (Part B/E)
// ---------------------------------------------------------------------------

describe("Marathi destination navigation — natural variants", () => {
  const cases: Array<[string, string]> = [
    ["कॉलेजला कसं जायचं", "कॉलेज"],
    ["कॉलेजला कसे जायचे", "कॉलेज"],
    ["कॉलेजचा रस्ता दाखव", "कॉलेज"],
    ["कॉलेजचा मार्ग दाखव", "कॉलेज"],
    ["कॉलेजपर्यंत घेऊन चल", "कॉलेज"],
    ["मला कॉलेजला जायचं आहे", "कॉलेज"],
    ["मला कॉलेजपर्यंत पोहोचायचं आहे", "कॉलेज"],
    ["कॉलेज कुठे आहे", "कॉलेज"],
    ["कॉलेजचा रस्ता कुठून आहे", "कॉलेज"],
    ["मला कॉलेजला जायचा रस्ता दाखव", "कॉलेज"],
  ];

  for (const [text, destination] of cases) {
    it(`"${text}" → /journey (hint: ${destination})`, () => {
      expect(matchIntent(text)).toMatchObject({
        type: "open_feature",
        route: "/journey",
        destinationHint: destination,
      });
    });
  }

  it("question form keeps routing to journey, never Ask", () => {
    expect(routeOf("कॉलेजला कसे जायचे?")).toBe("/journey");
    expect(routeOf("कॉलेज कुठे आहे?")).toBe("/journey");
  });
});

// ---------------------------------------------------------------------------
// Romanized Marathi (Part F)
// ---------------------------------------------------------------------------

describe("Romanized Marathi destination navigation", () => {
  const cases: Array<[string, string | undefined]> = [
    ["mala college la kasa jaycha", "college"],
    ["college la kase jayche", "college"],
    ["college cha rasta dakhav", "college"],
    ["college cha marg dakhav", "college"],
    ["college paryant gheun chal", "college"],
    ["college paryant pohochaycha ahe", "college"],
    ["college kuthe ahe", "college"],
    ["college kuthun jaycha", "college"],
  ];

  for (const [text, destination] of cases) {
    it(`"${text}" → /journey`, () => {
      expect(matchIntent(text)).toMatchObject({
        type: "open_feature",
        route: "/journey",
        ...(destination ? { destinationHint: destination } : {}),
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Hindi natural variants (Part B)
// ---------------------------------------------------------------------------

describe("Hindi destination navigation", () => {
  const cases: Array<[string, string]> = [
    ["कॉलेज कैसे जाएं", "कॉलेज"],
    ["कॉलेज जाने का रास्ता बताओ", "कॉलेज"],
    ["कॉलेज का रास्ता दिखाओ", "कॉलेज"],
    ["मुझे कॉलेज तक ले चलो", "कॉलेज"],
    ["कॉलेज कहाँ है", "कॉलेज"],
    ["कॉलेज तक कैसे जाना है", "कॉलेज"],
  ];

  for (const [text, destination] of cases) {
    it(`"${text}" → /journey`, () => {
      expect(matchIntent(text)).toMatchObject({
        type: "open_feature",
        route: "/journey",
        destinationHint: destination,
      });
    });
  }

  it("romanized Hindi forms route to journey", () => {
    expect(matchIntent("college ka rasta dikhao")).toMatchObject({
      route: "/journey",
      destinationHint: "college",
    });
    expect(matchIntent("college kaise jana hai")).toMatchObject({ route: "/journey" });
    expect(matchIntent("college tak le chalo")).toMatchObject({ route: "/journey" });
    expect(matchIntent("college kahan hai")).toMatchObject({ route: "/journey" });
    expect(matchIntent("college tak kaise jana hai")).toMatchObject({ route: "/journey" });
  });
});

// ---------------------------------------------------------------------------
// English natural variants (Part B)
// ---------------------------------------------------------------------------

describe("English destination navigation", () => {
  const cases: Array<[string, string]> = [
    ["how do I get to college", "college"],
    ["show me the route to college", "college"],
    ["take me to college", "college"],
    ["how can I reach college", "college"],
    ["route to college", "college"],
    ["where is the college", "college"],
  ];

  for (const [text, destination] of cases) {
    it(`"${text}" → /journey`, () => {
      expect(matchIntent(text)).toMatchObject({
        type: "open_feature",
        route: "/journey",
        destinationHint: destination,
      });
    });
  }

  it("question form with '?' still routes to journey, never Ask", () => {
    expect(routeOf("how do I get to college?")).toBe("/journey");
    expect(routeOf("where is the college?")).toBe("/journey");
  });
});

// ---------------------------------------------------------------------------
// Tamil natural variants (Part B)
// ---------------------------------------------------------------------------

describe("Tamil destination navigation", () => {
  const cases: Array<[string, string]> = [
    ["கல்லூரிக்கு எப்படி செல்வது", "கல்லூரி"],
    ["கல்லூரிக்கு செல்லும் வழியைக் காட்டு", "கல்லூரி"],
    ["கல்லூரிக்கு எப்படி போக வேண்டும்", "கல்லூரி"],
    ["கல்லூரிக்கு கொண்டு செல்லுங்கள்", "கல்லூரி"],
    ["கல்லூரி எங்கே உள்ளது", "கல்லூரி"],
  ];

  for (const [text, destination] of cases) {
    it(`"${text}" → /journey`, () => {
      expect(matchIntent(text)).toMatchObject({
        type: "open_feature",
        route: "/journey",
        destinationHint: destination,
      });
    });
  }
});

// ---------------------------------------------------------------------------
// रस्ता collision precedence (Part D) + other-destination words
// ---------------------------------------------------------------------------

describe("रस्ता / destination collision precedence", () => {
  it('bare "रस्ता दाखव" still opens camera navigation (/navigate)', () => {
    expect(matchIntent("रस्ता दाखव")).toMatchObject({
      type: "navigate_to",
      route: "/navigate",
    });
  });

  it('destination-bearing "कॉलेजचा रस्ता दाखव" goes to journey, not camera', () => {
    expect(matchIntent("कॉलेजचा रस्ता दाखव")).toMatchObject({ route: "/journey" });
  });

  it('"बस स्टँडचा रस्ता दाखव" → journey (destination wins over transport word)', () => {
    expect(matchIntent("बस स्टँडचा रस्ता दाखव")).toMatchObject({
      type: "open_feature",
      route: "/journey",
    });
  });

  it('"स्टेशनचा मार्ग दाखव" → journey', () => {
    expect(matchIntent("स्टेशनचा मार्ग दाखव")).toMatchObject({
      type: "open_feature",
      route: "/journey",
      destinationHint: "स्टेशन",
    });
  });

  it('camera instruction "रस्ता दाखवताना कॅमेरा वापरा" does NOT create a journey destination', () => {
    const action = matchIntent("रस्ता दाखवताना कॅमेरा वापरा");
    expect(action).toMatchObject({ type: "navigate_to", route: "/navigate" });
    expect(action?.destinationHint).toBeUndefined();
  });

  it("non-place residue without particles stays out of journey (camera)", () => {
    expect(routeOf("रस्ता दाखव")).toBe("/navigate");
  });
});

// ---------------------------------------------------------------------------
// Safety / regressions (Part H)
// ---------------------------------------------------------------------------

describe("existing behavior regressions", () => {
  it('"मला मदत करा" → help (not journey)', () => {
    expect(matchIntent("मला मदत करा")).toMatchObject({ type: "show_help" });
  });

  it('"तक्रार दाखल करायची आहे" → grievance', () => {
    expect(matchIntent("तक्रार दाखल करायची आहे")).toMatchObject({
      type: "start_grievance",
      route: "/grievance",
    });
  });

  it('"What documents do I need for a ration card?" → Ask (null intent)', () => {
    expect(matchIntent("What documents do I need for a ration card?")).toBeNull();
  });

  it("bare walk words still open the camera", () => {
    expect(matchIntent("रस्ता")).toMatchObject({ type: "navigate_to", route: "/navigate" });
    expect(matchIntent("வழி")).toMatchObject({ type: "navigate_to", route: "/navigate" });
    expect(matchIntent("navigate")).toMatchObject({ type: "navigate_to", route: "/navigate" });
  });

  it("SOS always wins over a navigation goal", () => {
    expect(matchIntent("emergency route to hospital")).toMatchObject({
      type: "open_sos",
      route: "/sos",
    });
  });

  it("transport directory without a movement goal stays transport", () => {
    expect(matchIntent("nearest hospital")).toMatchObject({
      type: "open_feature",
      route: "/transport",
    });
  });

  it("greeting/help intents are unaffected", () => {
    expect(matchIntent("what can I do?")).toMatchObject({ type: "open_assist" });
  });
});

// ---------------------------------------------------------------------------
// Destination extraction (Part G)
// ---------------------------------------------------------------------------

describe("destination extraction", () => {
  it("extracts the place from destination phrases", () => {
    expect(extractDestination("कॉलेजचा रस्ता दाखव")).toBe("कॉलेज");
    expect(extractDestination("मला कॉलेजपर्यंत जायचं आहे")).toBe("कॉलेज");
    expect(extractDestination("college ka rasta dikhao")).toBe("college");
    expect(extractDestination("how do I get to college")).toBe("college");
    expect(extractDestination("स्टेशनचा मार्ग दाखव")).toBe("स्टेशन");
  });

  it("returns empty (never invents) when the place is unknown", () => {
    expect(extractDestination("रस्ता दाखव")).toBe("");
    expect(extractDestination("hello dora")).toBe("");
    expect(extractDestination("")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// Part A — raw transcript diagnostic contract
// ---------------------------------------------------------------------------

const fakeRecognitions: Array<{ onresult: ((e: unknown) => void) | null }> = [];

async function renderDoraChatWithDebug(debugFlag?: string) {
  const { default: DoraChat } = await import("@/components/dora/DoraChat");

  (window as unknown as Record<string, unknown>).speechSynthesis = {
    getVoices: () => [],
    cancel: () => {},
    speak: () => {},
    speaking: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
    text = "";
  };
  class FakeRecognition {
    static push(inst: FakeRecognition) {
      fakeRecognitions.push(inst);
    }
    lang = "";
    interimResults = false;
    onresult: ((e: unknown) => void) | null = null;
    onerror: (() => void) | null = null;
    onend: (() => void) | null = null;
    start() {}
    stop() {}
    constructor() {
      FakeRecognition.push(this);
    }
  }
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [] }) },
  });
  if (debugFlag) window.localStorage.setItem("pfvb_debug_voice", debugFlag);
  window.localStorage.setItem(
    "pathfinder_settings",
    JSON.stringify({ ...DEFAULT_SETTINGS })
  );

  fakeRecognitions.length = 0;
  const container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    createRoot(container).render(<DoraChat />);
  });
  return {
    container,
    async clickMic() {
      const mic = Array.from(container.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Speak to Dora"
      );
      if (!mic) throw new Error("mic not offered");
      await act(async () => {
        mic.click();
      });
    },
    async say(text: string) {
      const inst = fakeRecognitions[fakeRecognitions.length - 1];
      await act(async () => {
        inst?.onresult?.({ results: [[{ transcript: text }]] });
      });
    },
    async unmount() {
      container.remove();
    },
  };
}

describe("raw transcript diagnostic (Part A)", () => {
  it("dev build: shows the exact raw transcript + recognizer locale, clearly labeled", async () => {
    const ui = await renderDoraChatWithDebug(undefined); // NODE_ENV=development in vitest
    expect(ui.container.textContent).toContain("Diagnostic (debug)");
    expect(ui.container.textContent).toContain("en-IN");
    await ui.clickMic();
    await ui.say("मला कॉलेजला जायचा रस्ता दाखव");
    expect(ui.container.textContent).toContain(
      'raw transcript: "मला कॉलेजला जायचा रस्ता दाखव"'
    );
    // Render-only: nothing was persisted.
    expect(window.localStorage.getItem("pfvb_debug_voice")).toBeNull();
    await ui.unmount();
  });

  it("production build: hidden unless pfvb_debug_voice=1 is set", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const ui = await renderDoraChatWithDebug(undefined);
      expect(ui.container.textContent).not.toContain("Diagnostic (debug)");
      await ui.clickMic();
      await ui.say("test");
      expect(ui.container.textContent).not.toContain("Diagnostic (debug)");
      await ui.unmount();

      const ui2 = await renderDoraChatWithDebug("1");
      expect(ui2.container.textContent).toContain("Diagnostic (debug)");
      await ui2.unmount();
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
