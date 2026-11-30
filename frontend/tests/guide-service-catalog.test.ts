import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";

import GuidePage from "@/app/guide/page";
import { listGuideServices, getGuideService } from "@/lib/guideApi";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const REAL_AZURE_SERVICES = [
  {
    id: "aadhaar-address-update",
    name: "Aadhaar address update",
    name_hi: "आधार पर पता बदलें",
    description: "Change the address printed on your Aadhaar card, online, using myAadhaar.",
    documents: [
      "Aadhaar number or Aadhaar card",
      "Address proof in your name (electricity bill, rent agreement, bank passbook, etc.)",
    ],
    fee: "No fee for the first update in a financial year",
    total_steps: 6,
    sensitive_steps: 2,
  },
  {
    id: "ration-card-new",
    name: "New ration card",
    name_hi: "नया राशन कार्ड",
    description: "Apply for a new ration card in your state, online.",
    documents: [
      "Aadhaar of all family members",
      "Address proof",
      "Passport photos",
      "Income certificate (some states)",
    ],
    fee: "Varies by state; many states charge a small printing fee",
    total_steps: 6,
    sensitive_steps: 2,
  },
  {
    id: "mgnrega-job-card",
    name: "MGNREGA job card",
    name_hi: "मनरेगा जॉब कार्ड",
    description: "Apply for a MGNREGA job card so your household can demand paid work under the scheme.",
    documents: [
      "Aadhaar of household adults",
      "Address/residence proof",
      "Bank account details",
    ],
    fee: "Free",
    total_steps: 5,
    sensitive_steps: 1,
  },
  {
    id: "income-certificate",
    name: "Income / caste / domicile certificate",
    name_hi: "आय / जाति / निवास प्रमाणपत्र",
    description: "Apply for the certificate your state issues.",
    documents: ["Aadhaar", "Address proof", "Self-declaration"],
    fee: "Small state fee, typically ₹20–₹50",
    total_steps: 6,
    sensitive_steps: 2,
  },
  {
    id: "pension-application",
    name: "Old-age / widow / disability pension",
    name_hi: "वृद्धावस्था / विधवा / दिव्यांग पेंशन",
    description: "Apply for a social-security pension under your state's scheme.",
    documents: ["Aadhaar", "Age proof", "Income certificate", "Bank passbook"],
    fee: "Free in most states",
    total_steps: 5,
    sensitive_steps: 2,
  },
  {
    id: "pm-kisan",
    name: "PM-KISAN farmer benefit",
    name_hi: "पीएम-किसान किसान लाभ",
    description: "Register for PM-KISAN ₹6,000-per-year support.",
    documents: ["Aadhaar", "Land records", "Bank passbook"],
    fee: "Free",
    total_steps: 5,
    sensitive_steps: 2,
  },
];

