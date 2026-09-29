"use client";

import { useEffect, useState } from "react";

/**
 * Offline indication — uses the browser's online/offline heuristic only
 * (no fake connectivity checks). When the device reports offline, tell
 * the user plainly what will and won't work: on-device tools (captions,
 * sound alerts, SOS dialer, reminders) keep working; AI and saved data
 * need the connection back.
 */
export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      className="offline-banner"
      role="status"
      aria-live="polite"
    >
      <span aria-hidden="true">📴</span>
      <span className="offline-banner-text">
        You appear to be offline. On-device tools (captions, sound alerts,
        SOS, reminders) still work — AI answers and saving need the
        internet.
      </span>
    </div>
  );
}
