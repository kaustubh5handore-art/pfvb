/**
 * portal-voice-guidance.test.ts — regression test suite for Online-Only Voice Guidance.
 *
 * Requirements:
 *  - Voice Guidance must operate ONLY when an internet connection is available
 *    and the required online service is reachable.
 *  - OFFLINE VOICE GUIDANCE MUST NOT EXIST: no offline speech generation, no
 *    fabricated local fallbacks.
 *  - Clear notification when offline.
 *  - In-flight request cancellation on disconnect or abort, with speech cancellation.
 *  - Automatic restoration on reconnection without application restart.
 *  - Response validation: empty, malformed, or irrelevant responses are not spoken.
 *  - Duplicate responses are not announced repeatedly.
 *  - Multi-language verification (English, Hindi, Marathi, Tamil).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";

import GuidePage from "@/app/guide/page";
import { analyzePortalScreen } from "@/lib/guideApi";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SERVICE = {
  id: "aadhaar-address",
  name: "Update Aadhaar address",
  name_hi: "आधार पता अपडेट",
  description: "Update the address on your Aadhaar card online",
  documents: ["Current Aadhaar", "Proof of address"],
  fee: "Rs 50",
  total_steps: 4,
  sensitive_steps: 1,
  portal_url: "https://myaadhaar.uidai.gov.in/",
  steps: [
    { n: 1, title: "Log in", detail: "Enter Aadhaar number and OTP.", sensitive: true },
    { n: 2, title: "Select address", detail: "Choose Address Update." },
    { n: 3, title: "Enter new address", detail: "Type your full current address." },
    { n: 4, title: "Payment", detail: "Pay 50 rupees." },
  ],
};

const SAMPLE_ANALYSIS = {
  matched_step: 2,
  confidence: "high" as const,
  screen_summary: "You are on the address update selection screen.",
  actions: ["Click on Update Address via Document Proof.", "Click Next to proceed."],
  sensitive_warning: "",
  needs_confirmation: false,
  next_step_hint: "Have your electricity bill or rent agreement ready.",
  language: "english",
};

class MockSpeechSynthesisUtterance {
  text: string;
  lang = "";
  voice: unknown = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

describe("Online-Only Voice Guidance (PART A & C)", () => {
  let root: Root;
  let container: HTMLDivElement;
  let dom: JSDOM;
  let originalOnLine: boolean;
  let spokenTexts: string[] = [];
  let cancelledSpeechCount = 0;

  beforeEach(() => {
    dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
      url: "http://localhost/",
    });
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;
    globalThis.navigator = dom.window.navigator;
    originalOnLine = navigator.onLine;

    spokenTexts = [];
    cancelledSpeechCount = 0;

    (globalThis.window as unknown as Record<string, unknown>).SpeechSynthesisUtterance =
      MockSpeechSynthesisUtterance;
    (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance =
      MockSpeechSynthesisUtterance;

    // Mock speechSynthesis
    Object.defineProperty(globalThis.window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: vi.fn((utterance: MockSpeechSynthesisUtterance) => {
          if (utterance.text && utterance.text.trim().length > 0) {
            spokenTexts.push(utterance.text);
          }
          setTimeout(() => utterance.onend?.(), 0);
        }),
        cancel: vi.fn(() => {
          cancelledSpeechCount += 1;
        }),
        getVoices: vi.fn(() => [
          {
            name: "Google English",
            lang: "en-US",
            voiceURI: "Google English",
            default: true,
            localService: true,
          },
        ]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    // Provide AbortSignal.timeout polyfill if missing in jsdom
    const AS = (globalThis.window as unknown as Record<string, unknown>).AbortSignal as
      | (typeof AbortSignal & Record<string, unknown>)
      | undefined;
    if (AS && typeof AS.timeout !== "function") {
      AS.timeout = (() => new AbortController().signal) as unknown as never;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: originalOnLine,
    });
    vi.unstubAllGlobals();
  });

  function setOnline(value: boolean) {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value,
    });
  }

  function fireWindowEvent(type: "online" | "offline") {
    act(() => {
      window.dispatchEvent(new dom.window.Event(type));
    });
  }

  function mockFetchSuccess(analysis = SAMPLE_ANALYSIS) {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/guide/services/")) {
        return {
          ok: true,
          status: 200,
          json: async () => SAMPLE_SERVICE,
        } as Response;
      }
      if (urlStr.includes("/api/guide/services")) {
        return {
          ok: true,
          status: 200,
          json: async () => [SAMPLE_SERVICE],
        } as Response;
      }
      if (urlStr.includes("/api/guide/screen")) {
        return {
          ok: true,
          status: 200,
          json: async () => analysis,
        } as Response;
      }
      return { ok: false, status: 404, json: async () => ({ detail: "Not found" }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("successful online response produces speech from verified online analysis", async () => {
    setOnline(true);
    mockFetchSuccess();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    // Click on a service card to open it
    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    expect(serviceCard).not.toBeNull();
    await act(async () => {
      serviceCard.click();
    });

    // Step guidance from multilingual Voice Assistant on opening service
    expect(spokenTexts).toContain("Log in. Enter Aadhaar number and OTP.");

    // Select a file to trigger analyzeCurrentScreen
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const fakeFile = new File(["fake-image-bytes"], "portal.png", { type: "image/png" });
    vi.spyOn(globalThis, "FileReader").mockImplementation(() => {
      const reader = {
        readAsDataURL: () => {
          reader.result = "data:image/png;base64,ZmFrZS1pbWFnZQ==";
          setTimeout(() => reader.onload?.({} as ProgressEvent<FileReader>), 0);
        },
        onload: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        onerror: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        result: "",
      };
      return reader as unknown as FileReader;
    });

    await act(async () => {
      Object.defineProperty(fileInput, "files", {
        value: [fakeFile],
        writable: true,
      });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Verify online analysis speech was delivered after step guidance
    expect(spokenTexts.length).toBe(2);
    expect(spokenTexts[1]).toContain("You are on the address update selection screen.");
    expect(spokenTexts[1]).toContain("Click on Update Address via Document Proof.");
  });

  it("internet unavailable prevents speech and displays prominent requirement warning", async () => {
    setOnline(false);
    mockFetchSuccess();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    // Clear warning must be displayed at top of panel
    const warning = container.querySelector('[data-testid="guide-offline-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toMatch(/internet connection required for voice guidance/i);

    // Open service to inspect buttons
    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    if (serviceCard) {
      await act(async () => {
        serviceCard.click();
      });
    }

    // Screen analysis buttons must be disabled when offline
    const photoBtn = container.querySelector(".guide-screen-section button.btn-primary") as HTMLButtonElement;
    const uploadBtn = container.querySelector(".guide-screen-section button.btn-secondary") as HTMLButtonElement;
    expect(photoBtn?.disabled).toBe(true);
    expect(uploadBtn?.disabled).toBe(true);

    // Only step guidance from initial open; zero vision speech generated offline
    expect(spokenTexts).toEqual(["Log in. Enter Aadhaar number and OTP."]);
  });

  it("API failure (HTTP 500) does not produce fabricated speech", async () => {
    setOnline(true);
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/guide/services/")) {
        return { ok: true, status: 200, json: async () => SAMPLE_SERVICE } as Response;
      }
      if (urlStr.includes("/api/guide/services")) {
        return { ok: true, status: 200, json: async () => [SAMPLE_SERVICE] } as Response;
      }
      if (urlStr.includes("/api/guide/screen")) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ detail: "AI Vision Service unavailable" }),
        } as Response;
      }
      return { ok: false, status: 404, json: async () => null } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    await act(async () => {
      serviceCard.click();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(["fake-image-bytes"], "portal.png", { type: "image/png" });

    vi.spyOn(globalThis, "FileReader").mockImplementation(() => {
      const reader = {
        readAsDataURL: () => {
          reader.result = "data:image/png;base64,ZmFrZQ==";
          setTimeout(() => reader.onload?.({} as ProgressEvent<FileReader>), 0);
        },
        onload: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        onerror: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        result: "",
      };
      return reader as unknown as FileReader;
    });

    await act(async () => {
      Object.defineProperty(fileInput, "files", { value: [fakeFile], writable: true });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Only step guidance from initial open; zero vision speech on API failure
    expect(spokenTexts).toEqual(["Log in. Enter Aadhaar number and OTP."]);
    const errorBox = container.querySelector(".guide-screen-section .vb-warn");
    expect(errorBox).not.toBeNull();
    expect(errorBox?.textContent).toContain("AI Vision Service unavailable");
  });

  it("empty, malformed, or unidentifiable responses are NOT spoken", async () => {
    setOnline(true);
    // Malformed response with empty actions, empty summary, low confidence
    const emptyAnalysis = {
      matched_step: 0,
      confidence: "low" as const,
      screen_summary: "",
      actions: [],
      sensitive_warning: "",
      needs_confirmation: false,
      next_step_hint: "",
      language: "english",
    };
    mockFetchSuccess(emptyAnalysis);

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    await act(async () => {
      serviceCard.click();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(["fake-image-bytes"], "portal.png", { type: "image/png" });
    vi.spyOn(globalThis, "FileReader").mockImplementation(() => {
      const reader = {
        readAsDataURL: () => {
          reader.result = "data:image/png;base64,ZmFrZQ==";
          setTimeout(() => reader.onload?.({} as ProgressEvent<FileReader>), 0);
        },
        onload: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        onerror: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        result: "",
      };
      return reader as unknown as FileReader;
    });

    await act(async () => {
      Object.defineProperty(fileInput, "files", { value: [fakeFile], writable: true });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Only step guidance from initial open; no fabricated vision voice output
    expect(spokenTexts).toEqual(["Log in. Enter Aadhaar number and OTP."]);
  });

  it("disconnection during in-flight request aborts cleanly and cancels speech", async () => {
    setOnline(true);
    let abortObserved = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr.includes("/api/guide/services/")) {
          return { ok: true, status: 200, json: async () => SAMPLE_SERVICE } as Response;
        }
        if (urlStr.includes("/api/guide/services")) {
          return { ok: true, status: 200, json: async () => [SAMPLE_SERVICE] } as Response;
        }
        if (urlStr.includes("/api/guide/screen")) {
          init?.signal?.addEventListener("abort", () => {
            abortObserved = true;
          });
          // In-flight pending promise
          await new Promise((resolve) => setTimeout(resolve, 500));
          return { ok: true, status: 200, json: async () => SAMPLE_ANALYSIS } as Response;
        }
        return { ok: false, status: 404, json: async () => null } as Response;
      })
    );

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    await act(async () => {
      serviceCard.click();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(["fake-image-bytes"], "portal.png", { type: "image/png" });
    vi.spyOn(globalThis, "FileReader").mockImplementation(() => {
      const reader = {
        readAsDataURL: () => {
          reader.result = "data:image/png;base64,ZmFrZQ==";
          reader.onload?.({} as ProgressEvent<FileReader>);
        },
        onload: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        onerror: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        result: "",
      };
      return reader as unknown as FileReader;
    });

    // Trigger analysis
    act(() => {
      Object.defineProperty(fileInput, "files", { value: [fakeFile], writable: true });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });

    // Wait 5ms for analyzePortalScreen to be called
    await new Promise((r) => setTimeout(r, 5));

    // Device disconnects mid-flight
    setOnline(false);
    fireWindowEvent("offline");

    // Speech synthesis cancelled immediately and in-flight fetch signal aborted
    expect(cancelledSpeechCount).toBeGreaterThanOrEqual(1);
    expect(abortObserved).toBe(true);
    expect(spokenTexts).toEqual(["Log in. Enter Aadhaar number and OTP."]);
  });

  it("reconnection automatically restores Voice Guidance without application restart", async () => {
    setOnline(false);
    mockFetchSuccess();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    expect(container.querySelector('[data-testid="guide-offline-warning"]')).not.toBeNull();

    // Connection restored
    setOnline(true);
    await act(async () => {
      fireWindowEvent("online");
    });

    // Warning is dismissed and controls are restored
    expect(container.querySelector('[data-testid="guide-offline-warning"]')).toBeNull();
  });

  it("duplicate responses are not announced repeatedly", async () => {
    setOnline(true);
    mockFetchSuccess();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    const serviceCard = container.querySelector(".guide-service-card") as HTMLButtonElement;
    await act(async () => {
      serviceCard.click();
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(["fake-image-bytes"], "portal.png", { type: "image/png" });
    vi.spyOn(globalThis, "FileReader").mockImplementation(() => {
      const reader = {
        readAsDataURL: () => {
          reader.result = "data:image/png;base64,ZmFrZQ==";
          setTimeout(() => reader.onload?.({} as ProgressEvent<FileReader>), 0);
        },
        onload: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        onerror: null as ((ev: ProgressEvent<FileReader>) => void) | null,
        result: "",
      };
      return reader as unknown as FileReader;
    });

    // First analysis
    await act(async () => {
      Object.defineProperty(fileInput, "files", { value: [fakeFile], writable: true });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(spokenTexts.length).toBe(2);

    // Second analysis with identical screen result
    await act(async () => {
      Object.defineProperty(fileInput, "files", { value: [fakeFile], writable: true });
      fileInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Suppressed duplicate announcement
    expect(spokenTexts.length).toBe(2);
  });

  it("supports passing custom AbortSignal to analyzePortalScreen", async () => {
    const ac = new AbortController();
    let receivedSignal: AbortSignal | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        receivedSignal = init?.signal as AbortSignal | undefined;
        return {
          ok: true,
          status: 200,
          json: async () => SAMPLE_ANALYSIS,
        } as Response;
      })
    );

    await analyzePortalScreen("base64data", "aadhaar-address", "hindi", 1, ac.signal);
    expect(receivedSignal).toBeDefined();
  });
});
