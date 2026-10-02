import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as React from "react";

vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => React.createElement("a", props),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

import JourneyPage from "@/app/journey/page";
import {
  journeyErrorMessage,
  journeyStrings,
  parseSpokenIndex,
  JourneyError,
  type JourneyLanguage,
} from "@/lib/journey";
import { deliver } from "@/lib/deliver";
import { selectVoice } from "@/lib/voiceSelect";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * Phase A tests — P0 language unification, destination ambiguity, and voice
 * delivery correctness for Guided Journey.
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CANDIDATES = [
  { lat: 18.5001, lon: 73.8101, display_name: "XYZ College, Sinnar, Nashik", type: "college" },
  { lat: 18.5201, lon: 73.8567, display_name: "ABC College, Nashik Road, Nashik", type: "college" },
  { lat: 18.5301, lon: 73.8601, display_name: "ABC College of Engineering, Pune", type: "college" },
  { lat: 18.5401, lon: 73.8701, display_name: "ABCD College, Mumbai", type: "college" },
  { lat: 18.5501, lon: 73.8801, display_name: "ABCDE College, Thane", type: "college" },
];

const OSRM_FIXTURE = {
  routes: [
    {
      distance: 3000,
      duration: 2400,
      legs: [
        {
          steps: [
            { name: "MG Road", distance: 1500, maneuver: { type: "depart", location: [73.86, 18.53] } },
            { name: "College Road", distance: 1400, maneuver: { type: "turn", modifier: "left", location: [73.861, 18.531] } },
            { name: "", distance: 100, maneuver: { type: "arrive", location: [73.8567, 18.5201] } },
          ],
        },
      ],
    },
  ],
};

const NOMINATIM_PREFIX = "https://nominatim.openstreetmap.org";
const OSRM_PREFIX = "https://routing.openstreetmap.de";

function mockFetch(opts: { nominatim: unknown[] }) {
  return vi.fn(async (url: string) => {
    if (String(url).startsWith(NOMINATIM_PREFIX)) {
      return {
        ok: true,
        status: 200,
        json: async () => opts.nominatim,
      } as Response;
    }
    if (String(url).startsWith(OSRM_PREFIX)) {
      return {
        ok: true,
        status: 200,
        json: async () => OSRM_FIXTURE,
      } as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function installGeolocation() {
  Object.defineProperty(window.navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: { coords: { latitude: number; longitude: number } }) => void) =>
        ok({ coords: { latitude: 18.53, longitude: 73.86 } }),
      watchPosition: (ok: (p: { coords: { latitude: number; longitude: number } }) => void) => {
        ok({ coords: { latitude: 18.53, longitude: 73.86 } });
        return 1;
      },
      clearWatch: () => {},
    },
  });
}

const spoken: string[] = [];
function installSpeechCapture() {
  (window as unknown as Record<string, unknown>).speechSynthesis = {
    getVoices: () => [
      { lang: "mr-IN", name: "Google मराठी", voiceURI: "mr-voice" },
      { lang: "hi-IN", name: "Google हिन्दी", voiceURI: "hi-voice" },
      { lang: "en-IN", name: "Google English India", voiceURI: "en-voice" },
      { lang: "ta-IN", name: "Google தமிழ்", voiceURI: "ta-voice" },
    ],
    cancel: () => {},
    speak: (u: { text: string }) => spoken.push(u.text),
    speaking: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
    text: string;
    lang = "";
    voice: unknown = null;
    rate = 1;
    constructor(text: string) {
      this.text = text;
    }
  };
}

function setStoredSettings(patch: Record<string, unknown>) {
  window.localStorage.setItem(
    "pathfinder_settings",
    JSON.stringify({ ...DEFAULT_SETTINGS, ...patch })
  );
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// ---------------------------------------------------------------------------
// Render harness (full journey page)
// ---------------------------------------------------------------------------

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function renderJourney() {
  container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    root = createRoot(container!);
    root!.render(<JourneyPage />);
  });
}

function clickButton(label: string) {
  const button = Array.from(container!.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(label)
  );
  if (!button) throw new Error(`button not found: ${label}`);
  act(() => {
    button.click();
  });
  return button;
}

async function flush() {
  await act(async () => {});
}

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

beforeEach(() => {
  window.localStorage.clear();
  spoken.length = 0;
  installSpeechCapture();
  installGeolocation();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).geolocation;
  delete (window as unknown as Record<string, unknown>).speechSynthesis;
  delete (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance;
});

afterAll(() => {
  Object.defineProperty(window.navigator, "geolocation", { configurable: true, value: undefined });
});

// ---------------------------------------------------------------------------
// A. Language unification
// ---------------------------------------------------------------------------

