"use client";

import { useEffect, useRef, useState } from "react";

import {
  acquireCameraOwnership,
  releaseCameraOwnership,
} from "@/lib/control/cameraOwnership";

interface CameraFeedProps {
  onReady: (video: HTMLVideoElement) => void;
  onError: (message: string) => void;
}

/**
 * WebRTC rear-camera feed. Requests the environment-facing camera and hands
 * the live video element to the parent once streaming.
 *
 * The camera claim is registered in the explicit ownership registry
 * (lib/control/cameraOwnership.ts): while this feed streams, Gesture Control
 * (front camera) is refused — and if Gesture Control holds the camera, this
 * feed reports an honest error instead of silently stealing the stream.
 */
export default function CameraFeed({ onReady, onError }: CameraFeedProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<"starting" | "live" | "error">("starting");

  useEffect(() => {
    let cancelled = false;

    async function startCamera() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (!acquireCameraOwnership("pathfinder-navigate", "rear")) {
          stream.getTracks().forEach((track) => track.stop());
          if (!cancelled) {
            setStatus("error");
            onError("The camera is in use by Gesture Control. Stop gesture control and try again.");
          }
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
          setStatus("live");
          onReady(video);
        }
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission denied. Please allow camera access and try again."
            : "Could not start the camera. Check that no other app is using it.";
        onError(message);
      }
    }

    const mediaDevices =
      typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (mediaDevices && typeof mediaDevices.getUserMedia === "function") {
      startCamera();
    } else {
      setStatus("error");
      onError("Camera is not supported in this browser.");
    }

    return () => {
      cancelled = true;
      releaseCameraOwnership("pathfinder-navigate");
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="camera-frame" role="region" aria-label="Live camera feed">
      <video
        ref={videoRef}
        className="camera-video"
        playsInline
        muted
        autoPlay
        aria-label="Rear camera view of the path ahead"
      />
      {status !== "live" && (
        <div className="camera-overlay" role="status">
          {status === "starting" ? "Starting camera…" : "Camera unavailable"}
        </div>
      )}
    </div>
  );
}
