"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BwIcon } from "@/components/icons/BwIcon";

import LanguagePicker from "@/components/LanguagePicker";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { useVoiceCommands } from "@/hooks/useVoiceCommands";
import { recognitionLocale } from "@/lib/dora/i18n";
import {
  JOURNEY_HANDLER_KEYWORDS,
  clearActiveTask,
  setActiveTask,
  type ActiveTaskHandler,
  type TaskHandlerId,
} from "@/lib/dora/activeTask";
import { useSettings } from "@/lib/settings";
import {
  geocodeCandidates,
  fetchRoute,
  distanceMeters,
  remainingDistance,
  journeyStrings,
  journeyErrorMessage,
  parseSpokenIndex,
  evaluateReroute,
  type RerouteState,
  type GeoPoint,
  JourneyRoute,
  JourneyStep,
  GeocodeCandidate,
  JourneyLanguage,
} from "@/lib/journey";
import { deliver } from "@/lib/deliver";
import { vibrate } from "@/lib/haptics";

/**
 * /journey — Guided Journey: PFVB guides the user from their current
 * location to a chosen destination until arrival.
 *
 * Flow (Phase A): destination (voice/type) → geocode candidates (Nominatim,
 * limit=5) → ambiguous results are resolved BY THE USER (visible numbered
 * list + spoken numbered choices, tap or "number two"/"दोन"/"இரண்டு") →
 * location is requested ONLY after the destination is resolved → route with
 * real distances and maneuvers (OSRM/OpenStreetMap) → summary spoken → GPS
 * tracking begins → each turn announced (voice + vibration per /modes
 * preferences) with distance remaining → arrival announced, tracking stops.
 *
 * Language (Phase A): the page follows the CENTRALIZED primaryLanguage
 * (pathfinder_settings via useSettings) — no page-local two-language store.
 * Changing the picker updates the same store the whole app reads.
 *
 * Progress logic: each GPS update finds the nearest upcoming maneuver point
 * and speaks only when the active step changes (or on arrival) — no nagging
 * every second.
 */

type Mode = "walking" | "driving";

// Same wake words as the Navigate page (navigate/page.tsx) — one product
// wake-word language across PFVB. Devanagari variants included because the
// hi-IN/mr-IN recognizers often TRANSLITERATE "Pathfinder" (पाथफाइंडर) —
// cross-script fuzzy matching cannot catch those.
const WAKE_WORDS = [
  "pathfinder", "pfvb", "पीएफवीबी", "पी एफ वी बी",
  "पाथफाइंडर", "पथफाइंडर", "पाथफिंडर",
];

interface Phase {
  state: "setup" | "summary" | "walking" | "arrived";
}

