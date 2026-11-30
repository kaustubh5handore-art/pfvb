"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import { vibrate } from "@/lib/haptics";

/**
 * /lost — Lost phone help.
 *
 * Two parts:
 * 1. "Find my phone NOW" — deep links to Google Find My Device / Apple
 *    Find My (they ring the phone even on silent, show its location).
 * 2. "If someone finds my phone" — the owner saves their name + contact;
 *    PFVB then shows a gentle banner on EVERY page of this device with a
 *    tap-to-call button, so an honest finder can return it. Stored only in
 *    this browser's localStorage.
 */

const OWNER_KEY = "pfvb_owner_info";

interface OwnerInfo {
  name: string;
  phone: string;
}

function loadOwner(): OwnerInfo | null {
  try {
    const raw = window.localStorage.getItem(OWNER_KEY);
    return raw ? (JSON.parse(raw) as OwnerInfo) : null;
  } catch {
    return null;
  }
}

export default function LostPage() {
  const [owner, setOwner] = useState<OwnerInfo | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const o = loadOwner();
    setOwner(o);
    if (o) {
      setName(o.name);
      setPhone(o.phone);
    }
  }, []);

  const save = useCallback(() => {
    const trimmedName = name.trim();
    const trimmedPhone = phone.replace(/[^\d+]/g, "");
    if (!trimmedName || trimmedPhone.length < 5) return;
    const info = { name: trimmedName, phone: trimmedPhone };
    window.localStorage.setItem(OWNER_KEY, JSON.stringify(info));
    setOwner(info);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 3000);
  }, [name, phone]);

  const clear = useCallback(() => {
    window.localStorage.removeItem(OWNER_KEY);
    setOwner(null);
  }, []);

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Lost phone</h1>
      </header>

      <div className="vb-panel">
        <h3 className="guide-service-title">Find my phone right now</h3>
        <p className="vb-hint">
          Open these official finders from any other device — they ring your
          phone at full volume even on silent, and show its location on a map.
        </p>
        <div className="guide-step-actions">
          <a
            className="btn-primary"
            href="https://www.google.com/android/find"
            target="_blank"
            rel="noreferrer"
            onClick={() => vibrate("confirm")}
          >
            <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> Android — Find My Device ↗
          </a>
          <a
            className="btn-secondary"
            href="https://www.icloud.com/find"
            target="_blank"
            rel="noreferrer"
            onClick={() => vibrate("confirm")}
          >
            <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> iPhone — Find My ↗
          </a>
        </div>
        <p className="vb-hint">
          Tip for blind users: Find My Device speaks the phone&apos;s location and
          can make it ring loudly — ask Google Assistant &quot;find my phone&quot; on
          any signed-in device too.
        </p>

        <h3 className="guide-service-title">If someone finds my phone</h3>
        <p className="vb-hint">
          Save your name and a contact number. PFVB will then show a banner on
          every page of this phone — <em>&quot;This phone belongs to … — tap to
          call&quot;</em> — so an honest finder can return it. Saved in this
          browser only.
        </p>

        <div className="setting-col">
          <label htmlFor="lost-name">Your name</label>
          <input
            id="lost-name"
            className="sos-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Kaustubh"
            maxLength={40}
          />
          <label htmlFor="lost-phone">Contact number (yours or family&apos;s)</label>
          <input
            id="lost-phone"
            className="sos-input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. +919876543210"
            inputMode="tel"
            maxLength={16}
          />
          <div className="guide-step-actions">
            <button type="button" className="btn-primary" onClick={save}>
              {owner ? "Update owner info" : "Save owner info"}
            </button>
            {owner && (
              <button type="button" className="btn-secondary" onClick={clear}>
                Remove banner
              </button>
            )}
          </div>
          {saved && (
            <p className="vb-hint" role="status">
              <BwIcon name="check" size={16} style={{ marginRight: 6 }} /> Saved — the &quot;if found&quot; banner now shows on every PFVB page of
              this device.
            </p>
          )}
          {owner && !saved && (
            <p className="vb-hint" role="status">
              Banner active: &quot;This phone belongs to {owner.name}&quot;.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