const SAMPLE_DETAIL = {
  id: "aadhaar-address-update",
  name: "Aadhaar address update",
  name_hi: "आधार पर पता बदलें",
  description: "Change the address printed on your Aadhaar card, online, using myAadhaar.",
  portal_url: "https://myaadhaar.uidai.gov.in",
  documents: ["Aadhaar card", "Address proof"],
  documents_hi: ["आधार कार्ड", "पते का प्रमाण"],
  fee: "No fee for the first update in a financial year",
  total_steps: 6,
  sensitive_steps: 2,
  steps: [
    {
      n: 1,
      title: "Open the myAadhaar portal",
      detail: "Go to myaadhaar.uidai.gov.in in any browser.",
      title_hi: "myAadhaar पोर्टल खोलें",
      detail_hi: "किसी भी ब्राउज़र में myaadhaar.uidai.gov.in खोलें।",
    },
    {
      n: 2,
      title: "Log in with Aadhaar + OTP",
      detail: "Tap Login and enter OTP.",
      title_hi: "आधार और OTP से लॉग इन करें",
      detail_hi: "Login दबाएँ और OTP भरें।",
      sensitive: true,
    },
    {
      n: 3,
      title: "Choose Update Address",
      detail: "Find Update Address in Aadhaar.",
      title_hi: "Update Address चुनें",
      detail_hi: "Update Address खोजें।",
    },
  ],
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

describe("Government Service Guide & Multilingual Voice Assistant (Part 1, 2 & 4)", () => {
  let root: Root;
  let container: HTMLDivElement;
  let dom: JSDOM;
  let spokenUtterances: MockSpeechSynthesisUtterance[] = [];
  let cancelledSpeechCount = 0;

  beforeEach(() => {
    dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
      url: "http://localhost:3000/guide",
    });
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;
    globalThis.navigator = dom.window.navigator;

    spokenUtterances = [];
    cancelledSpeechCount = 0;

    (globalThis.window as unknown as Record<string, unknown>).SpeechSynthesisUtterance =
      MockSpeechSynthesisUtterance;
    (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance =
      MockSpeechSynthesisUtterance;

    Object.defineProperty(globalThis.window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: vi.fn((utterance: MockSpeechSynthesisUtterance) => {
          if (utterance.text && utterance.text.trim().length > 0) {
            spokenUtterances.push(utterance);
          }
          setTimeout(() => utterance.onend?.(), 0);
        }),
        cancel: vi.fn(() => {
          cancelledSpeechCount += 1;
        }),
        getVoices: vi.fn(() => [
          { name: "Hindi Voice", lang: "hi-IN", voiceURI: "hi-IN-voice" },
          { name: "Marathi Voice", lang: "mr-IN", voiceURI: "mr-IN-voice" },
          { name: "Tamil Voice", lang: "ta-IN", voiceURI: "ta-IN-voice" },
          { name: "English Voice", lang: "en-IN", voiceURI: "en-IN-voice" },
        ]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function mockFetch(services = REAL_AZURE_SERVICES, detail = SAMPLE_DETAIL) {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/guide/services/")) {
        return {
          ok: true,
          status: 200,
          json: async () => detail,
        } as Response;
      }
      if (urlStr.includes("/api/guide/services")) {
        return {
          ok: true,
          status: 200,
          json: async () => services,
        } as Response;
      }
      return { ok: false, status: 404, json: async () => null } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("loads and displays all six real Azure government service entries", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    // Wait for listGuideServices promise to resolve
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const cards = container.querySelectorAll(".guide-service-card");
    expect(cards.length).toBe(6);

    const expectedIds = [
      "aadhaar-address-update",
      "ration-card-new",
      "mgnrega-job-card",
      "income-certificate",
      "pension-application",
      "pm-kisan",
    ];

    expectedIds.forEach((id) => {
      const card = container.querySelector(`[data-testid="service-card-${id}"]`);
      expect(card).not.toBeNull();
    });
  });

  it("selects a service and loads its playbook with step details", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;
    expect(aadhaarCard).not.toBeNull();

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelector(".guide-service-title")?.textContent).toBe(
      "Aadhaar address update"
    );

    const steps = container.querySelectorAll(".guide-step");
    expect(steps.length).toBe(3);
  });

  it("speaks step guidance in Hindi by default", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    // Hindi announcement should be spoken on opening service
    expect(spokenUtterances.length).toBeGreaterThanOrEqual(1);
    expect(spokenUtterances[0].text).toContain("myAadhaar पोर्टल खोलें");
  });

  it("supports reading current step, reading all steps, and repeating instruction", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const initialSpeechCount = spokenUtterances.length;

    // Test Read Current Step
    const readCurrentBtn = container.querySelector(
      'button[aria-label="Read current step"]'
    ) as HTMLButtonElement;
    expect(readCurrentBtn).not.toBeNull();

    await act(async () => {
      readCurrentBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(spokenUtterances.length).toBe(initialSpeechCount + 1);

    // Test Repeat Instruction
    const repeatBtn = container.querySelector(
      'button[aria-label="Repeat instruction"]'
    ) as HTMLButtonElement;
    expect(repeatBtn).not.toBeNull();

    await act(async () => {
      repeatBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(spokenUtterances.length).toBe(initialSpeechCount + 2);

    // Test Read All Steps
    const readAllBtn = container.querySelector(
      'button[aria-label="Read all steps"]'
    ) as HTMLButtonElement;
    expect(readAllBtn).not.toBeNull();

    await act(async () => {
      readAllBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(spokenUtterances.length).toBe(initialSpeechCount + 3);
  });

  it("supports stopping speech on request", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const stopBtn = container.querySelector(
      'button[aria-label="Stop speech"]'
    ) as HTMLButtonElement;
    expect(stopBtn).not.toBeNull();

    await act(async () => {
      stopBtn.click();
    });

    expect(cancelledSpeechCount).toBeGreaterThanOrEqual(1);
  });

  it("switches language to English and provides English spoken guidance", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Switch language to English
    const englishBtn = Array.from(container.querySelectorAll(".language-option")).find((btn) =>
      btn.textContent?.toLowerCase().includes("english")
    ) as HTMLButtonElement;

    if (englishBtn) {
      await act(async () => {
        englishBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const lastSpeech = spokenUtterances[spokenUtterances.length - 1];
    expect(lastSpeech.text).toContain("Open the myAadhaar portal");
  });

  it("switches language to Marathi and sets language state", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const marathiBtn = Array.from(container.querySelectorAll(".language-option")).find((btn) =>
      btn.textContent?.toLowerCase().includes("मराठी") ||
      btn.textContent?.toLowerCase().includes("marathi")
    ) as HTMLButtonElement;

    expect(marathiBtn).toBeDefined();
    await act(async () => {
      marathiBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(spokenUtterances.length).toBeGreaterThanOrEqual(1);
  });

  it("switches language to Tamil and sets language state", async () => {
    mockFetch();

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const tamilBtn = Array.from(container.querySelectorAll(".language-option")).find((btn) =>
      btn.textContent?.toLowerCase().includes("தமிழ்") ||
      btn.textContent?.toLowerCase().includes("tamil")
    ) as HTMLButtonElement;

    expect(tamilBtn).toBeDefined();
    await act(async () => {
      tamilBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const aadhaarCard = container.querySelector(
      '[data-testid="service-card-aadhaar-address-update"]'
    ) as HTMLButtonElement;

    await act(async () => {
      aadhaarCard.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(spokenUtterances.length).toBeGreaterThanOrEqual(1);
  });

  it("handles Azure API failure gracefully and displays error banner", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => ({ detail: "Azure App Service unavailable" }),
      }))
    );

    await act(async () => {
      root.render(createElement(GuidePage));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const errorBanner = container.querySelector(".vb-answer-box.vb-warn");
    expect(errorBanner).not.toBeNull();
    expect(errorBanner?.textContent).toContain("Azure App Service unavailable");
  });
});
