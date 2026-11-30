import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pushSpy = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import AccessPage from "@/app/access/page";
import { useSpeechInput } from "@/hooks/useSpeechInput";

// --- jsdom/React act environment -------------------------------------------
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSpeechRecognition {
  lang = "";
  interimResults = false;
  maxAlternatives = 1;
  start = vi.fn();
  stop = vi.fn();
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
}

describe("/access Hydration Contract & Stability", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
    window.localStorage.clear();
    window.sessionStorage.clear();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it("1. SSR output does not render the false STT warning banner", () => {
    const html = renderToString(<AccessPage />);
    expect(html).not.toContain("Voice input needs Chrome or Edge");
  });

  it("2. SSR output renders clean un-enrolled default and disabled assistant button", () => {
    const html = renderToString(<AccessPage />);
    expect(html).toContain("Enroll my face (once)");
    expect(html).not.toContain("Remove owner");
    expect(html).not.toContain("Verify my face to unlock voice");
    expect(html).toContain("Verify your face above to enable voice control.");
    expect(html).toContain("Start assistant");
  });

  it("3. Client mount with no enrolled owner retains enroll button and no remove button", () => {
    container = document.body.appendChild(document.createElement("div"));
    act(() => {
      root = createRoot(container!);
      root.render(<AccessPage />);
    });

    const text = container!.textContent ?? "";
    expect(text).toContain("Enroll my face (once)");
    expect(text).not.toContain("Remove owner");
    expect(text).toContain("Verify your face above to enable voice control.");
  });

  it("4. Client mount with enrolled owner safely transitions to verify and remove buttons", () => {
    window.localStorage.setItem("pfvb_owner_face", "data:image/jpeg;base64,fake-enrollment");

    container = document.body.appendChild(document.createElement("div"));
    act(() => {
      root = createRoot(container!);
      root.render(<AccessPage />);
    });

    const text = container!.textContent ?? "";
    expect(text).toContain("Verify my face to unlock voice");
    expect(text).toContain("Remove owner");
    expect(text).not.toContain("Enroll my face (once)");
  });

  it("5. Client mount with active verified session shows verified status", () => {
    window.localStorage.setItem("pfvb_owner_face", "data:image/jpeg;base64,fake-enrollment");
    window.sessionStorage.setItem("pfvb_owner_verified_at", String(Date.now()));

    container = document.body.appendChild(document.createElement("div"));
    act(() => {
      root = createRoot(container!);
      root.render(<AccessPage />);
    });

    const text = container!.textContent ?? "";
    expect(text).toContain("Owner verified this session.");
    expect(text).toContain("Remove owner");
    expect(text).not.toContain("Verify your face above to enable voice control.");
  });

  it("6. Removing owner clears localStorage, sessionStorage, and locks state", () => {
    window.localStorage.setItem("pfvb_owner_face", "data:image/jpeg;base64,fake-enrollment");
    window.sessionStorage.setItem("pfvb_owner_verified_at", String(Date.now()));

    container = document.body.appendChild(document.createElement("div"));
    act(() => {
      root = createRoot(container!);
      root.render(<AccessPage />);
    });

    const removeBtn = Array.from(container!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Remove owner")
    );
    expect(removeBtn).toBeDefined();

    act(() => {
      removeBtn!.click();
    });

    expect(window.localStorage.getItem("pfvb_owner_face")).toBeNull();
    expect(window.sessionStorage.getItem("pfvb_owner_verified_at")).toBeNull();

    const text = container!.textContent ?? "";
    expect(text).toContain("Enroll my face (once)");
    expect(text).not.toContain("Remove owner");
    expect(text).toContain("Owner removed. Voice control is locked.");
  });

  it("7. useSpeechInput hook initializes supported=true for SSR, then detects accurately", () => {
    let hookResult: ReturnType<typeof useSpeechInput> | undefined;

    function TestComponent() {
      hookResult = useSpeechInput("en-IN");
      return <div>test</div>;
    }

    container = document.body.appendChild(document.createElement("div"));
    act(() => {
      root = createRoot(container!);
      root.render(<TestComponent />);
    });

    // In jsdom without FakeSpeechRecognition, effect sets supported to false
    expect(hookResult?.supported).toBe(false);

    // Now install FakeSpeechRecognition
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = FakeSpeechRecognition;

    act(() => {
      root?.unmount();
      container?.remove();
      container = document.body.appendChild(document.createElement("div"));
      root = createRoot(container!);
      root.render(<TestComponent />);
    });

    // In jsdom with webkitSpeechRecognition, effect sets supported to true
    expect(hookResult?.supported).toBe(true);
  });
});
