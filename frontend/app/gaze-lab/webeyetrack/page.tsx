"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  addCalibrationSample,
  addValidationSample,
  advanceCalibration,
  advanceValidation,
  CALIBRATION_TARGETS,
  createLabSession,
  disposeSession,
  pogToScreen,
  toCsv,
  VALIDATION_TARGETS,
  type GazeLabSession,
  type ValidationMetrics,
} from "@/lib/gaze-lab/webeyetrackLab";

/**
 * /gaze-lab/webeyetrack — ISOLATED BENCHMARK LAB for the WebEyeTrack npm
 * package on real devices.
 *
 * Hard isolation contract:
 *  - This page NEVER imports or dispatches PFVB ControlEvents, Dora actions,
 *    navigation, SOS, or anything from lib/control. WebEyeTrack output
 *    terminates here as raw research data.
 *  - Camera frames and gaze samples are never uploaded or persisted:
 *    calibration/validation data lives in memory only and is discarded on
 *    Stop/unload. The only export is a numerical CSV, on explicit click.
 *
 * WebEyeTrack contract (webeyetrack@0.0.2, verified from its dist):
 *  - new WebcamClient(videoElementId) — acquires the FRONT camera itself
 *    (facingMode "user") and streams frames into its worker.
 *  - new WebEyeTrackProxy(webcamClient) — creates the inference worker;
 *    on worker ready it starts the webcam; results arrive via onGazeResults.
 *  - gazeResult.normPog = [x, y] in [-0.5, 0.5], origin at screen center,
 *    +x right, +y down.
 *  - stopWebcam() releases the camera stream.
 */

type CameraState = "OFF" | "STARTING" | "RUNNING" | "ERROR";

const SAMPLES_PER_TARGET = 24; // ~24 frames ≈ 0.8–2.4 s depending on frame rate
const CALIBRATION_PROMPT_MS = 800; // brief settle pause between targets

