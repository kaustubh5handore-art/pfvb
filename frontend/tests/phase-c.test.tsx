import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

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
  evaluateReroute,
  geocodeCandidates,
  journeyStrings,
  type RerouteState,
} from "@/lib/journey";

/**
 * Phase C — location-biased destination search (C1), deterministic journey
 * rerouting (C2), and the location explainer (C3).
 */

const NOMINATIM_PREFIX = "https://nominatim.openstreetmap.org";

const NOMINATIM_FIXTURE = [
  { lat: "18.5201", lon: "73.8567", display_name: "Nashik College, Nashik, Maharashtra", type: "college" },
];

describe("C1: location-biased destination search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("bias given → bounded local search (bounded=1 + viewbox) AND global fallback search", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => NOMINATIM_FIXTURE,
    })) as unknown as ReturnType<typeof vi.fn>;
    vi.stubGlobal("fetch", fetchMock);

    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });

    expect(found[0].label).toContain("Nashik College");
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    const bounded = urls.find((u) => u.includes("bounded=1"));
    const global = urls.find((u) => !u.includes("bounded=1"));
    expect(bounded).toBeTruthy();
    expect(global).toBeTruthy();
    expect(bounded).toContain("limit=5");
    // viewbox = lon±0.5, lat±0.5 around the user
    expect(bounded).toContain("viewbox=73.36,19.03,74.36,18.03");
  });

  it("no bias (GPS unavailable) → global search, no viewbox", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => NOMINATIM_FIXTURE,
    })) as unknown as ReturnType<typeof vi.fn>;
    vi.stubGlobal("fetch", fetchMock);

    await geocodeCandidates("college");
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).not.toContain("viewbox");
  });
});

describe("C2: reroute policy (pure, deterministic)", () => {
  const fresh: RerouteState = { offRouteCount: 0, lastRerouteAt: 0, attempts: 0 };
  const NOW = 1_000_000;

  it("needs 3 consecutive off-route fixes before rerouting", () => {
    const a = evaluateReroute(fresh, 200, NOW);
    expect(a.reroute).toBe(false);
    expect(a.next.offRouteCount).toBe(1);

    const b = evaluateReroute(a.next, 200, NOW);
    expect(b.reroute).toBe(false);

    const c = evaluateReroute(b.next, 200, NOW);
    expect(c.reroute).toBe(true); // 3rd consecutive fix → go
    expect(c.next.attempts).toBe(1);
    expect(c.next.offRouteCount).toBe(0);
  });

  it("coming back near the route resets the counter", () => {
    const a = evaluateReroute(fresh, 200, NOW);
    const b = evaluateReroute(a.next, 200, NOW);
    const back = evaluateReroute(b.next, 10, NOW); // near the route again
    expect(back.reroute).toBe(false);
    expect(back.next.offRouteCount).toBe(0);
  });

  it("cooldown: no second reroute within 45s", () => {
    const state: RerouteState = { offRouteCount: 2, lastRerouteAt: NOW - 10_000, attempts: 1 };
    const r = evaluateReroute(state, 200, NOW);
    expect(r.reroute).toBe(false);
    expect(r.next.offRouteCount).toBe(3);
  });

  it("cap: never more than 3 reroutes per journey", () => {
    const state: RerouteState = { offRouteCount: 2, lastRerouteAt: NOW - 60_000, attempts: 3 };
    const r = evaluateReroute(state, 200, NOW);
    expect(r.reroute).toBe(false);
    expect(r.next.attempts).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// C3 + integration: explainer visible; plan sends biased search
// ---------------------------------------------------------------------------

function installJourneyFetch() {
  return vi.fn(async (url: string) => {
    if (String(url).includes("nominatim")) {
      return { ok: true, status: 200, json: async () => NOMINATIM_FIXTURE } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        routes: [
          {
            distance: 800,
            duration: 600,
            legs: [
              {
                steps: [
                  { name: "A", distance: 400, maneuver: { type: "depart", location: [73.86, 18.53] } },
                  { name: "B", distance: 400, maneuver: { type: "arrive", location: [73.8567, 18.5201] } },
                ],
              },
            ],
          },
        ],
      }),
    } as Response;
  });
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

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  window.localStorage.clear();
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = (() => {}) as never;
  }
  installGeolocation();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).geolocation;
});

