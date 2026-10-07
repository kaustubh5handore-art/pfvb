"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { readStoredSettings, useSettings } from "@/lib/settings";
import {
  createPeekrGazeController,
  type PeekrGazeController,
  type PeekrGazeStatus,
} from "@/lib/control/peekrGazeAdapter";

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
 */
export default function GazeControlPanel() {
  const [settings, update] = useSettings();
  const [status, setStatus] = useState<PeekrGazeStatus>({ state: "off" });
  const videoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<PeekrGazeController | null>(null);

  const enabled = settings.gazeControl === true;

  const makeController = useCallback(() => {
    return createPeekrGazeController({
      video: videoRef.current as HTMLVideoElement,
      onStatus: (s) => setStatus(s),
      getEnabled: () => {
        const stored = readStoredSettings();
        return stored.gazeControl === true;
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
  const calibrating = status.state === "calibrating";
  const paused = status.state === "paused";
  const active = running || calibrating;
  const stateLine =
    running
      ? "ON"
      : calibrating
        ? "CALIBRATING"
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
          <p role="status" aria-live="polite" className="vb-hint" style={{ marginTop: "0.75rem" }}>
            Gaze Control: {stateLine}
          </p>
          {status.message && (
            <p className="vb-hint" role={status.state === "error" ? "alert" : undefined}>
              {status.message}
            </p>
          )}
          {calibrating && status.calibration && (
            <p className="vb-hint" role="status">
              Calibration {status.calibration.step + 1} of 9 — look at the{" "}
              {status.calibration.corner.replace("-", " ")} corner ({Math.round(status.calibration.progress * 100)}%)
            </p>
          )}
          <div className="cta-row" style={{ marginTop: "0.5rem" }}>
            <button type="button" className="btn-primary" onClick={start} disabled={running || calibrating || paused || status.state === "starting"}>
              Start
            </button>
            {paused ? (
              <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.resume()}>
                Resume
              </button>
            ) : (
              <button type="button" className="btn-secondary" onClick={() => controllerRef.current?.pause()} disabled={!active}>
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
            <button
              type="button"
              className="btn-secondary"
              onClick={() => controllerRef.current?.recalibrate()}
              disabled={!active}
            >
              Recalibrate
            </button>
          </div>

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
              {/* Calibration dot at the active viewport corner — position AND
                  text convey the target (never color alone). */}
              <div
                aria-hidden="true"
                style={{
                  position: "fixed",
                  top: cornerDots[status.calibration.corner]?.top ?? "8%",
                  left: cornerDots[status.calibration.corner]?.left ?? "6%",
                  transform: "translate(-50%, -50%)",
                  width: 56,
                  height: 56,
                  borderRadius: "50%",
                  background: "#1f4d3f",
                  border: "4px solid #b8901f",
                  zIndex: 60,
                  pointerEvents: "none",
                }}
              />
              <p className="setting-hint" role="status">
                Look at the marked screen corner and hold still until it moves to
                the next one. Calibration stays in memory for this session only.
              </p>
            </>
          )}

          <p aria-live="polite" className="vb-hint">
            {status.target ? `Looking at: ${status.target}` : "Looking at: —"}
          </p>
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