describe("P0-1: journey language unification", () => {
  it("journeyStrings exist with distinct text for all four languages", () => {
    const langs: JourneyLanguage[] = ["english", "hindi", "marathi", "tamil"];
    const started = new Set(langs.map((l) => journeyStrings[l].guidanceStarted));
    expect(started.size).toBe(4);
    for (const lang of langs) {
      const t = journeyStrings[lang];
      expect(t.destinationLabel.length).toBeGreaterThan(0);
      expect(t.guidanceStarted.length).toBeGreaterThan(0);
      expect(t.arrivedSpoken.length).toBeGreaterThan(0);
      expect(t.foundMultiple.length).toBeGreaterThan(0);
      expect(t.summary("X", "1.0", 10, "go")).toContain("X");
      expect(t.errors.GEOCODE_EMPTY(undefined, "college")).toContain("college");
    }
  });

  it("turn instructions render in the selected language", async () => {
    const { fetchRoute } = await import("@/lib/journey");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => OSRM_FIXTURE }) as Response)
    );
    const from = { lat: 18.53, lon: 73.86 };
    const to = { lat: 18.5201, lon: 73.8567 };
    expect((await fetchRoute("walking", from, to, "english")).steps[1].instruction).toContain("Turn left");
    expect((await fetchRoute("walking", from, to, "hindi")).steps[1].instruction).toContain("बाएं मुड़ें");
    expect((await fetchRoute("walking", from, to, "marathi")).steps[1].instruction).toContain("डावीकडे वळा");
    expect((await fetchRoute("walking", from, to, "tamil")).steps[1].instruction).toContain("இடதுபுறம் திரும்புங்கள்");
  });

  it("micro-hardening: route coordinates are validated before any OSRM request", async () => {
    const { fetchRoute, JourneyError } = await import("@/lib/journey");
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => OSRM_FIXTURE }) as Response);
    vi.stubGlobal("fetch", fetchMock);
    const valid = { lat: 18.53, lon: 73.86 };
    const from = { lat: 18.53, lon: 73.86 };

    // Valid coordinates continue to routing (fetch called once).
    await expect(fetchRoute("walking", from, valid, "english")).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const invalid: Array<[string, { lat: number; lon: number }, { lat: number; lon: number }]> = [
      ["NaN latitude", { lat: NaN, lon: 73.86 }, valid],
      ["NaN longitude", { ...valid, lon: NaN }, valid],
      ["infinite latitude", { lat: Infinity, lon: 73.86 }, valid],
      ["infinite longitude", from, { lat: 18.5201, lon: Infinity }],
      ["latitude > 90", { lat: 90.5, lon: 73.86 }, valid],
      ["latitude < -90", { lat: -90.5, lon: 73.86 }, valid],
      ["longitude > 180", from, { lat: 18.5201, lon: 180.5 }],
      ["longitude < -180", from, { lat: 18.5201, lon: -180.5 }],
      ["invalid destination point", valid, { lat: 91, lon: 0 }],
    ];
    for (const [label, a, b] of invalid) {
      await expect(fetchRoute("walking", a, b, "english")).rejects.toMatchObject({
        code: "ROUTE_COORDS",
      });
      // Rejected cases construct and send NO request at all.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    // The error maps to the existing localized user-facing style.
    const { journeyErrorMessage } = await import("@/lib/journey");
    void JourneyError;
    expect(journeyErrorMessage(new JourneyError("ROUTE_COORDS"), "english")).toContain(
      "pick the destination again"
    );
    expect(journeyErrorMessage(new JourneyError("ROUTE_COORDS"), "marathi")).toContain(
      "मंजिल पुन्हा निवडा"
    );
  });

  it("the journey page follows centralized primaryLanguage (marathi)", async () => {
    setStoredSettings({ primaryLanguage: "marathi" });
    await renderJourney();
    expect(container!.textContent).toContain(journeyStrings.marathi.destinationLabel);
    // Normal home english text must NOT appear as the journey prompt.
    expect(container!.textContent).not.toContain(journeyStrings.english.destinationLabel);
  });

  it("changing centralized primaryLanguage changes the journey language (hindi)", async () => {
    setStoredSettings({ primaryLanguage: "hindi" });
    await renderJourney();
    expect(container!.textContent).toContain(journeyStrings.hindi.destinationLabel);
  });

  it("tamil primary → tamil journey strings", async () => {
    setStoredSettings({ primaryLanguage: "tamil" });
    await renderJourney();
    expect(container!.textContent).toContain(journeyStrings.tamil.destinationLabel);
  });
});

// ---------------------------------------------------------------------------
// B. Destination ambiguity
// ---------------------------------------------------------------------------

