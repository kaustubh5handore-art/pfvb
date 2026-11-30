"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { readStoredSettings, useSettings } from "@/lib/settings";
import { useVoiceOutput } from "@/hooks/useVoiceOutput";
import {
  createPeekrGazeController,
  type PeekrGazeController,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";
import {
  createGazeGuidanceEngine,
  type GuidanceEngine,
} from "@/lib/control/gazeVoiceGuidance";

/**
 * GazeControlPanel — minimal Control Status + calibration UI for gaze-dwell
 * control (Phase 3, Peekr engine), shown in the Accessibility Center.
 *
 * - Gated by `gazeControl` ALONE (Phase 1's `controlEnabled` governs the
 *   keyboard/pointer pipeline and is deliberately NOT a second gate here).
 *   When the setting is off there is no UI, no camera, and no inference.
 * - Estimation/calibration is Peekr's (camera + FaceMesh + ONNX worker +
 *   9-point calibration fit); PFVB contributes the ownership gate, the
 *   dwell/cooldown/re-arm state machine, and the control pipeline.
 * - The camera starts ONLY on the explicit Start tap; Stop, disabling the
 *   setting, unmount, and page-hidden all release/pause cleanly.
 * - Text-first status (no color-only signals) keeps reduced-motion, sensory
 *   calm, and screen-reader users fully informed.
 *
 * Phase 17 (audio-first guidance, `gazeVoice` setting — default ON): the
 * adapter's evidence-gated GuidanceEvents are fed to a local guidance
 * engine speaking through the app's EXISTING useVoiceOutput pipeline
 * (browser TTS honoring language/rate/chosen voice — no cloud, no network).
 * The engine dedupes transitions, cancels on stop/pause/unmount, and offers
 * an accessible Repeat control. When voice is on, guidance-adjacent live
 * regions are demoted to aria-live="off" so the screen reader and the TTS
 * pipeline never announce the same instruction twice.
 */
export default function GazeControlPanel() {
  const [settings, update] = useSettings();
  const [status, setStatus] = useState<PeekrGazeStatus>({ state: "off" });
  /** Eye-controlled cursor is active by default upon entering running (no hidden opt-in restriction). */
  const [showCursor, setShowCursor] = useState(true);
  /** Phase 16.3/T3: per-target calibration evidence — opt-in, off by default
   *  (session-local numeric summaries; never an accuracy/confidence claim). */
  const [showCalDiag, setShowCalDiag] = useState(false);
  /** Phase 18.1: EXPERIMENTAL 16-point calibration (testing only) — local
   *  state, default OFF, never persisted. Takes effect on the next Start
   *  (the cached controller is rebuilt when the flag changed, so a running
   *  session can never mix nine-point and sixteen-point behavior). */
  const [denseGrid, setDenseGrid] = useState(false);
  const [copiedDiagJson, setCopiedDiagJson] = useState(false);
  /** Which experimentalDenseGrid flag the cached controller was built with. */
  const controllerGridRef = useRef<boolean | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<PeekrGazeController | null>(null);

  const enabled = settings.gazeControl === true;
  const voiceOn = settings.gazeVoice !== false;

  // Phase 17: the app's existing voice pipeline (language + rate + chosen
  // voice honored). Guidance NEVER uses the cloud/Sarvam path — spoken
  // setup must work with no network and no external service.
  const { speak, stopSpeaking, unlockSpeech } = useVoiceOutput(
    settings.primaryLanguage,
    settings.speechRate,
    settings.voiceURI
  );

  // Guidance engine: one per language/rate/voice configuration; disposed
  // (and its queued speech flushed) whenever the configuration changes or
  // the panel unmounts. The adapter holds a stable indirection ref so a
  // recreated engine is picked up without rebuilding the controller.
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine !== false : true
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      guidanceRef.current?.cancel();
      stopSpeaking();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [stopSpeaking]);

  const guidanceRef = useRef<GuidanceEngine | null>(null);
  useEffect(() => {
    if (!voiceOn) {
      guidanceRef.current?.dispose();
      guidanceRef.current = null;
      return;
    }
    const engine = createGazeGuidanceEngine(
      {
        speak: (text, roman, interrupt, onEnd) => {
          if (typeof navigator !== "undefined" && !navigator.onLine) {
            onEnd?.();
            return;
          }
          speak(text, interrupt ? "critical" : "normal", roman, onEnd);
        },
        cancelSpeech: () => stopSpeaking(),
        concise: true,
      },
      settings.primaryLanguage
    );
    guidanceRef.current = engine;
    return () => {
      engine.dispose();
      if (guidanceRef.current === engine) guidanceRef.current = null;
    };
    // speak/stopSpeaking are stable callbacks from useVoiceOutput; the
    // engine is rebuilt only when the user-facing speech configuration
    // changes (language, rate, chosen voice, toggle).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceOn, settings.primaryLanguage, settings.speechRate, settings.voiceURI]);

  // Phase 17/T4+T8: the moment the session leaves the active states, stale
  // guidance from that session must die (stop, auto-pause, camera loss…).
  useEffect(() => {
    if (status.state === "off" || status.state === "paused" || status.state === "error") {
      guidanceRef.current?.cancel();
    } else if (status.state === "running") {
      setShowCursor(true);
    }
  }, [status.state]);

  const handleExportDiagnosticsJson = useCallback(() => {
    const payload = {
      timestamp: new Date().toISOString(),
      state: status.state,
      camera: {
        active: status.pipeline?.cameraActive ?? false,
        framesReceived: status.pipeline?.cameraFramesReceived ?? status.pipeline?.faceMeshFrames ?? 0,
        meshFrames: status.pipeline?.faceMeshFrames ?? 0,
      },
      face: {
        detected: status.pipeline?.faceDetected ?? false,
        detectedFrames: status.pipeline?.faceDetectedFrames ?? 0,
        condition: status.pipeline?.faceCondition ?? "unknown",
        stabilityMs: status.pipeline?.faceStabilityMs ?? 0,
        confidence: status.pipeline?.confidence ?? 0,
        eyeLandmarksDetected: status.pipeline?.eyeLandmarksDetected ?? false,
      },
      inference: {
        requests: status.pipeline?.inferenceRequests ?? 0,
        successes: status.pipeline?.inferenceSuccesses ?? 0,
        errors: status.pipeline?.inferenceErrors ?? 0,
        workerError: status.pipeline?.workerError ?? null,
      },
      gaze: {
        validOutputs: status.pipeline?.validGazeOutputs ?? 0,
        invalidOutputs: status.pipeline?.invalidGazeOutputs ?? 0,
        callbacksEmitted: status.pipeline?.gazeCallbacksEmitted ?? 0,
        coordsProduced: status.pipeline?.gazeCoordsProduced ?? false,
        calibratedProduced: status.pipeline?.calibratedCoordsProduced ?? false,
      },
      calibration: {
        samplesAccepted: status.diagnostics?.samplesAccepted ?? 0,
        step: status.calibration?.step ?? 0,
        totalSteps: status.calibration?.fitGridTotal ?? 9,
        progressPercent: Math.round((status.calibration?.progress ?? 0) * 100),
        droppedStale: status.diagnostics?.droppedStaleFrame ?? 0,
        droppedInvalid: status.diagnostics?.droppedInvalidCoord ?? 0,
        droppedSettle: status.diagnostics?.droppedSettle ?? 0,
      },
      cursor: {
        updatesCount: status.pipeline?.cursorUpdatesCount ?? 0,
        rendered: status.pipeline?.cursorRendered ?? false,
        movementUpdated: status.pipeline?.cursorMovementUpdated ?? false,
        currentPoint: status.gazePoint ?? null,
      },
      blinkSelection: {
        blinkEventsCount: status.pipeline?.blinkEventsCount ?? 0,
        intentionalClicksCount: status.pipeline?.blinkClicksCount ?? 0,
        rejectedNaturalBlinksCount: status.pipeline?.rejectedNaturalBlinksCount ?? 0,
      },
    };
    const jsonStr = JSON.stringify(payload, null, 2);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(jsonStr).then(() => {
        setCopiedDiagJson(true);
        setTimeout(() => setCopiedDiagJson(false), 2500);
      }).catch(() => {});
    }
  }, [status]);

  const makeController = useCallback((experimentalDenseGrid: boolean) => {
    return createPeekrGazeController({
      video: videoRef.current as HTMLVideoElement,
      onStatus: (s) => setStatus(s),
      getEnabled: () => {
        const stored = readStoredSettings();
        return stored.gazeControl === true;
      },
      // Phase 16.1: surface pipeline stage counters (counts only) so a stuck
      // calibration shows WHERE the pipeline stopped delivering.
      collectDiagnostics: true,
      // Phase 16.2/T6: the mapped gaze point is always available locally;
      // the checkbox below gates only its rendering.
      emitGazePoint: true,
      // Phase 16.3/T3: per-target calibration evidence is always collected
      // locally (session-only, numeric summaries); the checkbox gates display.
      collectCalibrationDiagnostics: true,
      // Phase 17: evidence-gated guidance events → the local engine above.
      // Phase 17.1: with voice OFF (engine null) the speech-paced onSpoken
      // callback completes IMMEDIATELY so the slow calibration flow never
      // stalls waiting for a speech channel that cannot speak.
      onGuidance: (event, onSpoken) => {
        const engine = guidanceRef.current;
        if (engine) engine.notify(event, onSpoken);
        // Part 4: Do not make speech completion block calibration target progression.
        onSpoken?.();
      },
      // Phase 17.1/T2-T5: production calibration — face-positioning
      // prerequisite, concise speech, honest provisional cursor,
      // and fast automatic progression.
      slowCalibration: {
        faceStage: true,
        faceStableMs: 800,
        faceSignalTimeoutMs: 8000,
        reactionMs: 50,
        minDisplayMs: 250,
        speechTimeoutMs: 8000,
        nudgeAfterMs: 12000,
        provisionalCursor: true,
        // Phase 18.1: EXPERIMENTAL 16-point fitting grid — opt-in, default
        // false (nine-point production flow byte-identical when off). The
        // four independent held-out validation points stay separate from
        // every fitting point in BOTH modes.
        experimentalDenseGrid,
        validation: {
          enabled: true,
          radiusRatio: 0.08,
          hitsRequired: 8,
          minHoldMs: 800,
          pointTimeoutMs: 12000,
          maxRetriesPerPoint: 1,
        },
      },
      calibrationSettleMs: 250,
    });
  }, []);

  // Setting switched off (or unmount) → full stop: camera, inference, modality.
  useEffect(() => {
    if (!enabled) controllerRef.current?.stop();
  }, [enabled]);
  useEffect(() => () => controllerRef.current?.stop(), []);

  const start = async () => {
    // Phase 17: unlock TTS from the user gesture (mobile browsers drop
    // speech without prior activation) before any guidance can fire.
    if (voiceOn) unlockSpeech();
    // Phase 18.1: (re)build the controller when the experimental-grid flag
    // changed since the cached one was made — a session started with the
    // nine-point grid can never silently continue as sixteen (or vice
    // versa). The flag is read ONCE at build time; toggling it does not
    // mutate a live session.
    if (!controllerRef.current || controllerGridRef.current !== denseGrid) {
      controllerRef.current = makeController(denseGrid);
      controllerGridRef.current = denseGrid;
    }
    await controllerRef.current.start();
  };

  const running = status.state === "running";
  const calibrating = status.state === "calibrating";
  const paused = status.state === "paused";
  const invalid = status.state === "invalid"; // Phase 16.2: unusable mapping
  const active = running || calibrating;
  const starting = status.state === "starting";
  const stateLine =
    running
      ? "ON"
      : calibrating
        ? "CALIBRATING"
        : invalid
          ? "CALIBRATION FAILED"
          : paused
            ? "PAUSED"
            : status.state === "starting"
              ? "STARTING…"
              : status.state === "error"
                ? "ERROR"
                : "OFF";
  const cornerDots: Record<string, { top: string; left: string }> = {
    "top-left": { top: "10%", left: "10%" },
    "top-center": { top: "10%", left: "50%" },
    "top-right": { top: "10%", left: "90%" },
    "center-left": { top: "50%", left: "10%" },
    center: { top: "50%", left: "50%" },
    "center-right": { top: "50%", left: "90%" },
    "bottom-left": { top: "90%", left: "10%" },
    "bottom-center": { top: "90%", left: "50%" },
    "bottom-right": { top: "90%", left: "90%" },
    // Phase 17.5: independent held-out positions (upstream Peekr
    // validationPoints) — same viewport-fraction system as every target.
    "independent-top-left": { top: "30%", left: "30%" },
    "independent-top-right": { top: "30%", left: "70%" },
    "independent-bottom-left": { top: "70%", left: "30%" },
    "independent-bottom-right": { top: "70%", left: "70%" },
    // Phase 18.1: experimental 4×4 dense-grid positions (X,Y ∈
    // {0.12, 0.38, 0.62, 0.88}) — same viewport-fraction system.
    "dense-top-far-left": { top: "12%", left: "12%" },
    "dense-top-mid-left": { top: "12%", left: "38%" },
    "dense-top-mid-right": { top: "12%", left: "62%" },
    "dense-top-far-right": { top: "12%", left: "88%" },
    "dense-upper-far-left": { top: "38%", left: "12%" },
    "dense-upper-mid-left": { top: "38%", left: "38%" },
    "dense-upper-mid-right": { top: "38%", left: "62%" },
    "dense-upper-far-right": { top: "38%", left: "88%" },
    "dense-lower-far-left": { top: "62%", left: "12%" },
    "dense-lower-mid-left": { top: "62%", left: "38%" },
    "dense-lower-mid-right": { top: "62%", left: "62%" },
    "dense-lower-far-right": { top: "62%", left: "88%" },
    "dense-bottom-far-left": { top: "88%", left: "12%" },
    "dense-bottom-mid-left": { top: "88%", left: "38%" },
    "dense-bottom-mid-right": { top: "88%", left: "62%" },
    "dense-bottom-far-right": { top: "88%", left: "88%" },
  };

  return (
    <section className="vb-panel" aria-labelledby="gaze-control-title">
      <h2 id="gaze-control-title" className="section-title" style={{ fontSize: "1.25rem" }}>
        Gaze control
      </h2>
      <div className="setting-row">
        <span id="gaze-switch-label">
          Gaze dwell control
          <span className="setting-sub">
            Front camera, one face: look at a control and hold still to select
            it. Browser/device gaze assistance — not medical-grade eye tracking.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.gazeControl}
          aria-labelledby="gaze-switch-label"
          className={`switch ${settings.gazeControl ? "switch-on" : ""}`}
          onClick={() => update({ gazeControl: !settings.gazeControl })}
        >
          <span className="switch-knob" aria-hidden="true" />
        </button>
      </div>

      {enabled && (
        <>
          {/* Phase 17: with voice guidance ON, these live regions are demoted
              (aria-live="off") — the TTS pipeline speaks the transitions, so
              the screen reader never double-announces the same instruction.
              With voice OFF, the original polite live regions remain. */}
          <p
            role="status"
            aria-live={voiceOn ? "off" : "polite"}
            className="vb-hint"
            style={{ marginTop: "0.75rem" }}
          >
            Gaze Control: {stateLine}
          </p>
          {status.message && (
            <p
              className="vb-hint"
              role={status.state === "error" || invalid ? "alert" : undefined}
            >
              {status.message}
            </p>
          )}
          {running && (
            <div
              data-testid="gaze-running-prompt"
              role="status"
              aria-live="polite"
              className="vb-hint"
              style={{
                fontWeight: 600,
                color: "var(--pfvb-accent, #16a34a)",
                marginTop: "0.25rem",
                padding: "0.35rem 0.6rem",
                borderRadius: "6px",
                background: "rgba(22, 163, 74, 0.08)",
                display: "inline-block",
              }}
            >
              Eye Control Ready: Look to move. Blink to click.
            </div>
          )}
          {calibrating && status.calibration && (
            <p className="vb-hint" role="status" aria-live={voiceOn ? "off" : "polite"}>
              {/* Phase 17.1/T2+T5: stage-aware progress line — the face
                  positioning prerequisite and the validation pass get their
                  own honest text; collecting/settling keep the exact wording
                  the existing UI and tests rely on. */}
              {status.calibration.stage === "positioning"
                ? `Positioning face — ${status.calibration.setupStepLabel ?? "2. Center your face."}`
                : status.calibration.stage === "validating"
                  ? `Verifying calibration — look at point ${
                      status.calibration.step + 1
                    } of ${status.calibration.fitGridTotal ?? 9} and hold still (${
                      status.calibration.validationHits ?? 0
                    }/${
                      status.calibration.validationHitsRequired ?? 8
                    } on-target).`
                  : status.calibration.stage === "independent-validating"
                    ? `Independent held-out check — look at point ${
                        status.calibration.step + 1
                      } of 4 and hold still (${
                        status.calibration.validationHits ?? 0
                      }/${
                        status.calibration.validationHitsRequired ?? 8
                      } on-target). Gaze stays off until all four pass.`
                    : `Calibration ${status.calibration.step + 1} of ${
                        status.calibration.fitGridTotal ?? 9
                      } — look at the ${status.calibration.corner.replaceAll(
                        "-",
                        " "
                      )} corner ${
                      status.calibration.phase === "settling"
                        ? "(settling — hold still)"
                        : `(collecting ${Math.round(status.calibration.progress * 100)}%)`
                    }`}
            </p>
          )}
          <div className="cta-row" style={{ marginTop: "0.5rem" }}>
            <button
              type="button"
              className="btn-primary"
              onClick={start}
              disabled={running || calibrating || paused || status.state === "starting"}
              data-pfvb-control="gaze-start"
            >
              Start
            </button>
            {paused ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => controllerRef.current?.resume()}
                data-pfvb-control="gaze-resume"
              >
                Resume
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => controllerRef.current?.pause()}
                disabled={!active}
                data-pfvb-control="gaze-pause"
              >
                Pause
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => controllerRef.current?.stop()}
              disabled={status.state === "off"}
              data-pfvb-control="gaze-stop"
            >
              Stop
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => controllerRef.current?.recalibrate()}
              // Phase 16.2: Recalibrate is THE recovery path from an invalid
              // calibration — it must stay reachable exactly then.
              disabled={!active && !invalid}
              data-pfvb-control="gaze-recalibrate"
            >
              Recalibrate
            </button>
          </div>

          {/* Phase 18.1: EXPERIMENTAL 16-point calibration — opt-in, default
              OFF, testing only. Disabled while a session is starting/active/
              paused: the grid is fixed when the controller is built (next
              Start), so a live session can never mix nine-point and
              sixteen-point behavior. Not persisted; no webcam/gaze data is
              stored by this toggle. */}
          <label className="setting-row" style={{ marginTop: "0.5rem", gap: "0.5rem" }}>
            <input
              type="checkbox"
              checked={denseGrid}
              onChange={(e) => setDenseGrid(e.target.checked)}
              disabled={active || paused || starting}
              data-testid="gaze-dense-grid-toggle"
            />
            <span className="setting-sub">
              Experimental 16-point calibration (testing only) — uses a 4×4
              fitting grid instead of the standard nine points. Experimental:
              this does not guarantee better accuracy. Takes effect on the
              next Start. The four held-out validation points stay separate
              from every fitting point.
            </span>
          </label>

          {/* Phase 17: audio-first controls — spoken guidance toggle
              (default ON, online-only) and an accessible repeat of the CURRENT
              instruction (no focus stealing; a normal button). */}
          <div className="setting-row" style={{ marginTop: "0.5rem" }}>
            <span id="gaze-voice-label">
              Voice guidance
              <span className="setting-sub">
                Spoken setup and calibration instructions in your language
                (online only — requires internet connection)
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={voiceOn}
              aria-labelledby="gaze-voice-label"
              className={`switch ${voiceOn ? "switch-on" : ""}`}
              onClick={() => update({ gazeVoice: !voiceOn })}
              data-pfvb-control="gaze-voice"
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
          </div>
          {!isOnline && (
            <div
              className="text-xs text-amber-600 dark:text-amber-400 mt-1"
              data-testid="gaze-voice-offline-warning"
              role="status"
            >
              Voice guidance is paused (requires an active internet connection).
            </div>
          )}
          {voiceOn && (active || paused || invalid) && (
            <div className="cta-row" style={{ marginTop: "0.25rem" }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={!isOnline}
                onClick={() => {
                  if (!isOnline) return;
                  unlockSpeech();
                  guidanceRef.current?.repeatLast();
                }}
                data-pfvb-control="gaze-repeat-instruction"
                title={!isOnline ? "Internet connection required for voice guidance" : undefined}
              >
                Repeat instruction{!isOnline ? " (Offline)" : ""}
              </button>
            </div>
          )}

          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            aria-label="Front camera preview used for gaze control"
            style={{
              display: active || paused ? "block" : "none",
              width: "100%",
              maxWidth: 280,
              marginTop: "0.75rem",
              borderRadius: 12,
              border: "3px solid var(--pfvb-border, #b8901f)",
            }}
          />

          {calibrating && status.calibration && (
            <>
              {/* Phase 17.1/T2+T3: the calibration target is a WHITE dot with a
                  dark outline + halo (high contrast against light AND dark
                  backgrounds) — and it does NOT appear during the face
                  positioning stage at all (no target before the face-ready
                  condition is genuinely met). Position AND text convey the
                  target (never color alone). */}
              {status.calibration.stage !== "positioning" && (
                <div
                  aria-hidden="true"
                  data-testid="gaze-cal-target"
                  style={{
                    position: "fixed",
                    top: cornerDots[status.calibration.corner]?.top ?? "8%",
                    left: cornerDots[status.calibration.corner]?.left ?? "6%",
                    transform: "translate(-50%, -50%)",
                    width: 64,
                    height: 64,
                    borderRadius: "50%",
                    background: "#ffffff",
                    border: "4px solid #1a1a1a",
                    boxShadow: "0 0 0 4px rgba(0, 0, 0, 0.85)",
                    zIndex: 60,
                    pointerEvents: "none",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <svg
                    width="64"
                    height="64"
                    viewBox="0 0 64 64"
                    style={{ position: "absolute", top: 0, left: 0, transform: "rotate(-90deg)" }}
                  >
                    <circle
                      cx="32"
                      cy="32"
                      r="26"
                      fill="none"
                      stroke="#e5e7eb"
                      strokeWidth="5"
                    />
                    <circle
                      cx="32"
                      cy="32"
                      r="26"
                      fill="none"
                      stroke={status.calibration.phase === "settling" ? "#9ca3af" : "#2563eb"}
                      strokeWidth="5"
                      strokeDasharray="163.36"
                      strokeDashoffset={
                        163.36 * (1 - Math.min(1, Math.max(0, status.calibration.progress)))
                      }
                      strokeLinecap="round"
                    />
                  </svg>
                  <span
                    style={{
                      position: "relative",
                      zIndex: 2,
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "#111827",
                      fontFamily: "monospace",
                    }}
                  >
                    {status.calibration.phase === "settling"
                      ? "•••"
                      : `${Math.round(status.calibration.progress * 100)}%`}
                  </span>
                </div>
              )}
              <p className="setting-hint" role="status">
                {status.calibration.stage === "positioning"
                  ? `Center your face. ${status.message || "Follow the on-screen guidance."}`
                  : status.calibration.stage === "validating"
                    ? "Look at each marker as it is verified and hold still. Gaze control turns on only after every point is verified."
                    : status.calibration.stage === "independent-validating"
                      ? "Look at each held-out marker and hold still. These four positions were never used to fit the mapping. Gaze control turns on only after all four pass."
                      : "Look at the dot. Hold still until it moves to the next one."}
              </p>
            </>
          )}

          <p aria-live={voiceOn ? "off" : "polite"} className="vb-hint">
            {status.target ? `Looking at: ${status.target}` : "Looking at: —"}
          </p>
          {/* Phase 16.2/T6: local gaze-position diagnostic — opt-in, honest
              vocabulary (no output / mapped inside / mapped outside), the
              REAL mapped point, never an accuracy claim. */}
          <label className="setting-row" style={{ marginTop: "0.25rem", gap: "0.5rem" }}>
            <input
              type="checkbox"
              checked={showCursor}
              onChange={(e) => setShowCursor(e.target.checked)}
              data-testid="gaze-cursor-toggle"
            />
            <span className="setting-sub">
              Show gaze position cursor (local diagnostic — shows where the
              tracker maps your gaze, not an accuracy measurement)
            </span>
          </label>
          {running && showCursor && (
            <p className="setting-hint" role="status" data-testid="gaze-position">
              {status.gazePoint == null
                ? "Gaze position: waiting for gaze output"
                : status.gazePoint.outOfViewport
                  ? "Gaze position: outside this window"
                  : "Gaze position: inside this window"}
            </p>
          )}
          {/* Phase 17.1/T4+T5: the cursor is a BLACK dot with a white border
              + halo. While calibrating it appears for ANY mapped point — the
              honest provisional bootstrap cursor during collection and the
              accepted-mapping cursor during validation — never checkbox-gated
              (the provisional flag is exposed as data-provisional; nothing is
              ever labeled calibrated/accurate). Running keeps the existing
              opt-in checkbox behavior. Phase 17.2: a point mapped OUTSIDE
              this window renders NO dot (visibly unavailable) — the honest
              text line below carries the fact instead of parking a dot at an
              off-screen coordinate. */}
          {status.gazePoint &&
            !status.gazePoint.outOfViewport &&
            ((running && showCursor) || calibrating) && (
            <div
              aria-hidden="true"
              data-testid="gaze-cursor"
              data-provisional={status.gazePoint.provisional ? "true" : "false"}
              style={{
                position: "fixed",
                top: `${Math.min(99, Math.max(1, status.gazePoint.y * 100))}%`,
                left: `${Math.min(99, Math.max(1, status.gazePoint.x * 100))}%`,
                transform: "translate(-50%, -50%)",
                width: 18,
                height: 18,
                borderRadius: "50%",
                border: "3px solid #ffffff",
                background: "#000000",
                boxShadow: "0 0 0 2px rgba(0, 0, 0, 0.9)",
                zIndex: 61,
                pointerEvents: "none",
              }}
            />
          )}
          {/* Phase 17.2: while calibrating, an off-viewport mapped point gets
              the same honest vocabulary the running diagnostic uses — never
              a silent edge-snap and never an invented position. */}
          {calibrating && status.gazePoint?.outOfViewport && (
            <p className="setting-hint" role="status" data-testid="gaze-position">
              Gaze position: outside this window
            </p>
          )}
          {/* Phase 18/T5: while calibrating with NO mapped point (before the
              provisional fit exists, or after the pipeline cleared a stale
              point) the absence is stated accessibly — never a fake cursor,
              never a clamped edge-park. */}
          {calibrating && !status.gazePoint && (
            <p className="setting-hint" role="status" data-testid="gaze-position">
              Gaze position: no mapped point yet
            </p>
          )}
          {/* Phase 16: honest interaction line — what the last completed
              dwell actually did (activated / refused / why). */}
          <p aria-live={voiceOn ? "off" : "polite"} className="vb-hint" data-testid="gaze-last-event">
            {status.lastEvent ? `Last action: ${status.lastEvent}` : "Last action: —"}
          </p>
          {/* Phase 16.1/16.2: pipeline stage counters (counts only — never
              video, landmarks, or coordinates). A stuck calibration showing
              all zeros proves results never reached the adapter; the settle
              counter shows how many transition frames were rejected. */}
          {(status.diagnostics || status.pipeline) && (
            <details
              open
              className="gaze-diagnostics-details"
              style={{
                marginTop: "0.5rem",
                padding: "0.5rem",
                borderRadius: "8px",
                border: "1px solid var(--pfvb-border, #e5e7eb)",
                background: "rgba(0,0,0,0.02)",
              }}
            >
              <summary
                className="setting-sub"
                style={{ cursor: "pointer", fontWeight: 600, userSelect: "none" }}
              >
                Pipeline Diagnostics &amp; Verification
              </summary>
              <div style={{ marginTop: "0.35rem" }}>
                {status.diagnostics && (
                  <p className="setting-hint" data-testid="gaze-diagnostics" style={{ margin: "0.2rem 0" }}>
                    Camera: {status.pipeline?.cameraActive ? "active" : "standby"} ·{" "}
                    Face: {status.pipeline?.faceCondition || "detecting"} ·{" "}
                    Pipeline: {status.diagnostics.framesReceived} gaze frames (
                    {status.pipeline?.faceMeshFrames ?? status.diagnostics.framesReceived} mesh ·{" "}
                    {status.pipeline?.faceDetectedFrames ?? 0} face detected) ·{" "}
                    {status.diagnostics.samplesAccepted} calibration samples ·{" "}
                    {status.diagnostics.droppedStaleFrame} stale dropped ·{" "}
                    {status.diagnostics.droppedInvalidCoord} invalid dropped ·{" "}
                    {status.diagnostics.droppedSettle ?? 0} settling dropped
                  </p>
                )}
                {status.pipeline && (
                  <p className="setting-hint" data-testid="gaze-pipeline-stages" style={{ margin: "0.2rem 0" }}>
                    Pipeline stages: Face [{status.pipeline.faceDetected ? "✓ detected" : "—"}] · Eye landmarks [
                    {status.pipeline.eyeLandmarksDetected ? "✓ detected" : "—"}] · Gaze coords [
                    {status.pipeline.gazeCoordsProduced ? "✓ produced" : "—"}] · Calibrated coords [
                    {status.pipeline.calibratedCoordsProduced ? "✓ produced" : "—"}] · Cursor rendered [
                    {status.pipeline.cursorRendered ? "✓ rendered" : "—"}] · Motion [
                    {status.pipeline.cursorMovementUpdated ? "✓ updated" : "—"}]
                    {status.pipeline.cameraFramesReceived !== undefined && status.pipeline.cameraFramesReceived > 0 && (
                      <> · Camera frames: {status.pipeline.cameraFramesReceived}</>
                    )}
                    {status.calibration && (
                      <> · Calibration: step {status.calibration.step + 1}/{status.calibration.fitGridTotal ?? 9} ({Math.round((status.calibration.progress ?? 0) * 100)}%)</>
                    )}
                    {status.pipeline.inferenceRequests !== undefined && status.pipeline.inferenceRequests > 0 && (
                      <> · Inference: {status.pipeline.inferenceRequests} req / {status.pipeline.inferenceSuccesses ?? 0} ok / {status.pipeline.inferenceErrors ?? 0} err</>
                    )}
                    {status.pipeline.validGazeOutputs !== undefined && status.pipeline.validGazeOutputs > 0 && (
                      <> · Gaze: {status.pipeline.validGazeOutputs} valid / {status.pipeline.invalidGazeOutputs ?? 0} invalid ({status.pipeline.gazeCallbacksEmitted ?? 0} emitted)</>
                    )}
                    {status.pipeline.cursorUpdatesCount !== undefined && status.pipeline.cursorUpdatesCount > 0 && (
                      <> · Cursor updates: {status.pipeline.cursorUpdatesCount}</>
                    )}
                    {status.pipeline.blinkEventsCount !== undefined && status.pipeline.blinkEventsCount > 0 && (
                      <> · Blinks: {status.pipeline.blinkEventsCount} total ({status.pipeline.blinkClicksCount ?? 0} clicks, {status.pipeline.rejectedNaturalBlinksCount ?? 0} natural rejected)</>
                    )}
                    {status.pipeline.blinkClicksCount !== undefined && status.pipeline.blinkClicksCount > 0 && status.pipeline.blinkEventsCount === undefined && (
                      <> · Blink clicks: {status.pipeline.blinkClicksCount}</>
                    )}
                    {status.pipeline.workerError && (
                      <span style={{ color: "#dc2626", fontWeight: "bold" }}>
                        {" "}· Worker error: {status.pipeline.workerError}
                      </span>
                    )}
                  </p>
                )}
                <div style={{ marginTop: "0.35rem" }}>
                  <button
                    type="button"
                    className="vb-button"
                    style={{ fontSize: "0.75rem", padding: "0.2rem 0.5rem" }}
                    onClick={handleExportDiagnosticsJson}
                    data-testid="gaze-export-diagnostics-btn"
                  >
                    {copiedDiagJson ? "✓ Copied Diagnostic JSON" : "Copy Diagnostic JSON"}
                  </button>
                </div>
              </div>
            </details>
          )}
          {/* Phase 16.3/T3: per-target calibration evidence — opt-in, local,
              numeric summaries only (raw model outputs, spread, the real
              mapping's prediction vs the target, per-point residual). This is
              the data that separates "model not responding" from "fit wrong"
              from "coordinate inconsistency" — it is NOT model confidence or
              an accuracy measurement. Session-only: cleared on Recalibrate/
              Stop; never uploaded or persisted. */}
          <label className="setting-row" style={{ marginTop: "0.25rem", gap: "0.5rem" }}>
            <input
              type="checkbox"
              checked={showCalDiag}
              onChange={(e) => setShowCalDiag(e.target.checked)}
              data-testid="gaze-cal-diag-toggle"
            />
            <span className="setting-sub">
              Show per-target calibration numbers (local diagnostic — raw
              outputs and fit residuals for this session only)
            </span>
          </label>
          {showCalDiag && (
            <div data-testid="gaze-cal-diag">
              {status.calibrationDiagnostics ? (
                <>
                  <p className="setting-hint">
                    Per-target calibration (session-only; cleared on Recalibrate/Stop):
                  </p>
                  <ul style={{ paddingLeft: "1rem" }}>
                    {status.calibrationDiagnostics.points.map((p) => (
                      <li key={p.index} className="setting-hint" data-testid="cal-point-row">
                        {p.index + 1} {p.name.replace("-", " ")} · n={p.acceptedSamples} ·
                        raw mean ({p.meanRaw.x.toFixed(3)}, {p.meanRaw.y.toFixed(3)}) ·
                        med ({p.medianRaw.x.toFixed(3)}, {p.medianRaw.y.toFixed(3)}) ·
                        spread ({p.madRaw.x.toFixed(3)}, {p.madRaw.y.toFixed(3)}) ·
                        {p.mappedViewportPx
                          ? ` mapped (${Math.round(p.mappedViewportPx.x)}, ${Math.round(p.mappedViewportPx.y)})px ·`
                          : " mapped (unavailable) ·"}
                        {" "}target ({Math.round(p.targetViewportPx.x)}, {Math.round(p.targetViewportPx.y)})px ·
                        {p.residualPx !== null
                          ? ` residual ${Math.round(p.residualPx)}px`
                          : " residual unavailable"}
                      </li>
                    ))}
                  </ul>
                  {status.calibrationDiagnostics.independentValidation &&
                    status.calibrationDiagnostics.independentValidation.points
                      .length > 0 && (
                      <>
                        <p className="setting-hint">
                          Independent held-out check (positions the fit never
                          used — generalization evidence, not a guarantee of
                          universal accuracy):
                        </p>
                        <ul style={{ paddingLeft: "1rem" }}>
                          {status.calibrationDiagnostics.independentValidation.points.map(
                            (p) => (
                              <li
                                key={p.index}
                                className="setting-hint"
                                data-testid="independent-validation-point-row"
                              >
                                {p.index + 1} {p.name.replace(/-/g, " ")} ·
                                {" "}target ({Math.round(p.targetViewportPx.x)},{" "}
                                {Math.round(p.targetViewportPx.y)})px ·
                                {p.measuredViewportPx
                                  ? ` measured (${Math.round(p.measuredViewportPx.x)}, ${Math.round(p.measuredViewportPx.y)})px ·`
                                  : " measured (no fresh in-viewport data) ·"}
                                {" "}
                                {p.residualPx !== null
                                  ? `residual ${Math.round(p.residualPx)}px`
                                  : "residual unavailable"}{" "}
                                · {p.passed ? "passed" : "failed"}
                              </li>
                            )
                          )}
                        </ul>
                      </>
                    )}
                  <p className="setting-hint" data-testid="cal-fit-summary">
                    {status.calibrationDiagnostics.fit
                      ? `Fit: distance ${status.calibrationDiagnostics.fit.distToScreen.toFixed(0)}cm · ` +
                        `mean residual ${
                          status.calibrationDiagnostics.fit.meanResidualPx !== null
                            ? `${Math.round(status.calibrationDiagnostics.fit.meanResidualPx)}px`
                            : "unavailable"
                        } · ${
                          status.calibrationDiagnostics.rejected === true
                            ? "REJECTED (mapping not used)"
                            : status.calibrationDiagnostics.rejected === false
                              ? "accepted"
                              : "not fitted yet"
                        }${
                          // Phase 17.2: fit acceptance and alignment
                          // verification are SEPARATE facts — an accepted
                          // fit that never (or never successfully) verified
                          // says so honestly.
                          // Phase 17.4 (T5): the verification checks the
                          // NINE CALIBRATION POSITIONS (the flow re-visits
                          // the same targets it fit on — no independent
                          // positions yet), so the scope is labeled.
                          status.calibrationDiagnostics.validated === true
                            ? " · verified (calibration positions)"
                            : status.calibrationDiagnostics.validated === false
                              ? " · NOT verified"
                              : ""
                        }${
                          // Phase 17.5/T4: independent held-out validation is
                          // the GENERALIZATION evidence (four positions the
                          // fit never saw) — a separate fact from the
                          // calibration-position verification above.
                          status.calibrationDiagnostics.independentValidated ===
                          true
                            ? " · independent validation passed"
                            : status.calibrationDiagnostics
                                  .independentValidated === false
                              ? " · independent validation failed"
                              : ""
                        }${
                          // Phase 17.3/T7: leave-one-target-out held-out
                          // mean — a HELD-OUT DIAGNOSTIC of the calibration
                          // DATA (a low training residual with a high
                          // held-out mean means the 9 points cannot support
                          // reliable navigation). NOT runtime validation
                          // ("verified (calibration positions)" above), and
                          // NOT independent validation on never-fitted
                          // positions (absent — Phase 17.4/T5). Absent →
                          // the legacy fit line renders byte-identical.
                          status.calibrationDiagnostics.fit.heldOut
                            ? ` · held-out mean ${Math.round(
                                status.calibrationDiagnostics.fit.heldOut.meanPx
                              )}px`
                            : ""
                        }${
                          status.calibrationDiagnostics.fit.modelType
                            ? ` · model ${status.calibrationDiagnostics.fit.modelType}`
                            : ""
                        }${
                          status.calibrationDiagnostics.fit.gains
                            ? ` (gain x: ${status.calibrationDiagnostics.fit.gains.x.toFixed(2)}, y: ${status.calibrationDiagnostics.fit.gains.y.toFixed(2)})`
                            : ""
                        }${
                          status.calibrationDiagnostics.fit.crossAxis &&
                          (Math.abs(status.calibrationDiagnostics.fit.crossAxis.xFromY) > 0.01 ||
                            Math.abs(status.calibrationDiagnostics.fit.crossAxis.yFromX) > 0.01)
                            ? ` [cross x<-y: ${status.calibrationDiagnostics.fit.crossAxis.xFromY.toFixed(2)}, y<-x: ${status.calibrationDiagnostics.fit.crossAxis.yFromX.toFixed(2)}]`
                            : ""
                        }${
                          status.calibrationDiagnostics.rejectionReason
                            ? ` · reason: ${status.calibrationDiagnostics.rejectionReason}`
                            : ""
                        }`
                      : "Fit: not run yet this session."}
                  </p>
                  <p className="setting-hint">
                    Rejected while sampling:{" "}
                    {status.calibrationDiagnostics.rejectedDuringCalibration.settling} settling ·{" "}
                    {status.calibrationDiagnostics.rejectedDuringCalibration.staleFrame} stale ·{" "}
                    {status.calibrationDiagnostics.rejectedDuringCalibration.invalidCoord} invalid
                  </p>
                </>
              ) : (
                <p className="setting-hint" role="status">
                  No calibration data yet.
                </p>
              )}
            </div>
          )}
          <p className="setting-hint">
            All gaze processing runs on this device. Video, face landmarks and
            calibration data are never uploaded, stored, or persisted — and
            gaze never identifies you. While PathFinder or Gesture Control is
            using the camera, gaze control stays off.
          </p>
        </>
      )}
    </section>
  );
}
