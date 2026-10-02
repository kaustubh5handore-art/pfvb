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
  JOURNEY_HANDLER_KEYWORDS,
  clearActiveTask,
  getActiveTask,
  matchTaskHandler,
  setActiveTask,
  type ActiveTask,
} from "@/lib/dora/activeTask";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * Phase B — Dora task continuity: the ACTIVE TASK registry, its useDora
 * integration (task handlers beat Ask, SOS still wins), and the Journey
 * page's phase-aware handlers + hands-free voice loop.
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom lacks AbortSignal.any/.timeout used by the existing API clients;
// production browsers have them. Test-only stand-in, applied file-wide.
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

// ---------------------------------------------------------------------------
// Registry + matcher (B1)
// ---------------------------------------------------------------------------

function journeyTask(overrides?: Partial<ActiveTask>): ActiveTask {
  return {
    type: "journey",
    route: "/journey",
    label: "Guided Journey",
    handlers: [],
    ...overrides,
  };
}

describe("active task registry", () => {
  afterEach(() => {
    clearActiveTask();
  });

  it("set / get / clear lifecycle", () => {
    expect(getActiveTask()).toBeNull();
    setActiveTask(journeyTask());
    expect(getActiveTask()?.type).toBe("journey");
    clearActiveTask();
    expect(getActiveTask()).toBeNull();
  });

  it("handler keywords match in all four languages", () => {
    const task = journeyTask({
      handlers: (Object.keys(JOURNEY_HANDLER_KEYWORDS) as Array<keyof typeof JOURNEY_HANDLER_KEYWORDS>).map(
        (id) => ({ id, keywords: JOURNEY_HANDLER_KEYWORDS[id], description: id, run: () => {} })
      ),
    });
    const expectHandler = (text: string, id: string) => {
      expect(matchTaskHandler(task, text)?.id).toBe(id);
    };
    // confirm
    expectHandler("हाँ", "confirm");
    expectHandler("yes start it", "confirm");
    expectHandler("சரி", "confirm");
    // where am I
    expectHandler("मी कुठे आहे", "whereAmI");
    expectHandler("where am I now", "whereAmI");
    expectHandler("मैं कहाँ हूँ", "whereAmI");
    expectHandler("நான் எங்கே", "whereAmI");
    // how far
    expectHandler("किती लांब आहे", "howFar");
    expectHandler("कितना दूर है", "howFar");
    expectHandler("how far is it", "howFar");
    expectHandler("எவ்வளவு தூரம்", "howFar");
    // repeat / next
    expectHandler("फिर से बोलो", "repeatStep");
    expectHandler("repeat that", "repeatStep");
    expectHandler("अगला मोड़", "nextInstruction");
    expectHandler("next instruction", "nextInstruction");
    // stop
    expectHandler("थांब", "stopNavigation");
    expectHandler("stop navigation", "stopNavigation");
    expectHandler("रोक दो", "stopNavigation");
    expectHandler("நிறுத்து", "stopNavigation");
    // change destination / back / help
    expectHandler("मंज़िल बदल करो", "changeDestination");
    expectHandler("change destination", "changeDestination");
    expectHandler("मागे जा", "goBack");
    expectHandler("मदत करा", "help");
    expectHandler("help me", "help");
  });

  it("very short keywords match whole tokens only (हालाँकि ≠ हाँ)", () => {
    const task = journeyTask({
      handlers: [{ id: "confirm", keywords: JOURNEY_HANDLER_KEYWORDS.confirm, description: "", run: () => {} }],
    });
    expect(matchTaskHandler(task, "हाँ")?.id).toBe("confirm");
    expect(matchTaskHandler(task, "हालाँकि मुझे पसंद है")).toBeNull();
    // "ok" is token-only: a word CONTAINING "ok" never triggers it
    expect(matchTaskHandler(task, "broken token")).toBeNull();
  });

  it("unknown utterance → null (falls through to the global pipeline)", () => {
    const task = journeyTask({
      handlers: [{ id: "howFar", keywords: JOURNEY_HANDLER_KEYWORDS.howFar, description: "", run: () => {} }],
    });
    expect(matchTaskHandler(task, "what is a ration card")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// useDora integration (B1): task handlers beat Ask; SOS still wins
// ---------------------------------------------------------------------------

const spoken: string[] = [];

function installSpeech() {
  (window as unknown as Record<string, unknown>).speechSynthesis = {
    getVoices: () => [],
    cancel: () => {},
    speak: (u: { text: string }) => spoken.push(u.text),
    speaking: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
    text: string;
    constructor(text: string) {
      this.text = text;
    }
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function renderDoraHarness() {
  const { default: DoraChat } = await import("@/components/dora/DoraChat");
  container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    root = createRoot(container!);
    root!.render(<DoraChat />);
  });
}

async function submit(text: string) {
  const { default: DoraChat } = await import("@/components/dora/DoraChat");
  void DoraChat;
  // find the input + send button of the Dora panel
  const input = container!.querySelector<HTMLInputElement>("input.dora-input");
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = container!.querySelector<HTMLButtonElement>("button[aria-label='Send to Dora']")!;
  await act(async () => {
    send.click();
  });
  await act(async () => {});
}

beforeEach(() => {
  window.localStorage.clear();
  // jsdom lacks Element.scrollTo (used by DoraChat's scroll effect) — all
  // production browsers have it. Stub here only.
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = (() => {}) as never;
  }
  spoken.length = 0;
  installSpeech();
  clearActiveTask();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  clearActiveTask();
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).speechSynthesis;
  delete (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance;
});

describe("useDora × active task (Phase B core)", () => {
  it("task handler runs and Dora confirms — never sent to Ask", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ran = vi.fn();
    setActiveTask(
      journeyTask({
        handlers: [
          { id: "howFar", keywords: JOURNEY_HANDLER_KEYWORDS.howFar, description: "distance", run: ran },
        ],
      })
    );
    await renderDoraHarness();
    await submit("किती लांब आहे");

    expect(ran).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled(); // NOT Ask
    expect(container!.textContent).toContain("Guided Journey · distance");
  });

  it("SOS intent beats the active task (safety first)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ran = vi.fn();
    setActiveTask(
      journeyTask({
        handlers: [
          { id: "howFar", keywords: JOURNEY_HANDLER_KEYWORDS.howFar, description: "", run: ran },
        ],
      })
    );
    await renderDoraHarness();
    await submit("emergency");

    expect(ran).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container!.textContent).toContain("Opening emergency help");
  });

  it("no active task → old behavior (how far goes to Ask)", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ answer: "दो किलोमीटर", risk_flag: "low" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    await renderDoraHarness();
    await submit("कितना दूर है");

    expect(fetchMock).toHaveBeenCalledTimes(1); // Ask endpoint used
    expect(container!.textContent).toContain("दो किलोमीटर");
  });

  it("unmatched utterance inside a task still falls through to Ask", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ answer: "समजलं", risk_flag: "low" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    setActiveTask(
      journeyTask({
        handlers: [
          { id: "howFar", keywords: JOURNEY_HANDLER_KEYWORDS.howFar, description: "", run: () => {} },
        ],
      })
    );
    await renderDoraHarness();
    await submit("who is the prime minister");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Journey page: registration lifecycle + phase-aware handlers (B2)
// ---------------------------------------------------------------------------

const CANDIDATES = [
  { lat: 18.5201, lon: 73.8567, display_name: "Nashik Railway Station, Nashik", type: "station" },
];
const OSRM_FIXTURE = {
  routes: [
    {
      distance: 1200,
      duration: 900,
      legs: [
        {
          steps: [
            { name: "MG Road", distance: 600, maneuver: { type: "depart", location: [73.86, 18.53] } },
            { name: "Station Road", distance: 600, maneuver: { type: "turn", modifier: "left", location: [73.861, 18.531] } },
          ],
        },
      ],
    },
  ],
};

function installJourneyFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("nominatim")) {
        return { ok: true, status: 200, json: async () => CANDIDATES } as Response;
      }
      return { ok: true, status: 200, json: async () => OSRM_FIXTURE } as Response;
    })
  );
}

