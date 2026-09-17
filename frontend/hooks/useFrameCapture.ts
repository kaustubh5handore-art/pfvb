"use client";

import { useCallback, useEffect, useRef } from "react";

const CAPTURE_INTERVAL_MS = 2000;
const FRAME_WIDTH = 640;
const FRAME_HEIGHT = 480;
const JPEG_QUALITY = 0.7;

/**
 * Captures a JPEG frame from a video element every 2 seconds.
 * Only captures while the document is visible; stops on unmount.
 * The callback receives a base64-encoded JPEG (no data: prefix).
 */
export function useFrameCapture(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  onFrame: (imageBase64: string) => void,
  enabled: boolean
) {
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const captureFrame = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = FRAME_WIDTH;
    canvas.height = FRAME_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, FRAME_WIDTH, FRAME_HEIGHT);
    const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    // Strip the "data:image/jpeg;base64," prefix before sending.
    return dataUrl.substring(dataUrl.indexOf(",") + 1) || null;
  }, [videoRef]);

  useEffect(() => {
    if (!enabled) return;

    const interval = window.setInterval(() => {
      // No background processing — only capture when the tab is visible.
      if (document.visibilityState !== "visible") return;
      const frame = captureFrame();
      if (frame) onFrameRef.current(frame);
    }, CAPTURE_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);
    };
  }, [enabled, captureFrame]);

  return { captureFrame };
}
