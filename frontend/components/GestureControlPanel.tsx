"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { readStoredSettings, useSettings } from "@/lib/settings";
import {
  createGestureController,
  type GestureController,
  type GestureStatus,
} from "@/lib/control/gestureAdapter";

/**
 * GestureControlPanel — minimal Control Status UI for hand-gesture control
 * (Phase 2), shown in the Accessibility Center.
 *
 * - Gated by `gestureControl` ALONE (Phase 1's `controlEnabled` governs the
 *   keyboard/pointer pipeline and is deliberately NOT a second gate here —
 *   it has no user-facing toggle, so requiring it would make gestures
 *   unreachable from the UI). When the setting is off there is no UI, no
 *   camera, and no inference.
 * - The camera starts ONLY on the explicit Start tap (never at page load),
 *   uses the FRONT camera through the explicit ownership handoff, and stops
 *   on Stop, on disabling the setting, on unmount, and pauses automatically
 *   when the page is hidden.
 * - Status is a small aria-live line + a tiny mirrored preview; feedback is
 *   text-only, so reduced-motion and sensory-calmed profiles are respected.
 * - Privacy line is shown while active: all inference is on-device.
 */
export default function GestureControlPanel() {
  const [settings, update] = useSettings();
  const [status, setStatus] = useState<GestureStatus>({ state: "off" });
  const videoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<GestureController | null>(null);

  const enabled = settings.gestureControl === true;

  const makeController = useCallback(() => {
    return createGestureController({
      video: videoRef.current as HTMLVideoElement,
      onStatus: (s) => setStatus(s),
      getEnabled: () => {
        const stored = readStoredSettings();
        return stored.gestureControl === true;
      },
    });
  }, []);

  // Setting switched off (or unmount) → full stop: camera, inference, modality.
  useEffect(() => {
    if (!enabled) controllerRef.current?.stop();
  }, [enabled]);
  useEffect(() => () => controllerRef.current?.stop(), []);

  const start = async () => {
    if (!controllerRef.current) controllerRef.current = makeController();
    await controllerRef.current.start();
  };

  const running = status.state === "running";
  const paused = status.state === "paused";
  const stateLine =
    running ? "ON" : paused ? "PAUSED" : status.state === "starting" ? "STARTING…" : status.state === "error" ? "ERROR" : "OFF";

  return (
    <section className="vb-panel" aria-labelledby="gesture-control-title">
      <h2 id="gesture-control-title" className="section-title" style={{ fontSize: "1.25rem" }}>
        Gesture control
      </h2>
      <div className="setting-row">
        <span id="gesture-switch-label">
          Hand-gesture control
          <span className="setting-sub">
            Front camera, one hand: open palm = stop · thumb up = confirm · pinch =
            select · swipe = next/previous
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.gestureControl}
          aria-labelledby="gesture-switch-label"
          className={`switch ${settings.gestureControl ? "switch-on" : ""}`}
          onClick={() => update({ gestureControl: !settings.gestureControl })}
        >
          <span className="switch-knob" aria-hidden="true" />
        </button>
      </div>

      {enabled && (
        <>
          <p role="status" aria-live="polite" className="vb-hint" style={{ marginTop: "0.75rem" }}>
            Gesture Control: {stateLine}
          </p>
          {status.message && (
            <p className="vb-hint" role={status.state === "error" ? "alert" : undefined}>
              {status.message}
            </p>
          )}
          <div className="cta-row" style={{ marginTop: "0.5rem" }}>
            <button type="button" className="btn-primary" onClick={start} disabled={running || paused || status.state === "starting"}>
              Start
            </button>
            {paused ? (
              <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.resume()}>
                Resume
              </button>
            ) : (
              <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.pause()} disabled={!running}>
                Pause
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => controllerRef.current?.stop()}
              disabled={status.state === "off"}
            >
              Stop
            </button>
          </div>

          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            aria-label="Front camera preview used for gesture control (mirrored)"
            style={{
              display: running || paused ? "block" : "none",
              width: "100%",
              maxWidth: 320,
              marginTop: "0.75rem",
              borderRadius: 12,
              transform: "scaleX(-1)",
              border: "3px solid var(--pfvb-border, #b8901f)",
            }}
          />

          <p aria-live="polite" className="vb-hint">
            {status.detected ? `Detected: ${status.detected.replace(/_/g, " ").toLowerCase()}` : "Detected: —"}
          </p>
          <p className="setting-hint">
            All gesture processing runs on this device. Video is never uploaded,
            recorded, or stored — and gestures never identify you. While
            PathFinder is using the rear camera, gesture control stays off.
          </p>
        </>
      )}
    </section>
  );
}