describe("C3: location explainer + biased plan (integration)", () => {
  it("setup phase shows the plain-language location explainer", async () => {
    const { default: JourneyPage } = await import("@/app/journey/page");
    container = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      root = createRoot(container!);
      root!.render(<JourneyPage />);
    });
    expect(container!.textContent).toContain(
      journeyStrings.english.locationExplainer.replace("📍 ", "")
    );
  });

  it("Plan tap uses the biased search (viewbox from the granted location)", async () => {
    const { default: JourneyPage } = await import("@/app/journey/page");
    const fetchMock = installJourneyFetch();
    vi.stubGlobal("fetch", fetchMock);

    container = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      root = createRoot(container!);
      root!.render(<JourneyPage />);
    });

    const input = container!.querySelector<HTMLInputElement>("#jdest")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, "college");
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
    await act(async () => {});

    const nominatimUrl = String(
      fetchMock.mock.calls.find((c) => String(c[0]).startsWith(NOMINATIM_PREFIX))![0]
    );
    expect(nominatimUrl).toContain("viewbox=73.36,19.03,74.36,18.03");
  });
});


// ---------------------------------------------------------------------------
// C1 fix — two-tier search: bounded local + global, merged/deduped/ranked
// ---------------------------------------------------------------------------

const NEARBY_FIXTURE = [
  { place_id: 901, lat: "18.5301", lon: "73.8601", display_name: "Nearby Degree College, College Road, Nashik", type: "college" },
  { place_id: 902, lat: "18.5311", lon: "73.8611", display_name: "Nearby Women's College, Nashik", type: "college" },
];
const FAR_FIXTURE = [
  { place_id: 701, lat: "8.5000", lon: "76.9000", display_name: "Far College, Kozha, Kuravilangad", type: "college" },
  { place_id: 702, lat: "9.0000", lon: "76.5000", display_name: "Another Far College, Kerala", type: "college" },
];

function twoTierFetch(local: unknown[] | null, global: unknown[] | null) {
  return vi.fn(async (url: string) => {
    const u = String(url);
    const body = u.includes("bounded=1")
      ? local
      : global;
    if (body === null) return { ok: false, status: 500, json: async () => [] } as Response;
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as unknown as ReturnType<typeof vi.fn>;
}

describe("C1 fix — two-tier merge, dedupe, ranking", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("local bounded result ranks ahead of a far global result", async () => {
    vi.stubGlobal("fetch", twoTierFetch(NEARBY_FIXTURE, FAR_FIXTURE));
    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });
    expect(found[0].label).toContain("Nearby Degree College");
    expect(found.map((c) => c.label).join("|")).not.toContain("Far College, Kozha, Kuravilangad|Nearby");
  });

  it("global results still appear (after local) — never buried out of the list", async () => {
    vi.stubGlobal("fetch", twoTierFetch(NEARBY_FIXTURE, FAR_FIXTURE));
    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });
    const labels = found.map((c) => c.label).join("|");
    expect(labels).toContain("Nearby Degree College");
    expect(labels).toContain("Far College");
  });

  it("duplicates (same place_id) are removed — local occurrence kept", async () => {
    const dup = [{ place_id: 901, lat: "18.5301", lon: "73.8601", display_name: "Nearby Degree College, College Road, Nashik", type: "college" }];
    vi.stubGlobal("fetch", twoTierFetch(NEARBY_FIXTURE, dup));
    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });
    const count = found.filter((c) => c.placeId === 901).length;
    expect(count).toBe(1);
  });

  it("empty bounded local search → global fallback works", async () => {
    vi.stubGlobal("fetch", twoTierFetch([], FAR_FIXTURE));
    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].label).toContain("Far College");
  });

  it("both tiers empty → honest GEOCODE_EMPTY", async () => {
    vi.stubGlobal("fetch", twoTierFetch([], []));
    await expect(
      geocodeCandidates("college", { lat: 18.53, lon: 73.86 })
    ).rejects.toMatchObject({ code: "GEOCODE_EMPTY" });
  });

  it("local tier failure (500) → global search still serves the user", async () => {
    vi.stubGlobal("fetch", twoTierFetch(null, FAR_FIXTURE));
    const found = await geocodeCandidates("college", { lat: 18.53, lon: 73.86 });
    expect(found.length).toBeGreaterThan(0);
  });

  it('"bus stand": nearby local result first (same ranking path)', async () => {
    const local = [{ place_id: 910, lat: "18.5350", lon: "73.8650", display_name: "Bus Stand, CBS, Nashik", type: "bus_stop" }];
    const global = [{ place_id: 710, lat: "8.5", lon: "76.9", display_name: "Bus Stand, Kerala", type: "bus_stop" }];
    vi.stubGlobal("fetch", twoTierFetch(local, global));
    const found = await geocodeCandidates("bus stand", { lat: 18.53, lon: 73.86 });
    expect(found[0].label).toContain("Nashik");
  });
});