function installGeolocation() {
  Object.defineProperty(window.navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: { coords: { latitude: number; longitude: number } }) => void) =>
        ok({ coords: { latitude: 18.53, longitude: 73.86 } }),
      watchPosition: () => 1,
      clearWatch: () => {},
    },
  });
}

async function renderJourney() {
  const { default: JourneyPage } = await import("@/app/journey/page");
  container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    root = createRoot(container!);
    root!.render(<JourneyPage />);
  });
}

async function planJourney(dest = "nasik railway station") {
  const input = container!.querySelector<HTMLInputElement>("#jdest")!;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(input, dest);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const plan = Array.from(container!.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Plan my journey")
  )!;
  await act(async () => {
    plan.click();
  });
  await act(async () => {});
  await act(async () => {});
  await act(async () => {}); // geocode → location → route fully settled
}

async function renderJourneyPlanned() {
  await renderJourney();
  await planJourney();
}

describe("journey page × active task (Phase B)", () => {
  it("registers the journey task on mount, clears on unmount", async () => {
    installJourneyFetch();
    installGeolocation();
    await renderJourneyPlanned();
    expect(getActiveTask()?.type).toBe("journey");
    expect(getActiveTask()?.label).toBe("Guided Journey");
    expect(getActiveTask()?.handlers.length).toBe(9);

    await act(async () => root?.unmount());
    expect(getActiveTask()).toBeNull();
    root = null;
    container?.remove();
    container = null;
  });

  it("phase-aware: howFar announces remaining distance; 'yes' starts guidance", async () => {
    installJourneyFetch();
    installGeolocation();
    await renderJourneyPlanned();

    // Single candidate → auto-selected → route planned → summary phase.
    const task = getActiveTask()!;
    const howFar = task.handlers.find((h) => h.id === "howFar")!;
    act(() => {
      howFar.run();
    });
    expect(spoken.some((s) => s.includes("metres") || s.includes("km"))).toBe(true);

    // confirm in summary phase → starts guidance ("Guiding")
    const confirm = task.handlers.find((h) => h.id === "confirm")!;
    act(() => {
      confirm.run();
    });
    await act(async () => {});
    expect(container!.textContent).toContain("Guiding");
  });

  it("stopNavigation handler stops guidance and announces it", async () => {
    installJourneyFetch();
    installGeolocation();
    await renderJourneyPlanned();
    const task = getActiveTask()!;
    const stop = task.handlers.find((h) => h.id === "stopNavigation")!;
    act(() => {
      stop.run();
    });
    expect(spoken.some((s) => s.includes("Guidance stopped"))).toBe(true);
    expect(container!.textContent).toContain("Setup"); // back to setup phase
  });

  it("honest failure: howFar with nothing planned says so (no fake answer)", async () => {
    installJourneyFetch();
    installGeolocation();
    await renderJourney(); // setup phase — nothing planned yet
    const task = getActiveTask()!;
    const howFar = task.handlers.find((h) => h.id === "howFar")!;
    act(() => {
      howFar.run();
    });
    expect(spoken.some((s) => s.includes("Plan a destination first"))).toBe(true);
  });
});
