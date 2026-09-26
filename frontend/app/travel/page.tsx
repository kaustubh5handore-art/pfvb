"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import { useSpeechInput } from "@/hooks/useSpeechInput";
import { deliver } from "@/lib/deliver";
import { vibrate } from "@/lib/haptics";

/**
 * /travel — Accessible navigation with Google Maps.
 *
 * HONEST SCOPE: turn-by-turn navigation is Google's own strength (it speaks
 * directions in every Indian language, with wheelchair-accessible route
 * options) — PFVB does not rebuild it. What PFVB adds for a blind user:
 * voice destination entry ("Where do you want to go?"), one-tap deep links
 * that open Google Maps walking/driving/transit directions or place
 * searches, all spoken and vibrated.
 */

type TravelMode = "walking" | "driving" | "transit";

const QUICK_PLACES = [
  { label: "💊 Pharmacy", query: "pharmacy near me" },
  { label: "🏧 ATM", query: "ATM near me" },
  { label: "🚉 Railway station", query: "railway station near me" },
  { label: "🚏 Bus stop", query: "bus stop near me" },
  { label: "🏥 Hospital", query: "hospital near me" },
  { label: "🚻 Accessible toilet", query: "accessible toilet near me" },
];

export default function TravelPage() {
  const [language, setLanguage] = useState<"hindi" | "english">("english");
  const [destination, setDestination] = useState("");
  const [mode, setMode] = useState<TravelMode>("walking");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  const lastActionRef = useRef<number>(0);

  const { transcript, listening, supported, start, stop } = useSpeechInput(
    language === "hindi" ? "hi-IN" : "en-IN"
  );

  // Voice fills the destination field.
  useEffect(() => {
    if (transcript) setDestination(transcript);
  }, [transcript]);

  const say = useCallback(
    (text: string) => {
      // deliver() speaks (forceVoice) + vibrates; unlockSpeech is no longer
      // needed here since deliver drives its own speechSynthesis call.
      deliver({ title: text, speakText: text, forceVoice: true });
      vibrate("confirm");
    },
    []
  );

  const useMyLocation = useCallback(() => {
    setLocError(null);
    if (!navigator.geolocation) {
      setLocError("Location not available on this device.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        say(language === "hindi" ? "आपकी लोकेशन मिल गई।" : "Got your location.");
      },
      () => setLocError("Could not get location — allow location permission."),
      { timeout: 10000 }
    );
  }, [language, say]);

  const openDirections = useCallback(() => {
    const dest = destination.trim();
    if (!dest) return;
    // Throttle double-taps.
    if (Date.now() - lastActionRef.current < 800) return;
    lastActionRef.current = Date.now();
    const origin = coords ? `&origin=${coords.lat},${coords.lng}` : "";
    const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}${origin}&travelmode=${mode}&dir_action=navigate`;
    say(
      language === "hindi"
        ? `खोल रहा हूँ ${mode === "walking" ? "पैदल" : mode === "driving" ? "गाड़ी" : "सार्वजनिक"} रास्ता: ${dest}. गूगल मैप्स आपको बोलकर रास्ता दिखाएगा।`
        : `Opening ${mode} directions to ${dest}. Google Maps will speak the route.`
    );
    window.open(url, "_blank", "noopener");
  }, [destination, coords, mode, language, say]);

  const openSearch = useCallback(
    (query: string) => {
      if (Date.now() - lastActionRef.current < 800) return;
      lastActionRef.current = Date.now();
      say(language === "hindi" ? `खोज रहा हूँ: ${query}` : `Searching: ${query}`);
      window.open(
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`,
        "_blank",
        "noopener"
      );
    },
    [language, say]
  );

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Navigate with Maps</h1>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          Say or type where you want to go — PFVB opens Google Maps with
          directions already set. Google Maps then <strong>speaks each
          turn</strong> in your language (enable its voice navigation once),
          and offers wheelchair-friendly routes in many cities. PFVB handles
          the hard part: telling it where to go without typing.
        </p>

        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
          <button
            type="button"
            className={`segment ${language === "hindi" ? "segment-on" : ""}`}
            onClick={() => setLanguage("hindi")}
          >
            हिन्दी
          </button>
          <button
            type="button"
            className={`segment ${language === "english" ? "segment-on" : ""}`}
            onClick={() => setLanguage("english")}
          >
            English
          </button>
        </div>

        <div className="setting-col">
          <label htmlFor="dest">Where do you want to go?</label>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <input
              id="dest"
              className="sos-input"
              style={{ flex: 1 }}
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="e.g. City railway station"
              maxLength={120}
            />
            <button
              type="button"
              className={`btn-secondary ${listening ? "ctl-active" : ""}`}
              disabled={!supported}
              onClick={() => {
                listening ? stop() : start();
              }}
              aria-label="Speak the destination"
            >
              {listening ? "●" : "🎙"}
            </button>
          </div>
          {!supported && (
            <p className="setting-hint">Voice input needs Chrome or Edge — typing works everywhere.</p>
          )}
        </div>

        <div className="setting-row" role="group" aria-label="Travel mode">
          {(
            [
              ["walking", "🚶 Walking"],
              ["driving", "🚗 Vehicle"],
              ["transit", "🚌 Public transport"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`segment ${mode === value ? "segment-on" : ""}`}
              onClick={() => setMode(value)}
              aria-pressed={mode === value}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn-primary"
          style={{ width: "100%", minHeight: 64 }}
          onClick={openDirections}
          disabled={!destination.trim()}
        >
          🧭 Start directions
        </button>

        <div className="guide-step-actions">
          <Link
            href="/journey"
            className="btn-secondary"
            style={{ width: "100%", textDecoration: "none", justifyContent: "center" }}
            onClick={() => vibrate("confirm")}
          >
            🗣 Guided turn-by-turn — PFVB walks you there (beta)
          </Link>
        </div>

        <div className="guide-step-actions">
          <button type="button" className="btn-secondary" onClick={useMyLocation}>
            📍 Use my location as start point
          </button>
          {coords && (
            <span className="vb-hint">
              {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
            </span>
          )}
          {locError && <span className="vb-hint">{locError}</span>}
        </div>

        <h3 className="guide-service-title">Nearby essentials — one tap</h3>
        <div className="guide-step-actions">
          {QUICK_PLACES.map((q) => (
            <button key={q.query} type="button" className="btn-secondary" onClick={() => openSearch(q.query)}>
              {q.label}
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
