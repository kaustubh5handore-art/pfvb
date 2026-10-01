import { describe, it, expect } from "vitest";
import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { doraActions } from "@/lib/dora/actions";

/**
 * Deep-link integrity — the V3 mobile contract (M1).
 *
 * The Android TWA (app.pfvb.twa) opens canonical HTTPS App Links against the
 * production origin. Every route reachable through the Dora action registry —
 * the static factories in lib/dora/actions.ts AND the parameterized
 * openFeature(...) references in lib/dora/intents.ts — must be a real page
 * under app/. If a route is renamed or removed without updating Dora, this
 * test fails instead of shipping dead deep links.
 *
 * Nothing is hardcoded from memory: routes on disk are enumerated from the
 * app/ directory; Dora routes come from executing the actual registry and
 * scanning the actual registry sources.
 */

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..", "app");
const doraDir = join(here, "..", "lib", "dora");

/** All routes that actually exist as pages in app/ (recursive). */
function existingAppRoutes(): Set<string> {
  const routes = new Set<string>();
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full, `${prefix}/${entry}`);
      } else if (entry === "page.tsx") {
        // app/page.tsx → "/", app/assist/page.tsx → "/assist", etc.
        routes.add(prefix === "" ? "/" : prefix);
      }
    }
  };
  walk(appDir, "");
  return routes;
}

/**
 * Every deep-linkable route the Dora registry can produce:
 * 1. routes carried by calling each zero-argument factory in doraActions,
 * 2. route literals in the registry sources (parameterized openFeature(...)
 *    targets in the intent rules, and the change_language fallback).
 */
function doraReferencedRoutes(): Set<string> {
  const routes = new Set<string>();

  for (const [name, factory] of Object.entries(doraActions)) {
    if (typeof factory !== "function" || factory.length > 0) continue; // skip parameterized
    const action = (factory as () => { route?: string })();
    if (action?.route) routes.add(action.route);
  }

  for (const file of ["actions.ts", "intents.ts"]) {
    const source = readFileSync(join(doraDir, file), "utf8");
    for (const match of Array.from(source.matchAll(/["'`](\/[a-z0-9\-/#]*)["'`]/g))) {
      routes.add(match[1]);
    }
  }

  return routes;
}

/** The canonical HTTPS App Link targets documented in the V3 report + TWA README. */
const CANONICAL_DEEP_LINKS = [
  "/",
  "/dora",
  "/navigate",
  "/grievance",
  "/sos",
  "/settings",
  "/assist",
];

describe("deep-link integrity (V3 mobile contract)", () => {
  const appRoutes = existingAppRoutes();
  const doraRoutes = Array.from(doraReferencedRoutes());

  it("discovers app pages and Dora references (sanity — the test itself must not be empty)", () => {
    // The home page and the Dora surface must exist for any of this to mean anything.
    expect(appRoutes.has("/")).toBe(true);
    expect(appRoutes.has("/dora")).toBe(true);
    // The registry scan must have found the known static factory routes.
    expect(doraRoutes).toContain("/navigate");
    expect(doraRoutes).toContain("/grievance");
    expect(doraRoutes).toContain("/sos");
    expect(doraRoutes).toContain("/assist");
    expect(doraRoutes).toContain("/settings");
  });

  it("every route referenced by the Dora action registry resolves to a real page", () => {
    const dead = doraRoutes.filter((route) => {
      const path = route.split("#")[0]; // /assist#civic → /assist
      return !appRoutes.has(path);
    });
    expect(dead).toEqual([]);
  });

  it("every canonical App Link target documented for the TWA exists", () => {
    const dead = CANONICAL_DEEP_LINKS.filter((route) => !appRoutes.has(route));
    expect(dead).toEqual([]);
  });
});
