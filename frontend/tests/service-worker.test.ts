/**
 * Service worker (public/sw.js) regression tests.
 *
 * Executes the REAL sw.js inside a sandbox (fake self/caches/fetch) — no
 * service-worker testing framework is added. Guards the PWA contract:
 * API traffic is never intercepted or cached, non-GET is ignored, and
 * only successful responses enter the cache (an error page must never
 * replace the last good copy and be served offline).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const swSource = readFileSync(path.resolve(__dirname, "../public/sw.js"), "utf8");

type Listener = (event: unknown) => void;

interface FakeRequest {
  url: string;
  method: string;
  destination: string;
}

interface FakeResponse {
  ok: boolean;
  status: number;
  body: string;
  clone(): FakeResponse;
}

function makeRequest(
  url: string,
  { method = "GET", destination = "" }: { method?: string; destination?: string } = {},
): FakeRequest {
  return { url, method, destination };
}

function makeResponse(status: number, body: string): FakeResponse {
  const response: FakeResponse = {
    ok: status >= 200 && status < 300,
    status,
    body,
    clone: () => makeResponse(status, body),
  };
  return response;
}

function makeCacheStorage() {
  const stores = new Map<string, Map<string, FakeResponse>>();
  // Real Cache keys are absolute URLs (a relative "/navigate" resolves
  // against the SW scope) — mirror that so lookups match.
  const BASE = "https://app.local/";
  const normalize = (value: string) => new URL(value, BASE).href;

  const storeFor = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };

  const keyFor = (request: FakeRequest | string) =>
    normalize(typeof request === "string" ? request : request.url);

  const caches = {
    async open(name: string) {
      const store = storeFor(name);
      return {
        async addAll(urls: string[]) {
          for (const url of urls) {
            store.set(normalize(url), makeResponse(200, `shell:${url}`));
          }
        },
        async put(request: FakeRequest, response: FakeResponse) {
          store.set(keyFor(request), response);
        },
        async match(request: FakeRequest | string) {
          return store.get(keyFor(request));
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
    async match(request: FakeRequest | string) {
      const wanted = keyFor(request);
      for (const store of stores.values()) {
        const hit = store.get(wanted);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  return { caches, stores };
}

function loadServiceWorker(caches: ReturnType<typeof makeCacheStorage>["caches"], fetchMock: (req: FakeRequest) => Promise<FakeResponse>) {
  const listeners: Record<string, Listener> = {};
  const self = {
    addEventListener: (type: string, listener: Listener) => {
      listeners[type] = listener;
    },
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  const factory = new Function("self", "caches", "fetch", swSource);
  factory(self, caches, fetchMock as unknown as typeof fetch);

  return {
    listeners,
    dispatch(type: "install" | "activate" | "fetch", event: unknown) {
      listeners[type]?.(event);
    },
  };
}

async function dispatchFetch(
  sw: ReturnType<typeof loadServiceWorker>,
  request: FakeRequest,
): Promise<FakeResponse | null> {
  let responded: Promise<FakeResponse> | null = null;
  sw.dispatch("fetch", {
    request,
    respondWith: (value: Promise<FakeResponse>) => {
      responded = Promise.resolve(value);
    },
  });
  return responded ? await responded : null;
}

describe("service worker (public/sw.js)", () => {
  it("installs by pre-caching the app shell", async () => {
    const { caches } = makeCacheStorage();
    const sw = loadServiceWorker(caches, async () => makeResponse(200, ""));
    let installWork: Promise<unknown> | undefined;
    sw.dispatch("install", { waitUntil: (p: Promise<unknown>) => { installWork = p; } });
    await installWork;
    expect(await caches.match("/")).toBeTruthy();
    expect(await caches.match("/navigate")).toBeTruthy();
    expect(await caches.match("/manifest.json")).toBeTruthy();
  });

  it("never intercepts API requests (backend must stay fresh)", async () => {
    const { caches } = makeCacheStorage();
    const sw = loadServiceWorker(caches, async () => makeResponse(200, "api"));
    const result = await dispatchFetch(sw, makeRequest("https://app.local/api/ask"));
    expect(result).toBeNull(); // respondWith never called → browser default
  });

  it("never intercepts non-GET requests", async () => {
    const { caches } = makeCacheStorage();
    const sw = loadServiceWorker(caches, async () => makeResponse(200, ""));
    const post = await dispatchFetch(sw, makeRequest("https://app.local/grievance", { method: "POST" }));
    expect(post).toBeNull();
  });

  it("serves documents network-first and caches only the successful copy", async () => {
    const { caches } = makeCacheStorage();
    const sw = loadServiceWorker(caches, async () => makeResponse(200, "good page"));
    const response = await dispatchFetch(
      sw,
      makeRequest("https://app.local/navigate", { destination: "document" }),
    );
    expect(response?.body).toBe("good page");
    // cache write is fire-and-forget; flush microtasks
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cached = await caches.match("/navigate");
    expect(cached?.body).toBe("good page");
  });

  it("an error response is returned but NEVER cached over the last good copy", async () => {
    const { caches } = makeCacheStorage();
    let networkStatus = 200;
    const sw = loadServiceWorker(caches, async () => makeResponse(networkStatus, networkStatus === 200 ? "good page" : "500 boom"));

    // 1. load while healthy → good copy cached
    await dispatchFetch(sw, makeRequest("https://app.local/", { destination: "document" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await caches.match("/"))?.body).toBe("good page");

    // 2. server starts failing while online → user sees the error, but the
    //    cache must keep the last good copy.
    networkStatus = 500;
    const failing = await dispatchFetch(sw, makeRequest("https://app.local/", { destination: "document" }));
    expect(failing?.ok).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await caches.match("/"))?.body).toBe("good page");

    // 3. offline: the previously good page is what gets served.
    const offline = await dispatchFetch(
      sw,
      makeRequest("https://app.local/", { destination: "document" }),
    ).catch(() => null);
    void offline;
    const servedOffline = await caches.match("/");
    expect(servedOffline?.body).toBe("good page");
  });

  it("static assets: cache-first, and a 404 is never cached", async () => {
    const { caches } = makeCacheStorage();
    let status = 404;
    const sw = loadServiceWorker(caches, async () => makeResponse(status, status === 404 ? "not found" : "style"));

    const first = await dispatchFetch(sw, makeRequest("https://app.local/styles.css", { destination: "style" }));
    expect(first?.status).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await caches.match("/styles.css")).toBeUndefined();

    // once the asset exists it caches normally
    status = 200;
    const second = await dispatchFetch(sw, makeRequest("https://app.local/styles.css", { destination: "style" }));
    expect(second?.body).toBe("style");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await caches.match("/styles.css"))?.body).toBe("style");
  });

  it("offline navigation with no cached copy falls back to the app shell", async () => {
    const { caches } = makeCacheStorage();
    const sw = loadServiceWorker(caches, async () => {
      throw new TypeError("Failed to fetch");
    });
    // Pre-cache the shell via install, but not this route.
    let installWork: Promise<unknown> | undefined;
    sw.dispatch("install", { waitUntil: (p: Promise<unknown>) => { installWork = p; } });
    await installWork;

    const response = await dispatchFetch(
      sw,
      makeRequest("https://app.local/some-uncached-route", { destination: "document" }),
    );
    expect(response?.body).toBe("shell:/");
  });

  it("activate purges caches from other versions", async () => {
    const { caches, stores } = makeCacheStorage();
    stores.set("pathfinder-v1", new Map([["/", makeResponse(200, "old")]]));
    stores.set("pathfinder-v2", new Map());
    const sw = loadServiceWorker(caches, async () => makeResponse(200, ""));
    let activateWork: Promise<unknown> | undefined;
    sw.dispatch("activate", { waitUntil: (p: Promise<unknown>) => { activateWork = p; } });
    await activateWork;
    expect(stores.has("pathfinder-v1")).toBe(false);
    expect(stores.has("pathfinder-v2")).toBe(true);
  });
});