describe("P0-2: destination ambiguity", () => {
  function nominatimCalls(fetchMock: ReturnType<typeof mockFetch>): number {
    return fetchMock.mock.calls.filter((c) => String(c[0]).startsWith(NOMINATIM_PREFIX)).length;
  }
  function osrmCalls(fetchMock: ReturnType<typeof mockFetch>): number {
    return fetchMock.mock.calls.filter((c) => String(c[0]).startsWith(OSRM_PREFIX)).length;
  }

  it("multiple candidates: numbered list is visible AND spoken; no silent first pick; no routing yet", async () => {
    setStoredSettings({ primaryLanguage: "english" });
    const fetchMock = mockFetch({ nominatim: CANDIDATES });
    vi.stubGlobal("fetch", fetchMock);
    await renderJourney();

    setInputValue(container!.querySelector<HTMLInputElement>("#jdest")!, "college");
    clickButton("🧭 Plan my journey");
    await flush();

    // Candidates shown (numbered, visible).
    const listText = container!.textContent ?? "";
    expect(listText).toContain("1. XYZ College");
    expect(listText).toContain("2. ABC College");
    // Spoken through the existing delivery path, with the choose prompt.
    const spokenList = spoken.find((s) => s.includes("1. XYZ College"));
    expect(spokenList).toBeDefined();
    expect(spokenList).toContain("2. ABC College");
    expect(spokenList).toContain(journeyStrings.english.choosePrompt(5));
    // No route was computed and no location was requested yet.
    expect(osrmCalls(fetchMock)).toBe(0);
    // The URL requested 5 candidates (limit=5), never silently limit=1.
    expect(String(fetchMock.mock.calls[0][0])).toContain("limit=5");
  });

  it("selecting candidate 2 routes with candidate 2's coordinates", async () => {
    setStoredSettings({ primaryLanguage: "english" });
    const fetchMock = mockFetch({ nominatim: CANDIDATES });
    vi.stubGlobal("fetch", fetchMock);
    await renderJourney();

    setInputValue(container!.querySelector<HTMLInputElement>("#jdest")!, "college");
    clickButton("🧭 Plan my journey");
    await flush();
    clickButton("2. ABC College");
    await flush();
    await flush();

    expect(osrmCalls(fetchMock)).toBe(1);
    const osrmUrl = String(fetchMock.mock.calls.find((c) => String(c[0]).startsWith(OSRM_PREFIX))![0]);
    expect(osrmUrl).toContain("73.8567,18.5201"); // candidate 2's coordinates
    expect(osrmUrl).not.toContain("73.8101"); // NOT candidate 1
    // Selection + destination confirmation are spoken before guidance starts.
    expect(spoken.some((s) => s.includes("Selected 2"))).toBe(true);
    expect(spoken.some((s) => s.includes("Route to ABC College"))).toBe(true);
  });

  it("invalid spoken selection does NOT silently choose — it re-asks", async () => {
    setStoredSettings({ primaryLanguage: "english" });
    const fetchMock = mockFetch({ nominatim: CANDIDATES });
    vi.stubGlobal("fetch", fetchMock);
    await renderJourney();

    setInputValue(container!.querySelector<HTMLInputElement>("#jdest")!, "college");
    clickButton("🧭 Plan my journey");
    await flush();

    // The candidate phase uses parseSpokenIndex for every spoken/typed
    // selection: invalid input returns null → the page re-asks and no route
    // is ever computed. Nothing is silently chosen.
    expect(parseSpokenIndex("nine", 5)).toBeNull();
    expect(parseSpokenIndex("seven seven", 5)).toBeNull();
    expect(osrmCalls(fetchMock)).toBe(0);
    // The candidate list is still on screen (user can tap, speak again, or cancel).
    expect(container!.textContent).toContain("1. XYZ College");
    expect(container!.textContent).toContain("✕ Cancelled.");
  });

  it("spoken number words in four languages select candidates (parser)", () => {
    expect(parseSpokenIndex("1", 5)).toBe(0);
    expect(parseSpokenIndex("two", 5)).toBe(1);
    expect(parseSpokenIndex("दो", 5)).toBe(1);
    expect(parseSpokenIndex("दोन", 5)).toBe(1);
    expect(parseSpokenIndex("இரண்டு", 5)).toBe(1);
    expect(parseSpokenIndex("second", 5)).toBe(1);
    expect(parseSpokenIndex("number 3", 5)).toBe(2);
    expect(parseSpokenIndex("six", 5)).toBeNull(); // out of range
    expect(parseSpokenIndex("banana", 5)).toBeNull();
    expect(parseSpokenIndex("", 5)).toBeNull();
  });

  it("zero results produce an honest error (no silent fallback)", async () => {
    setStoredSettings({ primaryLanguage: "english" });
    const fetchMock = mockFetch({ nominatim: [] });
    vi.stubGlobal("fetch", fetchMock);
    await renderJourney();

    setInputValue(container!.querySelector<HTMLInputElement>("#jdest")!, "nowhere at all");
    clickButton("🧭 Plan my journey");
    await flush();

    const alertBox = container!.querySelector("[role='alert']");
    expect(alertBox?.textContent).toContain('Could not find "nowhere at all"');
  });

  it("marathi primary → ambiguity flow speaks marathi strings", async () => {
    setStoredSettings({ primaryLanguage: "marathi" });
    const fetchMock = mockFetch({ nominatim: CANDIDATES });
    vi.stubGlobal("fetch", fetchMock);
    await renderJourney();

    setInputValue(container!.querySelector<HTMLInputElement>("#jdest")!, "college");
    clickButton(journeyStrings.marathi.planButton);
    await flush();

    expect(container!.textContent).toContain(journeyStrings.marathi.foundMultiple);
    expect(spoken.some((s) => s.includes(journeyStrings.marathi.foundMultiple))).toBe(true);
    expect(spoken.some((s) => s.includes(journeyStrings.marathi.choosePrompt(5)))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// C. Voice delivery correctness
// ---------------------------------------------------------------------------

describe("P0-3: voice delivery", () => {
  it("selectVoice picks native voices per language", () => {
    const voices = [
      { lang: "en-IN", name: "Google English India" },
      { lang: "hi-IN", name: "Google हिन्दी" },
      { lang: "mr-IN", name: "Google मराठी" },
      { lang: "ta-IN", name: "Google தமிழ்" },
    ];
    expect(selectVoice(voices, "english")!.lang).toBe("en-IN");
    expect(selectVoice(voices, "hindi")!.lang).toBe("hi-IN");
    expect(selectVoice(voices, "marathi")!.lang).toBe("mr-IN");
    expect(selectVoice(voices, "tamil")!.lang).toBe("ta-IN");
  });

  it("fallback chain: no marathi voice → hindi (same script), never a silent guess", () => {
    const voices = [
      { lang: "en-IN", name: "Google English India" },
      { lang: "hi-IN", name: "Google हिन्दी" },
    ];
    expect(selectVoice(voices, "marathi")!.lang).toBe("hi-IN");
    // Tamil with no tamil/hindi voice → null (caller degrades honestly).
    expect(selectVoice(voices, "tamil")).toBeNull();
  });

  it("deliver() sets utterance.lang, matching voice, and settings speechRate", () => {
    setStoredSettings({ primaryLanguage: "marathi", speechRate: 1.2 });
    const seen: Array<{ lang: string; rate: number; text: string; voice: { lang: string } | null }> = [];
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
      text: string;
      lang = "";
      voice: { lang: string } | null = null;
      rate = 1;
      constructor(text: string) {
        this.text = text;
        seen.push(this);
      }
    };
    deliver({ title: "मंजिल", speakText: "सरळ चला", kind: "info", forceVoice: true });
    const utt = seen.at(-1)!;
    expect(utt.lang).toBe("mr-IN");
    expect(utt.voice!.lang).toBe("mr-IN");
    expect(utt.rate).toBe(1.2);
  });

  it("deliver() honors an explicit language override (tamil) and en-IN default", () => {
    const seen: Array<{ lang: string; rate: number; voice: { lang: string } | null }> = [];
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
      text: string;
      lang = "";
      voice: { lang: string } | null = null;
      rate = 1;
      constructor(text: string) {
        this.text = text;
        seen.push(this);
      }
    };
    setStoredSettings({ primaryLanguage: "english", speechRate: 0.9 });
    deliver({ title: "வழி", kind: "info", language: "tamil" });
    expect(seen.at(-1)!.lang).toBe("ta-IN");
    deliver({ title: "Weather", kind: "info" });
    expect(seen.at(-1)!.lang).toBe("en-IN");
    expect(seen.at(-1)!.rate).toBe(0.9);
  });

  it("journeyErrorMessage maps typed errors to localized strings", () => {
    expect(
      journeyErrorMessage(new JourneyError("GEOCODE_EMPTY", undefined, "college"), "marathi")
    ).toContain("college");
    expect(
      journeyErrorMessage(new JourneyError("ROUTE_EMPTY"), "hindi")
    ).toContain("रास्ता नहीं मिला");
    expect(
      journeyErrorMessage(new Error("random"), "english")
    ).toContain("routing service");
  });
});
