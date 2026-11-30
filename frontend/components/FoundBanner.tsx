"use client";

import { useEffect, useState } from "react";
import { BwIcon } from "@/components/icons/BwIcon";

/**
 * FoundBanner — shown on every PFVB page when the device owner has saved
 * their contact on the Lost Phone page (/lost). Lets an honest finder call
 * the owner. Dismissible per browser tab session.
 */

const OWNER_KEY = "pfvb_owner_info";
const DISMISS_KEY = "pfvb_found_banner_dismissed";

interface OwnerInfo {
  name: string;
  phone: string;
}

export default function FoundBanner() {
  const [owner, setOwner] = useState<OwnerInfo | null>(null);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_KEY) === "1") return;
      const raw = window.localStorage.getItem(OWNER_KEY);
      if (raw) setOwner(JSON.parse(raw) as OwnerInfo);
    } catch {
      /* ignore */
    }
  }, []);

  if (!owner) return null;

  return (
    <div className="found-banner" role="region" aria-label="Found phone information">
      <span className="found-banner-text">
        <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> This phone belongs to <strong>{owner.name}</strong>. Please help
        return it —
      </span>
      <a className="found-banner-call" href={`tel:${owner.phone}`}>
        <BwIcon name="phone" size={14} style={{ marginRight: 6 }} /> Tap to call
      </a>
      <button
        type="button"
        className="found-banner-close"
        aria-label="Dismiss"
        onClick={() => {
          window.sessionStorage.setItem(DISMISS_KEY, "1");
          setOwner(null);
        }}
      >
        ✕
      </button>
    </div>
  );
}