export default function WebEyeTrackLabPage() {
  const [cameraState, setCameraState] = useState<CameraState>("OFF");
  const [cameraMessage, setCameraMessage] = useState<string | null>(null);
  const [phaseLabel, setPhaseLabel] = useState<string>("Idle");
  const [rawX, setRawX] = useState<number | null>(null);
  const [rawY, setRawY] = useState<number | null>(null);
  const [updateCount, setUpdateCount] = useState(0);
  const [lastInference, setLastInference] = useState<string>("—");
  const [metrics, setMetrics] = useState<ValidationMetrics | null>(null);
  const [csv, setCsv] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const webcamClientRef = useRef<any>(null);
  const proxyRef = useRef<any>(null);
  const sessionRef = useRef<GazeLabSession | null>(null);
  const smoothedRef = useRef<{ x: number; y: number } | null>(null);
  const targetIndexRef = useRef<number>(0);
  const activeRef = useRef(false);

  const setCamera = useCallback((state: CameraState, message?: string) => {
    setCameraState(state);
    setCameraMessage(message ?? null);
  }, []);

  const stopEverything = useCallback(() => {
    activeRef.current = false;
    try {
      webcamClientRef.current?.stopWebcam?.();
    } catch {
      /* stop is best-effort */
    }
    if (videoRef.current) videoRef.current.srcObject = null; // clear the preview reference too
    if (proxyRef.current) proxyRef.current.onGazeResults = () => {};
    webcamClientRef.current = null;
    proxyRef.current = null;
    if (sessionRef.current) disposeSession(sessionRef.current);
    sessionRef.current = null;
    smoothedRef.current = null;
    setCameraState("OFF");
    setCameraMessage(null);
    setPhaseLabel("Idle");
    setRawX(null);
    setRawY(null);
    document.body.style.overflow = "";
  }, []);

  useEffect(() => () => stopEverything(), [stopEverything]);

  const downloadCsv = useCallback(() => {
    if (!csv) return;
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "gaze-lab-webeyetrack-results.csv";
    a.click();
    URL.revokeObjectURL(url);
  }, [csv]);

  const start = useCallback(async () => {
    if (cameraState !== "OFF") return;
    setCamera("STARTING");
    setMetrics(null);
    setCsv(null);
    document.body.style.overflow = "hidden"; // prevent accidental scrolling during the test
    try {
      // Lazy, client-only import: tfjs + worker are heavy.
      const mod = await import("webeyetrack");
      const webcamClient = new mod.WebcamClient("webeyetrack-video");
      const proxy = new mod.WebEyeTrackProxy(webcamClient);
      webcamClientRef.current = webcamClient;
      proxyRef.current = proxy;

      sessionRef.current = createLabSession();
      targetIndexRef.current = 0;
      activeRef.current = true;
      setPhaseLabel(`Calibrating — look at ${CALIBRATION_TARGETS[0].name}`);

      proxy.onGazeResults = (gazeResult: any) => {
        if (!activeRef.current || !sessionRef.current) return;
        const pog = gazeResult?.normPog;
        if (!pog || pog.length < 2) return;
        const nx = pog[0] + 0.5; // normalized [0..1]
        const ny = pog[1] + 0.5;
        setRawX(nx);
        setRawY(ny);
        setUpdateCount((c) => c + 1);
        const durations = gazeResult?.durations;
        if (durations && typeof durations.total === "number") {
          setLastInference(`${(durations.total * 1000).toFixed(0)} ms`);
        }
        // smooth dot movement
        const s = smoothedRef.current ?? { x: nx, y: ny };
        smoothedRef.current = { x: s.x + (nx - s.x) * 0.35, y: s.y + (ny - s.y) * 0.35 };
        if (dotRef.current) {
          dotRef.current.style.left = `${smoothedRef.current.x * 100}%`;
          dotRef.current.style.top = `${smoothedRef.current.y * 100}%`;
        }
        // route the sample into the active lab phase
        if (sessionRef.current.phase === "calibrating") {
          addCalibrationSample(sessionRef.current, [pog[0], pog[1]]);
        } else if (sessionRef.current.phase === "validating") {
          addValidationSample(sessionRef.current, [pog[0], pog[1]]);
        }
      };

      // The proxy starts the webcam itself once its worker is ready; confirm
      // the stream actually appeared (denial is swallowed inside the client
      // and surfaced through the video element).
      setPhaseLabel("Waiting for camera and model…");
      const deadline = Date.now() + 20000;
      const wait = () => new Promise((r) => setTimeout(r, 250));
      while (Date.now() < deadline) {
        const video = videoRef.current;
        if (video && video.srcObject && video.readyState >= 2) break;
        await wait();
      }
      const video = videoRef.current;
      if (!video || !video.srcObject) {
        setCamera("ERROR", "Camera could not start. Check permission (allow camera for this site) and try again.");
        stopEverything();
        return;
      }
      setCamera("RUNNING");
      setPhaseLabel(`Calibrating — look at ${CALIBRATION_TARGETS[0].name}`);

      // Phase driver: advance targets on a fixed schedule; sampling happens
      // continuously via onGazeResults.
      const driver = window.setInterval(() => {
        if (!activeRef.current || !sessionRef.current) return;
        const session = sessionRef.current;
        if (session.phase === "calibrating") {
          const done = advanceCalibration(session);
          if (done) {
            setPhaseLabel("Validation — follow the highlighted targets");
            return;
          }
          targetIndexRef.current = session.calibrationIndex;
          setPhaseLabel(`Calibrating — look at ${CALIBRATION_TARGETS[session.calibrationIndex].name}`);
        } else if (session.phase === "validating") {
          const metrics = advanceValidation(session, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          if (metrics) {
            setMetrics(metrics);
            setCsv(toCsv(session.calibrationAverages, metrics));
            setPhaseLabel("Complete");
            activeRef.current = false;
            try {
              webcamClientRef.current?.stopWebcam?.();
            } catch {}
            setCameraState("OFF");
            document.body.style.overflow = "";
            window.clearInterval(driver);
          } else {
            targetIndexRef.current = session.validationIndex;
            setPhaseLabel(`Validating — look at ${VALIDATION_TARGETS[session.validationIndex].name}`);
          }
        }
      }, SAMPLES_PER_TARGET * 42); // ~1 s per target at ~24 fps
    } catch (err) {
      setCamera("ERROR", `Could not start WebEyeTrack: ${String(err).slice(0, 160)}`);
      stopEverything();
    }
  }, [cameraState, setCamera, stopEverything]);

  const currentTarget =
    sessionRef.current && sessionRef.current.phase === "calibrating"
      ? CALIBRATION_TARGETS[sessionRef.current.calibrationIndex]
      : sessionRef.current && sessionRef.current.phase === "validating"
        ? VALIDATION_TARGETS[sessionRef.current.validationIndex]
        : null;

  return (
    <main>
      <header className="navigate-header">
        <p className="vb-hint" style={{ margin: 0 }}>
          <a href="/" className="back-link">
            ← Home
          </a>
        </p>
        <h1 className="navigate-title">WebEyeTrack Gaze Lab</h1>
      </header>

      <div
        role="banner"
        style={{
          margin: "0.75rem",
          padding: "0.9rem",
          border: "3px dashed #b8901f",
          borderRadius: 12,
          background: "#fdf6e3",
        }}
      >
        <strong style={{ fontSize: "1.1rem" }}>GAZE LAB — EXPERIMENTAL</strong>
        <p className="setting-hint" style={{ margin: "0.35rem 0 0" }}>
          Camera processing is local to this test. No camera frames are uploaded.
        </p>
      </div>

      <div className="vb-panel" aria-labelledby="webeyetrack-lab-title">
        <h2 id="webeyetrack-lab-title" className="section-title" style={{ fontSize: "1.25rem" }}>
          WebEyeTrack benchmark (webeyetrack@0.0.2)
        </h2>
        <p className="setting-hint" style={{ marginTop: 0 }}>
          Isolated research page for the WebEyeTrack npm package. This page is
          not connected to PFVB features: no ControlEvents, no Dora, no
          navigation actions are possible here.
        </p>

        <p role="status" aria-live="polite" className="vb-hint">
          Camera: {cameraState}
          {cameraMessage ? ` — ${cameraMessage}` : ""}
        </p>
        <p role="status" aria-live="polite" className="vb-hint">
          Phase: {phaseLabel}
          {currentTarget ? ` (${currentTarget.name})` : ""}
        </p>

        <div className="cta-row" style={{ marginTop: "0.5rem" }}>
          <button
            type="button"
            className="btn-primary"
            onClick={start}
            disabled={cameraState !== "OFF"}
          >
            Start
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={stopEverything}
            disabled={cameraState === "OFF"}
          >
            Stop
          </button>
          {csv && (
            <button type="button" className="btn-secondary" onClick={downloadCsv}>
              Download CSV
            </button>
          )}
        </div>

        <p className="vb-hint" aria-live="polite">
          Raw gaze X: {rawX === null ? "—" : rawX.toFixed(3)} · Y:{" "}
          {rawY === null ? "—" : rawY.toFixed(3)} · updates: {updateCount} ·
          inference: {lastInference}
        </p>

        <div
          style={{
            position: "relative",
            width: "100%",
            maxWidth: 480,
            height: 320,
            margin: "0.75rem auto",
            border: "2px solid #ccc",
            borderRadius: 12,
            overflow: "hidden",
            background: "#111",
          }}
        >
          <video
            id="webeyetrack-video"
            ref={videoRef}
            playsInline
            muted
            autoPlay
            aria-label="Front camera preview (mirrored)"
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              transform: "scaleX(-1)",
              display: cameraState === "OFF" ? "none" : "block",
            }}
          />
          {/* gaze dot — normalized screen coordinates */}
          <div
            ref={dotRef}
            aria-hidden="true"
            style={{
              position: "fixed",
              left: "50%",
              top: "50%",
              width: 40,
              height: 40,
              borderRadius: "50%",
              background: "rgba(30, 200, 90, 0.85)",
              border: "3px solid #fff",
              transform: "translate(-50%, -50%)",
              pointerEvents: "none",
              zIndex: 50,
              display: activeRef.current ? "block" : "none",
            }}
          />
          {currentTarget && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                left: `${currentTarget.x * 100}%`,
                top: `${currentTarget.y * 100}%`,
                transform: "translate(-50%, -50%)",
                width: 72,
                height: 72,
                borderRadius: "50%",
                border: "5px solid #b8901f",
                background: "rgba(253, 246, 227, 0.55)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: "bold",
                color: "#1f4d3f",
              }}
            >
              ◎
            </div>
          )}
        </div>

        {metrics && (
          <section aria-labelledby="gaze-lab-results" style={{ marginTop: "1rem" }}>
            <h2 id="gaze-lab-results" className="section-title" style={{ fontSize: "1.2rem" }}>
              Results
            </h2>
            <p className="vb-hint">
              Calibration: {metrics.count > 0 ? "completed" : "failed"} ·{" "}
              {metrics.count} validation targets
            </p>
            <ul className="welcome-recommendations">
              <li>Mean pixel error: {metrics.meanError.toFixed(1)} px</li>
              <li>Median pixel error: {metrics.medianError.toFixed(1)} px</li>
              <li>Mean X error: {metrics.meanXError.toFixed(1)} px</li>
              <li>Mean Y error: {metrics.meanYError.toFixed(1)} px</li>
              <li>Worst error: {metrics.worstError.toFixed(1)} px</li>
              <li>Within 10% screen distance: {metrics.within10.toFixed(0)}%</li>
              <li>Within 20% screen distance: {metrics.within20.toFixed(0)}%</li>
            </ul>
            <h3 className="settings-group-title">3×3 zone accuracy (hits / total)</h3>
            <table border={1} style={{ borderCollapse: "collapse", margin: "0.5rem 0" }}>
              <tbody>
                {metrics.zoneTotals.map((row, r) => (
                  <tr key={r}>
                    {row.map((total, c) => (
                      <td key={c} style={{ padding: "0.4rem 0.8rem", textAlign: "center" }}>
                        {metrics.zoneHits[r][c]} / {total}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <p className="setting-hint">
          Stop releases the camera and discards all collected data. Nothing is
          stored between sessions.
        </p>
      </div>
    </main>
  );
}
