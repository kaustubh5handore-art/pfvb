"use client";

import { useEffect, useRef, useState } from "react";
import { BwIcon } from "@/components/icons/BwIcon";

const RECOVERY_DURATION_MS = 4000;

export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const update = () => {
      const isOffline = !navigator.onLine;
      setOffline((was) => {
        if (!isOffline && was) {
          setShowRecovery(true);
          if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
          recoveryTimerRef.current = setTimeout(
            () => setShowRecovery(false),
            RECOVERY_DURATION_MS,
          );
        }
        return isOffline;
      });
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    };
  }, []);

  if (!offline && !showRecovery) return null;

  return (
    <div
      className="offline-banner"
      role="status"
      aria-live="polite"
    >
      <span aria-hidden="true">{offline ? <BwIcon name="hazard" size={16} /> : <BwIcon name="check" size={16} />}</span>
      <span className="offline-banner-text">
        {offline
          ? "You appear to be offline. On-device tools (captions, sound alerts, SOS, reminders) still work — AI answers and saving need the internet."
          : "Your device is back online."}
      </span>
    </div>
  );
}
