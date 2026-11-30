"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import { useSettings } from "@/lib/settings";

/**
 * /sos — one-tap emergency help for users with any disability.
 *
 * Safety design (deliberate): nothing is sent automatically. Pressing SOS
 * opens a full-screen panel with the user's own saved emergency contacts as
 * huge call/SMS buttons, plus their current location as a shareable map
 * link. Every action — calling, texting, sharing location — is an explicit
 * tap by the user. Contacts live only in this browser's localStorage.
 */

const CONTACTS_KEY = "pfvb_sos_contacts";
const MAX_CONTACTS = 5;

interface Contact {
  name: string;
  phone: string;
}

export default function SosPage() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  const [settings] = useSettings();

  useEffect(() => {
    try {
      setContacts(JSON.parse(window.localStorage.getItem(CONTACTS_KEY) ?? "[]"));
    } catch {
      setContacts([]);
    }
  }, []);

  const persist = useCallback((next: Contact[]) => {
    setContacts(next);
    window.localStorage.setItem(CONTACTS_KEY, JSON.stringify(next));
  }, []);

  const addContact = useCallback(() => {
    const trimmedName = name.trim();
    const trimmedPhone = phone.replace(/[^\d+]/g, "");
    if (!trimmedName || trimmedPhone.length < 5 || contacts.length >= MAX_CONTACTS) return;
    persist([...contacts, { name: trimmedName, phone: trimmedPhone }]);
    setName("");
    setPhone("");
  }, [contacts, name, phone, persist]);

  const removeContact = useCallback(
    (phone: string) => persist(contacts.filter((c) => c.phone !== phone)),
    [contacts, persist]
  );

  const shareLocation = useCallback(() => {
    setLocError(null);
    if (!navigator.geolocation) {
      setLocError("Location is not available on this device.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => setLocError("Could not get your location. Check location permission.")
    );
  }, []);

  const mapsLink = location
    ? `https://maps.google.com/?q=${location.lat},${location.lng}`
    : null;
  const locationLine = location
    ? `My location: https://maps.google.com/?q=${location.lat},${location.lng}`
    : "My location: (not captured yet)";

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Emergency help (SOS)</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          One big button that opens your emergency contacts as huge call and
          message buttons, with your location ready to share. Nothing is sent
          automatically — you choose who to contact. Save your trusted people
          below first; they stay in this browser only.
        </p>

        {!open ? (
          <>
            <button
              type="button"
              className={`sos-button ${armed ? "sos-armed" : ""}`}
              onClick={() => {
                // Confirmation mode (Accessibility Center): the giant button
                // is armed first, then pressed again — no accidental
                // activations for users with tremor or accidental touches.
                if (settings.confirmMode && !armed) {
                  setArmed(true);
                  return;
                }
                setArmed(false);
                setOpen(true);
                shareLocation();
              }}
              aria-label={
                armed
                  ? "Press again to open the emergency help panel"
                  : "Open emergency help panel"
              }
            >
              SOS
            </button>
            {armed && (
              <span className="sos-armed-note" role="alert">
                Press SOS again to open your emergency contacts.
              </span>
            )}
          </>
        ) : (
          <div className="sos-panel" role="alertdialog" aria-label="Emergency contacts">
            <p className="sos-title">Tap a person to call or message them</p>
            {location && (
              <p className="vb-hint">
                <BwIcon name="pin" size={14} style={{ marginRight: 4 }} /> Location ready to share:{" "}
                <a href={mapsLink ?? "#"} target="_blank" rel="noreferrer">
                  open map link
                </a>
              </p>
            )}
            {locError && <p className="vb-hint">{locError}</p>}

            {contacts.length === 0 && (
              <p className="vb-hint">
                No contacts saved yet — add trusted people below.
              </p>
            )}

            {contacts.map((c) => (
              <div key={c.phone} className="sos-contact-row">
                <a className="sos-contact-btn sos-call" href={`tel:${c.phone}`}>
                  <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> Call {c.name}
                </a>
                <a
                  className="sos-contact-btn sos-sms"
                  href={`sms:${c.phone}?body=${encodeURIComponent(
                    `EMERGENCY — I need help. ${locationLine}`
                  )}`}
                >
                  <BwIcon name="message" size={16} style={{ marginRight: 6 }} /> SMS
                </a>
                <button
                  type="button"
                  className="sos-remove"
                  onClick={() => removeContact(c.phone)}
                  aria-label={`Remove ${c.name}`}
                >
                  ✕
                </button>
              </div>
            ))}

            {/* National emergency numbers — always visible, no setup needed */}
            <div className="sos-contact-row">
              <a className="sos-contact-btn sos-call" href="tel:112">
                <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> 112 (National Emergency)
              </a>
            </div>
            <div className="sos-contact-row">
              <a className="sos-contact-btn sos-call" href="tel:100">
                <BwIcon name="phone" size={16} style={{ marginRight: 6 }} /> 100 (Police)
              </a>
            </div>

            <button
              type="button"
              className="btn-secondary"
              onClick={() => setOpen(false)}
            >
              ✕ Close panel
            </button>
          </div>
        )}

        <div className="setting-col" style={{ marginTop: "1.5rem" }}>
          <h3>Add an emergency contact</h3>
          <label htmlFor="sos-name">Name</label>
          <input
            id="sos-name"
            className="sos-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Amma"
            maxLength={40}
          />
          <label htmlFor="sos-phone">Phone number</label>
          <input
            id="sos-phone"
            className="sos-input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. +919876543210"
            inputMode="tel"
            maxLength={16}
          />
          <button
            type="button"
            className="btn-secondary"
            onClick={addContact}
            disabled={contacts.length >= MAX_CONTACTS}
          >
            + Save contact {contacts.length >= MAX_CONTACTS ? "(max 5)" : ""}
          </button>
          <p className="setting-hint">
            Saved in this browser only (localStorage) — never uploaded anywhere.
          </p>
        </div>
      </div>
    </main>
  );
}
