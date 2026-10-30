/**
 * Document reader error recovery.
 *
 * Exercises the PRODUCTION paths: documentErrorMessage (the exact
 * function document/page.tsx calls) and readDocument (fetch → handle →
 * ApiError), never a copy of the logic. Each category maps to the
 * verified /api/document contract; raw exception text and backend
 * detail strings must never reach the user.
 */
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, documentErrorMessage, readDocument } from "@/lib/voicebridgeApi";

// jsdom lacks AbortSignal.timeout used by readDocument's 45s cap;
// production browsers have it. Test-only stand-in (same as phase-b).
beforeAll(() => {
  const AS = (window as unknown as Record<string, unknown>).AbortSignal as
    | (typeof AbortSignal & Record<string, unknown>)
    | undefined;
  if (AS && typeof AS.timeout !== "function") {
    AS.timeout = (() => new AbortController().signal) as unknown as never;
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetchWithStatus(status: number, detail?: unknown) {
  const fetchMock = vi.fn(async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => (detail === undefined ? null : detail),
    }) as Response,
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("readDocument error propagation (real fetch path)", () => {
  it("HTTP 429 rejects with ApiError carrying the status", async () => {
    stubFetchWithStatus(429, { detail: "Rate limit exceeded: 10 per minute." });
    const file = new File(["x"], "doc.jpg", { type: "image/jpeg" });
    const rejection = await readDocument(file, "hindi").then(
      () => null,
      (err: unknown) => err,
    );
    expect(rejection).toBeInstanceOf(ApiError);
    expect((rejection as ApiError).status).toBe(429);
  });

  it("HTTP 413 rejects with ApiError carrying the status", async () => {
    stubFetchWithStatus(413, { detail: "Image too large (max 8MB)." });
    const file = new File(["x"], "big.png", { type: "image/png" });
    const rejection = await readDocument(file, "english").then(
      () => null,
      (err: unknown) => err,
    );
    expect(rejection).toBeInstanceOf(ApiError);
    expect((rejection as ApiError).status).toBe(413);
  });

  it("network failure rejects with a plain TypeError (not ApiError)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const file = new File(["x"], "doc.jpg", { type: "image/jpeg" });
    const rejection = await readDocument(file, "english").then(
      () => null,
      (err: unknown) => err,
    );
    expect(rejection).toBeInstanceOf(TypeError);
    expect(rejection).not.toBeInstanceOf(ApiError);
  });

  it("successful 200 response still resolves with guidance (workflow preserved)", async () => {
    stubFetchWithStatus(200, {
      guidance: "This is a ration card.",
      risk_flag: "low",
      confidence: "high",
    });
    const file = new File(["x"], "doc.jpg", { type: "image/jpeg" });
    await expect(readDocument(file, "hindi")).resolves.toMatchObject({
      guidance: "This is a ration card.",
      confidence: "high",
    });
  });
});

describe("documentErrorMessage categories (the function the page calls)", () => {
  const online = true;

  it("400 unsupported file type → format guidance", () => {
    expect(documentErrorMessage(new ApiError(400, "Only JPEG, PNG, or WEBP images are accepted."), online)).toContain(
      "JPEG, PNG or WEBP",
    );
  });

  it("413 oversize → smaller-photo guidance", () => {
    expect(documentErrorMessage(new ApiError(413, "Image too large (max 8MB)."), online)).toContain(
      "too large",
    );
  });

  it("429 rate limit / quota → request-limit message", () => {
    expect(documentErrorMessage(new ApiError(429, "Quota exceeded"), online)).toContain(
      "request limit",
    );
  });

  it("504 → took-too-long message", () => {
    expect(documentErrorMessage(new ApiError(504, "Gateway Timeout"), online)).toContain(
      "took too long",
    );
  });

  it("500 → server-side failure message", () => {
    expect(documentErrorMessage(new ApiError(500, "Internal Server Error"), online)).toContain(
      "went wrong on our side",
    );
  });

  it("other 4xx → honest retake guidance, not a server error", () => {
    expect(documentErrorMessage(new ApiError(422, "Unprocessable"), online)).toContain(
      "better light",
    );
  });

  it("client 45s cap (DOMException TimeoutError) → took-too-long message", () => {
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    expect(documentErrorMessage(timeout, online)).toContain("took too long");
  });

  it("offline fetch failure → offline message naming on-device tools", () => {
    expect(documentErrorMessage(new TypeError("Failed to fetch"), false)).toContain("offline");
    expect(documentErrorMessage(new TypeError("Failed to fetch"), false)).toContain(
      "on-device tools",
    );
  });

  it("online fetch failure → connection message", () => {
    expect(documentErrorMessage(new TypeError("Failed to fetch"), online)).toContain(
      "couldn't reach",
    );
  });

  it("unclassifiable error → generic retry, still no raw exception", () => {
    expect(documentErrorMessage(new Error("db pool exhausted at 0x7f"), online)).toContain(
      "try again",
    );
  });

  it("never leaks backend detail strings or stack traces", () => {
    const raw = "SupabaseConnectionError: connection to pg_pool failed";
    const cases = [
      documentErrorMessage(new ApiError(500, raw), online),
      documentErrorMessage(new ApiError(429, raw), online),
      documentErrorMessage(new Error(raw), online),
      documentErrorMessage(new TypeError("Failed to fetch"), false),
    ];
    for (const message of cases) {
      expect(message).not.toContain("Supabase");
      expect(message).not.toContain("pg_pool");
      expect(message).not.toContain("0x7f");
      expect(message).not.toContain("Error:");
    }
  });
});
