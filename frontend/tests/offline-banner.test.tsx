/**
 * OfflineBanner tests — network status detection, recovery announcement,
 * auto-dismiss, and listener cleanup.
 *
 * Uses react-dom/client directly (the project's existing pattern — no
 * @testing-library/react dependency).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";

import OfflineBanner from "@/components/OfflineBanner";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("OfflineBanner", () => {
  let root: Root;
  let container: HTMLDivElement;
  let dom: JSDOM;
  let originalOnLine: boolean;

  beforeEach(() => {
    dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
      url: "http://localhost/",
    });
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;
    globalThis.navigator = dom.window.navigator;
    originalOnLine = navigator.onLine;
    vi.useFakeTimers();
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
    vi.useRealTimers();
  });

  function setOnline(value: boolean) {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value,
    });
  }

  function fireEvent(type: "online" | "offline") {
    act(() => {
      window.dispatchEvent(new dom.window.Event(type));
    });
  }

  function renderBanner() {
    act(() => {
      root.render(createElement(OfflineBanner));
    });
  }

  it("renders nothing when initially online", () => {
    setOnline(true);
    renderBanner();
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("shows offline message when initially offline", () => {
    setOnline(false);
    renderBanner();
    const banner = container.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toMatch(/offline/i);
    expect(banner!.textContent).toMatch(/on-device tools/i);
  });

  it("shows offline message when offline event fires", () => {
    setOnline(true);
    renderBanner();
    act(() => {
      setOnline(false);
    });
    fireEvent("offline");
    const banner = container.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toMatch(/offline/i);
  });

  it("announces recovery when coming back online", () => {
    setOnline(false);
    renderBanner();
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /offline/i,
    );

    act(() => {
      setOnline(true);
    });
    fireEvent("online");

    const banner = container.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toMatch(/back online/i);
  });

  it("auto-dismisses recovery message after timeout", () => {
    setOnline(false);
    renderBanner();

    act(() => {
      setOnline(true);
    });
    fireEvent("online");
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /back online/i,
    );

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("cleans up event listeners on unmount", () => {
    setOnline(true);
    const removeSpy = vi.spyOn(window, "removeEventListener");
    renderBanner();
    act(() => root.unmount());
    expect(removeSpy).toHaveBeenCalledWith("online", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("offline", expect.any(Function));
  });

  it("does not create stale recovery timers on repeated events", () => {
    setOnline(false);
    renderBanner();

    act(() => {
      setOnline(true);
    });
    fireEvent("online");
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /back online/i,
    );

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    act(() => {
      setOnline(false);
    });
    fireEvent("offline");
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /offline/i,
    );

    act(() => {
      setOnline(true);
    });
    fireEvent("online");
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /back online/i,
    );

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("clears the pending recovery timer on unmount", () => {
    setOnline(false);
    renderBanner();

    act(() => {
      setOnline(true);
    });
    fireEvent("online");
    expect(container.querySelector('[role="status"]')!.textContent).toMatch(
      /back online/i,
    );
    // The 4s auto-dismiss timer is now pending.
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => root.unmount());
    // Unmount must cancel it — no callback may fire after teardown.
    expect(vi.getTimerCount()).toBe(0);
  });
});
