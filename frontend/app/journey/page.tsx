"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import { useSpeechInput } from "@/hooks/useSpeechInput";
import {
  geocodeDestination,
  fetchRoute,
  distanceMeters,
  remainingDistance,
  JourneyRoute,
  JourneyStep,
} from "@/lib/journey";
import { deliver } from "@/lib/deliver";
import { vibrate } from "@/lib/haptics";

/**
 * /journey — Guided Journey: PFVB guides the user from their current
 * location to a chosen destination until arrival.
 *
 * Flow: destination (voice/type) → geocode (Nominatim) → route with real
 * distances and maneuvers (OSRM/OpenStreetMap) → route summary spoken →
 * GPS tracking begins → each turn is announced (voice + vibration + flash
 * per the user's /modes preferences) with distance remaining → arrival is
 * celebrated and tracking stops.
 *
 * Progress logic: each GPS update finds the nearest upcoming maneuver point
 * and speaks only when the active step changes (or on arrival) — no nagging
 * every second.
 */

type Mode = "walking" | "driving";

interface Phase {
  state: "setup" | "summary" | "walking" | "arrived";
}

export default function JourneyPage() {
  const [language, setLanguage] = useState<"hindi" | "english">("english");
  const [destQuery, setDestQuery] = useState("");
  const [mode, setMode] = useState<Mode>("walking");
  const phase = useRef<Phase>({ state: "setup" });
  const [phaseLabel, setPhaseLabel] = useState<Phase["state"]>("setup");

  const [route, setRoute] = useState<JourneyRoute | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [activeStep, setActiveStep] = useState<number>(0);
  const [fixCount, setFixCount] = useState(0);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const lastSpokenStepRef = useRef<number>(-1);
  const routeRef = useRef<JourneyRoute | null>(null);
  const destRef = useRef<{ lat: number; lon: number; label: string } | null>(null);
  const lastAnnounceRef = useRef(0);

  const { transcript, listening, supported, start, stop } = useSpeechInput(
    language === "hindi" ? "hi-IN" : "en-IN"
  );

  useEffect(() => {
    if (transcript) setDestQuery(transcript);
  }, [transcript]);

  useEffect(() => () => stopTracking(), []);

  function stopTracking() {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }

  const announce = useCallback((text: string, kind: "info" | "warning" | "critical") => {
    deliver({ title: text, speakText: text, kind, forceVoice: true });
  }, []);

  const startTracking = useCallback(
    (r: JourneyRoute) => {
      phase.current = { state: "walking" };
      setPhaseLabel("walking");
      lastSpokenStepRef.current = -1;
      const hindi = language === "hindi";

      if (!navigator.geolocation) {
        setGpsError(hindi ? "GPS उपलब्ध नहीं है।" : "GPS is not available on this device.");
        return;
      }
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          setFixCount((n) => n + 1);
          const rNow = routeRef.current;
          const dest = destRef.current;
          if (!rNow || !dest) return;

          const distToDest = distanceMeters(me, dest);

          // Nearest upcoming maneuver point (start of each step).
          let nearest = 0;
          let best = Infinity;
          for (let i = 0; i < rNow.steps.length; i++) {
            const d = distanceMeters(me, {
              lat: rNow.steps[i].lat,
              lon: rNow.steps[i].lon,
            });
            if (d < best) {
              best = d;
              nearest = i;
            }
          }
          const remaining = distanceMeters(me, dest) || remainingDistance(rNow, nearest);
          setRemaining(Math.round(remaining));
          setActiveStep(nearest);

          // Arrival: within 25 m of the destination.
          if (distToDest <= 25 && phase.current.state !== "arrived") {
            phase.current = { state: "arrived" };
            setPhaseLabel("arrived");
            stopTracking();
            vibrate("confirm");
            announce(
              hindi
                ? "मंज़िल पहुंच गए! बहुत बढ़िया।"
                : "You have reached your destination. Well done!",
              "info"
            );
            return;
          }

          // Announce when the active step changes (with a 15s cool-down).
          const now = Date.now();
          if (
            nearest !== lastSpokenStepRef.current &&
            now - lastAnnounceRef.current > 15000
          ) {
            lastSpokenStepRef.current = nearest;
            lastAnnounceRef.current = now;
            const step = rNow.steps[nearest];
            vibrate(step.maneuver === "arrive" ? "confirm" : "menuTick");
            announce(
              `${step.instruction} ${
                hindi
                  ? `फिर ${Math.round(remaining / 10) * 10} मीटर बाकी।`
                  : `Then ${Math.round(remaining / 10) * 10} metres to go.`
              }`,
              step.maneuver === "arrive" ? "info" : "warning"
            );
          }
        },
        () => {
          setGpsError(
            hindi
              ? "GPS सिग्नल नहीं मिल रहा। बाहर या खुली जगह में आज़माएं।"
              : "No GPS fix yet — try outdoors or near a window."
          );
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
      );
    },
    [announce, language]
  );

  const plan = useCallback(async () => {
    const q = destQuery.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    setRoute(null);
    const hindi = language === "hindi";
    try {
      // 1. My location
      announce(
        hindi ? "आपकी लोकेशन ले रहा हूँ…" : "Getting your location…",
        "info"
      );
      const me = await new Promise<{ lat: number; lon: number }>((resolve, reject) => {
        if (!navigator.geolocation) {
          reject(new Error(hindi ? "GPS नहीं है।" : "GPS not available."));
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
          () => reject(new Error(hindi ? "लोकेशन की अनुमति दें।" : "Allow location permission.")),
          { enableHighAccuracy: true, timeout: 12000 }
        );
      });

      // 2. Geocode destination
      announce(hindi ? "मंज़िल खोज रहा हूँ…" : "Finding your destination…", "info");
      const dest = await geocodeDestination(q);
      destRef.current = dest;

      // 3. Route
      announce(hindi ? "रास्ता तैयार कर रहा हूँ…" : "Planning the route…", "info");
      const r = await fetchRoute(mode, me, dest, hindi);
      routeRef.current = r;
      setRoute(r);
      phase.current = { state: "summary" };
      setPhaseLabel("summary");

      // 4. Summary + first instruction spoken
      const km = (r.distance / 1000).toFixed(1);
      const mins = Math.max(1, Math.round(r.duration / 60));
      const summary = hindi
        ? `${dest.label} तक रास्ता: ${km} किलोमीटर, लगभग ${mins} मिनट। पहला कदम: ${r.steps[0].instruction}`
        : `Route to ${dest.label}: ${km} kilometres, about ${mins} minutes. First: ${r.steps[0].instruction}`;
      vibrate("confirm");
      announce(summary, "info");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [destQuery, mode, language, announce]);

  const beginWalking = useCallback(() => {
    if (!route) return;
    vibrate("confirm");
    announce(
      language === "hindi"
        ? "मार्गदर्शन शुरू। मैं हर मोड़ पर बोलूंगा।"
        : "Guided journey started. I will speak at every turn.",
      "info"
    );
    startTracking(route);
  }, [route, startTracking, announce, language]);

  const cancel = useCallback(() => {
    stopTracking();
    phase.current = { state: "setup" };
    setPhaseLabel("setup");
    setRoute(null);
    setRemaining(null);
    announce(
      language === "hindi" ? "मार्गदर्शन बंद कर दिया।" : "Guidance stopped.",
      "info"
    );
  }, [announce, language]);

  const fmtTotal = (m: number) =>
    m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;

  return (
    <main>
      <header className="navigate-header">
        <Link href="/" className="back-link" aria-label="Go back to home page">
          ← Home
        </Link>
        <h1 className="navigate-title">Guided journey</h1>
        <span className={`status-pill ${phaseLabel === "walking" ? "pill-live" : "pill-paused"}`} role="status">
          <span className="pill-dot" aria-hidden="true" />
          {phaseLabel === "walking" ? "Guiding" : phaseLabel === "arrived" ? "Arrived" : phaseLabel === "summary" ? "Ready" : "Setup"}
        </span>
      </header>

      <div className="vb-panel">
        <p className="vb-hint">
          PFVB plans the route from your location, tells you the distance and
          time, then <strong>guides you turn by turn until you arrive</strong> —
          every instruction spoken, vibrated, and flashed according to your{" "}
          <Link href="/modes">mode</Link>. Routes and distances: OSRM /
          OpenStreetMap (free, key-less). Public-transport itineraries are not
          supported here — use <Link href="/travel">Navigate with Maps</Link>{" "}
          for that.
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

        {phaseLabel === "setup" && (
          <>
            <div className="setting-col">
              <label htmlFor="jdest">Where should I guide you?</label>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  id="jdest"
                  className="sos-input"
                  style={{ flex: 1 }}
                  value={destQuery}
                  onChange={(e) => setDestQuery(e.target.value)}
                  placeholder="e.g. Mangalore railway station"
                  maxLength={120}
                />
                <button
                  type="button"
                  className={`btn-secondary ${listening ? "ctl-active" : ""}`}
                  disabled={!supported}
                  onClick={() => (listening ? stop() : start())}
                  aria-label="Speak the destination"
                >
                  {listening ? "●" : "🎙"}
                </button>
              </div>
            </div>

            <div className="setting-row" role="group" aria-label="Travel mode">
              <button
                type="button"
                className={`segment ${mode === "walking" ? "segment-on" : ""}`}
                onClick={() => setMode("walking")}
                aria-pressed={mode === "walking"}
              >
                🚶 Walking
              </button>
              <button
                type="button"
                className={`segment ${mode === "driving" ? "segment-on" : ""}`}
                onClick={() => setMode("driving")}
                aria-pressed={mode === "driving"}
              >
                🚗 Vehicle
              </button>
            </div>

            <button
              type="button"
              className="btn-primary"
              style={{ width: "100%", minHeight: 64 }}
              onClick={plan}
              disabled={busy || !destQuery.trim()}
            >
              {busy ? "Planning…" : "🧭 Plan my journey"}
            </button>
          </>
        )}

        {error && <div className="vb-answer-box vb-warn" role="alert">{error}</div>}

        {route && phaseLabel !== "setup" && (
          <>
            <div className="journey-summary" aria-live="polite">
              <p className="journey-km">
                {remaining !== null ? fmtTotal(remaining) : fmtTotal(route.distance)}
                <span className="journey-km-label">
                  {remaining !== null ? " remaining" : " total"}
                </span>
              </p>
              <div className="sound-meter" aria-hidden="true">
                <div
                  className="sound-meter-fill"
                  style={{
                    width: `${Math.max(
                      3,
                      100 - ((remaining ?? route.distance) / route.distance) * 100
                    )}%`,
                  }}
                />
              </div>
              {gpsError && <p className="vb-hint" role="alert">{gpsError}</p>}
              {fixCount > 0 && (
                <p className="vb-hint">
                  GPS updates received: {fixCount}
                </p>
              )}
            </div>

            {phaseLabel === "summary" && (
              <button
                type="button"
                className="btn-primary"
                style={{ width: "100%", minHeight: 72, fontSize: "1.2rem" }}
                onClick={beginWalking}
              >
                ▶ Start guided journey
              </button>
            )}

            {phaseLabel === "arrived" ? (
              <div className="vb-answer-box" aria-live="assertive">
                <strong>
                  {language === "hindi" ? "मंज़िल पहुंच गए! 🎉" : "You have arrived! 🎉"}
                </strong>
                <div className="guide-step-actions">
                  <button type="button" className="btn-primary" onClick={cancel}>
                    Plan another journey
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-secondary" onClick={cancel} style={{ width: "100%" }}>
                ✕ Stop guidance
              </button>
            )}

            <h3 className="guide-service-title">All turns</h3>
            <ol className="guide-steps" aria-label="Route steps">
              {route.steps.map((step: JourneyStep, i: number) => (
                <li
                  key={i}
                  className={`guide-step ${
                    phaseLabel === "walking" && i === activeStep ? "guide-step-current" : ""
                  } ${i < activeStep ? "guide-step-done" : ""}`}
                >
                  <span className="guide-step-number" aria-hidden="true">
                    {step.maneuver === "arrive" ? "📍" : i < activeStep ? "✓" : i + 1}
                  </span>
                  <div>
                    <p style={{ margin: 0, fontWeight: i === activeStep ? 700 : 400 }}>
                      {step.instruction}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </main>
  );
}