export default function JourneyPage() {
  const router = useRouter();
  // Phase A P0-1: language follows the centralized settings store — the
  // SAME pathfinder_settings every PFVB surface reads. No page-local store.
  const [settings, update] = useSettings();
  const language: JourneyLanguage = settings.primaryLanguage;
  const t = journeyStrings[language];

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
  // Phase B: hands-free voice control needs the microphone — its permission
  // must be requested INSIDE the user's Start tap (Chrome blocks mic access
  // that starts without a user gesture). "denied" → honest visible message.
  const [micState, setMicState] = useState<"unknown" | "granted" | "denied">("unknown");
  // P0-2: destination disambiguation candidates (null = not in candidate phase).
  const [candidates, setCandidates] = useState<GeocodeCandidate[] | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const routeRef = useRef<JourneyRoute | null>(null);
  const remainingRef = useRef<number | null>(null);
  const activeStepRef = useRef<number>(0);
  const rerouteStateRef = useRef<RerouteState>({ offRouteCount: 0, lastRerouteAt: 0, attempts: 0 });
  const reroutingRef = useRef(false);
  const destRef = useRef<{ lat: number; lon: number; label: string } | null>(null);
  const lastSpokenStepRef = useRef<number>(-1);
  const lastAnnounceRef = useRef(0);

  const { transcript, listening, supported, start, stop } = useSpeechInput(
    recognitionLocale(language)
  );

  useEffect(() => () => stopTracking(), []);

  // Part G: a destination HINT extracted by Dora (deterministic) arrives as
  // ?dest= — it pre-fills the field only. The candidate/confirmation flow
  // below still runs, and nothing is invented when the hint is absent.
  useEffect(() => {
    try {
      const dest = new URLSearchParams(window.location.search).get("dest");
      if (dest) setDestQuery(dest);
    } catch {
      /* ignore */
    }
  }, []);

  function stopTracking() {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }

  const announce = useCallback(
    (text: string, kind: "info" | "warning" | "critical") => {
      // deliver() now speaks with the shared voice selector: correct
      // utterance.lang, matching installed voice, and the user's speechRate.
      deliver({ title: text, speakText: text, kind, forceVoice: true, language });
    },
    [language]
  );

  // Voice input is dual-purpose: during the candidate phase a spoken number
  // selects a candidate; otherwise it fills the destination query. An
  // invalid number never silently picks a destination — it re-asks.
  useEffect(() => {
    if (!transcript) return;
    if (candidates) {
      const index = parseSpokenIndex(transcript, candidates.length);
      if (index === null) {
        setError(t.pickAgain(candidates.length));
        announce(t.pickAgain(candidates.length), "warning");
      } else {
        void selectCandidate(index);
      }
      return;
    }
    setDestQuery(transcript);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcript]);

  const getCurrentLocation = useCallback(
    (): Promise<{ lat: number; lon: number }> =>
      new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
          reject(new Error(t.gpsUnavailable));
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
          () => reject(new Error(t.gpsPermission)),
          { enableHighAccuracy: true, timeout: 12000 }
        );
      }),
    [t]
  );

  /** C1: best-effort location for search bias — never blocks the flow. */
  const getBiasLocation = useCallback(async (): Promise<GeoPoint | null> => {
    if (!navigator.geolocation) return null;
    return new Promise((resolve) => {
      let settled = false;
      const done = (v: GeoPoint | null) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      try {
        navigator.geolocation.getCurrentPosition(
          (p) => done({ lat: p.coords.latitude, lon: p.coords.longitude }),
          () => done(null),
          { enableHighAccuracy: true, timeout: 4000, maximumAge: 60_000 }
        );
        window.setTimeout(() => done(null), 4500);
      } catch {
        done(null);
      }
    });
  }, []);

  /** Location → routing → spoken summary for an already-resolved destination. */
  const resolveRoute = useCallback(
    async (dest: GeocodeCandidate, existingFix?: GeoPoint) => {
      destRef.current = dest;
      remainingRef.current = null;
      setError(null);
      setBusy(true);
      try {
        let me = existingFix;
        if (me) {
          // Fresh fix already obtained for search bias — reuse it (one prompt).
        } else {
          announce(t.gettingLocation, "info");
          me = await getCurrentLocation();
        }

        announce(t.planningRoute, "info");
        const r = await fetchRoute(mode, me, dest, language);
        routeRef.current = r;
        setRoute(r);
        phase.current = { state: "summary" };
        setPhaseLabel("summary");

        const km = (r.distance / 1000).toFixed(1);
        const mins = Math.max(1, Math.round(r.duration / 60));
        // Confirmation of the chosen destination happens right here — the
        // summary names it before guidance can start.
        const summary = t.summary(dest.label, km, mins, r.steps[0].instruction);
        vibrate("confirm");
        announce(summary, "info");
      } catch (err) {
        setError(journeyErrorMessage(err, language));
      } finally {
        setBusy(false);
      }
    },
    [mode, language, t, announce, getCurrentLocation]
  );

  /** C2: off-route → re-plan from the current fix to the same destination. */
  const reroute = useCallback(
    async (me: GeoPoint) => {
      const dest = destRef.current;
      if (!dest || reroutingRef.current) return;
      reroutingRef.current = true;
      try {
        announce(t.rerouting, "warning");
        const r = await fetchRoute(mode, me, dest, language);
        routeRef.current = r;
        setRoute(r);
        lastSpokenStepRef.current = -1;
        announce(t.rerouted, "info");
      } catch (err) {
        announce(journeyErrorMessage(err, language), "warning");
        setError(journeyErrorMessage(err, language));
      } finally {
        reroutingRef.current = false;
      }
    },
    [mode, language, t, announce]
  );

  /** P0-2: user picked a candidate (tap or spoken number) — confirm + route. */
  const selectCandidate = useCallback(
    (index: number) => {
      const list = candidates;
      if (!list || index < 0 || index >= list.length) return;
      const chosen = list[index];
      setCandidates(null);
      vibrate("confirm");
      announce(t.selectedCandidate(index + 1, chosen.label), "info");
      void resolveRoute(chosen);
    },
    [candidates, t, announce, resolveRoute]
  );

  const cancelCandidates = useCallback(() => {
    setCandidates(null);
    announce(t.cancel, "info");
  }, [t, announce]);

  const plan = useCallback(async () => {
    const q = destQuery.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    setRoute(null);
    rerouteStateRef.current = { offRouteCount: 0, lastRerouteAt: 0, attempts: 0 };
    try {
      // 1. C1: best-effort location for search bias — requested inside this
      //    Plan tap; failure is silent and the search simply stays global.
      announce(t.findingDestination, "info");
      const bias = await getBiasLocation();
      const found = await geocodeCandidates(q, bias ?? undefined);

      // 2. Ambiguity is the user's decision, never a silent first result.
      if (found.length > 1) {
        setCandidates(found);
        const spoken =
          t.foundMultiple +
          " " +
          found
            .slice(0, 5)
            .map((c, i) => `${i + 1}. ${c.label}.`)
            .join(" ") +
          " " +
          t.choosePrompt(found.length);
        announce(spoken, "info");
        return;
      }

      // 3. Single clear result → continue normally (reuse the bias fix).
      await resolveRoute(found[0], bias ?? undefined);
    } catch (err) {
      setError(journeyErrorMessage(err, language));
    } finally {
      setBusy(false);
    }
  }, [destQuery, language, t, announce, resolveRoute, getBiasLocation]);

  const startTracking = useCallback(
    (r: JourneyRoute) => {
      phase.current = { state: "walking" };
      setPhaseLabel("walking");
      lastSpokenStepRef.current = -1;

      if (!navigator.geolocation) {
        setGpsError(t.gpsUnavailable);
        announce(t.gpsUnavailable, "warning");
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
          remainingRef.current = remaining;
          activeStepRef.current = nearest;
          setRemaining(remaining);

          // C2: off-route detection — 3 consecutive fixes 50m+ from the
          // nearest turn point → honest announce + re-plan (throttled, capped).
          const offBy = distanceMeters(me, {
            lat: rNow.steps[nearest].lat,
            lon: rNow.steps[nearest].lon,
          });
          const decision = evaluateReroute(rerouteStateRef.current, offBy, Date.now());
          rerouteStateRef.current = decision.next;
          if (decision.reroute && !reroutingRef.current) {
            void reroute(me);
            return;
          }

          if (distToDest <= 25 && phase.current.state !== "arrived") {
            phase.current = { state: "arrived" };
            setPhaseLabel("arrived");
            stopTracking();
            vibrate("confirm");
            announce(t.arrivedSpoken, "info");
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
              `${step.instruction} ${t.thenMetres(remaining)}`,
              step.maneuver === "arrive" ? "info" : "warning"
            );
          }
        },
        () => {
          setGpsError(t.gpsNoFix);
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
      );
    },
    [announce, t, reroute]
  );

  const beginWalking = useCallback(() => {
    const r = routeRef.current;
    if (!r) return;
    vibrate("confirm");
    announce(t.guidanceStarted, "info");
    startTracking(r);
    // Hands-free voice control: grab the microphone INSIDE this user tap so
    // Chrome grants it (a loop starting later without a gesture is silently
    // blocked). The stream is stopped immediately — SpeechRecognition does
    // its own audio; this tap only secures the permission.
    navigator.mediaDevices
      ?.getUserMedia({ audio: true })
      .then((stream) => {
        stream.getTracks().forEach((track) => track.stop());
        setMicState("granted");
      })
      .catch(() => setMicState("denied"));
  }, [startTracking, announce, t]);

  const cancel = useCallback(() => {
    stopTracking();
    phase.current = { state: "setup" };
    setPhaseLabel("setup");
    setRoute(null);
    remainingRef.current = null;
    rerouteStateRef.current = { offRouteCount: 0, lastRerouteAt: 0, attempts: 0 };
    setRemaining(null);
    announce(t.guidanceStopped, "info");
  }, [announce, t]);

  // ---------------------------------------------------------------------
  // Phase B — ACTIVE TASK: register deterministic journey handlers so Dora
  // (chat surface) AND the hands-free voice loop below can continue THIS
  // journey instead of re-opening it. Handlers are MEMOIZED and read refs —
  // they stay IDENTICAL across GPS re-renders, so the recognition loop is
  // never stopped/restarted mid-sentence (that churn was eating commands on
  // device). Closures read this page's own state — Dora never duplicates
  // journey logic. Descriptions/behavior are phase-aware via phase.current.
  // ---------------------------------------------------------------------
  const journeyHandlers: ActiveTaskHandler[] = useMemo(() => {
    const walking = () => phase.current.state === "walking";
    const summary = () => phase.current.state === "summary";
    const r = () => routeRef.current;
    const rem = () => remainingRef.current;
    const stepIx = () => activeStepRef.current;
    const stepAt = (i: number) => r()?.steps[Math.min(i, (r()?.steps.length ?? 1) - 1)];
    const withRemaining = () => t.thenMetres(rem() ?? r()?.distance ?? 0);

    return [
      {
        id: "confirm",
        keywords: JOURNEY_HANDLER_KEYWORDS.confirm,
        description: summary() ? t.guidanceStarted : t.taskNothingToConfirm,
        run: () => {
          if (summary()) beginWalking();
          else announce(t.taskNothingToConfirm, "info");
        },
      },
      {
        id: "whereAmI",
        keywords: JOURNEY_HANDLER_KEYWORDS.whereAmI,
        description: walking() && stepAt(stepIx()) ? `${stepAt(stepIx())!.instruction} ${withRemaining()}` : t.taskPlanFirst,
        run: () => {
          if (walking() && stepAt(stepIx())) {
            announce(`${stepAt(stepIx())!.instruction} ${withRemaining()}`, "info");
          } else if (summary()) {
            announce(withRemaining(), "info");
          } else {
            announce(t.taskPlanFirst, "info");
          }
        },
      },
      {
        id: "howFar",
        keywords: JOURNEY_HANDLER_KEYWORDS.howFar,
        description: r() ? withRemaining() : t.taskPlanFirst,
        run: () => {
          if (r()) announce(withRemaining(), "info");
          else announce(t.taskPlanFirst, "info");
        },
      },
      {
        id: "repeatStep",
        keywords: JOURNEY_HANDLER_KEYWORDS.repeatStep,
        description: walking() && stepAt(stepIx()) ? stepAt(stepIx())!.instruction : t.taskNotGuiding,
        run: () => {
          if (walking() && stepAt(stepIx())) announce(stepAt(stepIx())!.instruction, "info");
          else announce(t.taskNotGuiding, "warning");
        },
      },
      {
        id: "nextInstruction",
        keywords: JOURNEY_HANDLER_KEYWORDS.nextInstruction,
        description: walking() ? stepAt(stepIx() + 1)?.instruction ?? t.arrivedSpoken : t.taskNotGuiding,
        run: () => {
          if (!walking()) {
            announce(t.taskNotGuiding, "warning");
            return;
          }
          const nxt = stepAt(stepIx() + 1);
          if (nxt) announce(nxt.instruction, "info");
          else announce(t.arrivedSpoken, "info");
        },
      },
      {
        id: "stopNavigation",
        keywords: JOURNEY_HANDLER_KEYWORDS.stopNavigation,
        description: walking() || summary() ? t.guidanceStopped : t.taskNotGuiding,
        run: () => {
          if (walking() || summary()) cancel();
          else announce(t.taskNotGuiding, "warning");
        },
      },
      {
        id: "changeDestination",
        keywords: JOURNEY_HANDLER_KEYWORDS.changeDestination,
        description: t.destinationLabel,
        run: () => {
          cancel();
          setDestQuery("");
          setCandidates(null);
          announce(t.destinationLabel, "info");
        },
      },
      {
        id: "goBack",
        keywords: JOURNEY_HANDLER_KEYWORDS.goBack,
        description: t.cancel,
        run: () => router.back(),
      },
      {
        id: "help",
        keywords: JOURNEY_HANDLER_KEYWORDS.help,
        description: t.taskHelp,
        run: () => announce(t.taskHelp, "info"),
      },
    ];
    // beginWalking/cancel/announce are stable (ref-based); t/router change
    // only when the language or router identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, language]);

  // Register the active task for as long as this page exists; unmount
  // clears it (same lifecycle as the GPS cleanup above).
  useEffect(() => {
    setActiveTask({
      type: "journey",
      route: "/journey",
      label: "Guided Journey",
      handlers: journeyHandlers,
    });
    return () => clearActiveTask();
  }, [journeyHandlers]);

  // Hands-free voice loop while guiding — the SAME hook and wake-word
  // pattern as Navigate ("Pathfinder, how far"), suspended automatically
  // while PFVB is speaking so the mic never hears its own cues. Armed only
  // in the walking phase; in setup the destination mic stays the listener.
  const journeyVoiceCommands = useMemo(
    () =>
      journeyHandlers.map((h) => ({
        keywords: h.keywords,
        action: h.run,
        description: h.description,
      })),
    [journeyHandlers]
  );
  const { listening: voiceLoopListening, lastHeard: voiceLoopHeard } = useVoiceCommands({
    enabled: phaseLabel === "walking",
    language: recognitionLocale(language),
    wakeWords: WAKE_WORDS,
    commands: journeyVoiceCommands,
  });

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

        {/* Phase A: the existing four-language picker bound to the centralized
            settings store — picking here updates primaryLanguage app-wide. */}
        <LanguagePicker
          value={language}
          onChange={(lang) => update({ primaryLanguage: lang })}
        />

        {phaseLabel === "setup" && (
          <>
            <div className="setting-col">
              <label htmlFor="jdest">{t.destinationLabel}</label>
              <p className="vb-hint" style={{ marginTop: 0 }}>
                {t.locationExplainer}
              </p>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  id="jdest"
                  className="sos-input"
                  style={{ flex: 1 }}
                  value={destQuery}
                  onChange={(e) => setDestQuery(e.target.value)}
                  placeholder={t.destinationPlaceholder}
                  maxLength={120}
                />
                <button
                  type="button"
                  className={`btn-secondary ${listening ? "ctl-active" : ""}`}
                  disabled={!supported}
                  onClick={() => (listening ? stop() : start())}
                  aria-label="Speak the destination"
                >
                  {listening ? "●" : <BwIcon name="mic" size={16} />}
                </button>
              </div>
            </div>

            {/* P0-2: numbered candidates — visible AND spoken; tap or say the
                number. Nothing is auto-selected. */}
            {candidates && (
              <div className="setting-col" role="listbox" aria-label={t.foundMultiple}>
                <p className="vb-hint" style={{ fontWeight: 700 }}>
                  {t.foundMultiple}
                </p>
                {candidates.map((c, i) => (
                  <button
                    key={`${c.lat},${c.lon}`}
                    type="button"
                    className="btn-secondary"
                    style={{ width: "100%", textAlign: "left" }}
                    onClick={() => selectCandidate(i)}
                  >
                    {i + 1}. {c.label}
                    {c.type ? ` (${c.type})` : ""}
                  </button>
                ))}
                <button type="button" className="btn-secondary" onClick={cancelCandidates}>
                  ✕ {t.cancel}
                </button>
              </div>
            )}

            <div className="setting-row" role="group" aria-label="Travel mode">
              <button
                type="button"
                className={`segment ${mode === "walking" ? "segment-on" : ""}`}
                onClick={() => setMode("walking")}
                aria-pressed={mode === "walking"}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><BwIcon name="walk" size={16} /> Walking</span>
              </button>
              <button
                type="button"
                className={`segment ${mode === "driving" ? "segment-on" : ""}`}
                onClick={() => setMode("driving")}
                aria-pressed={mode === "driving"}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><BwIcon name="car" size={16} /> Vehicle</span>
              </button>
            </div>

            {!candidates && (
              <button
                type="button"
                className="btn-primary"
                style={{ width: "100%", minHeight: 64 }}
                onClick={plan}
                disabled={busy || !destQuery.trim()}
              >
                {busy ? t.planning : t.planButton}
              </button>
            )}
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
              {micState === "denied" && (
                <p className="vb-hint" role="status">
                  <BwIcon name="mic" size={14} style={{ marginRight: 4 }} /> {t.taskMicDenied}
                </p>
              )}
              {micState !== "denied" && (
                <p className="vb-hint">
                  {voiceLoopListening
                    ? 'Listening — say "Pathfinder" + a command (how far / where am I / stop navigation)'
                    : 'Voice standby — say "Pathfinder" + a command.'}
                </p>
              )}
              {voiceLoopHeard && (
                <p className="vb-hint">
                  <BwIcon name="mic" size={14} style={{ marginRight: 4 }} /> Heard: &quot;{voiceLoopHeard}&quot;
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
                {t.startButton}
              </button>
            )}

            {phaseLabel === "arrived" ? (
              <div className="vb-answer-box" aria-live="assertive">
                <strong>{t.arrivedTitle}</strong>
                <div className="guide-step-actions">
                  <button type="button" className="btn-primary" onClick={cancel}>
                    {t.planAnother}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-secondary" onClick={cancel} style={{ width: "100%" }} data-pfvb-control="cancel">
                {t.stopButton}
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
                    {step.maneuver === "arrive" ? <BwIcon name="pin" size={14} /> : i < activeStep ? <BwIcon name="check" size={14} /> : i + 1}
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
