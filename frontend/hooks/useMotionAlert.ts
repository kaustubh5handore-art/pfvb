"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/**
 * useMotionAlert - a fast, local, non-AI "something is rushing toward you"
 * detector that runs continuously between the normal 2-second Gemini
 * analysis cycle. Pure classical signal processing (frame differencing +
 * an adaptive statistical threshold) - no model, no training, no API call,
 * so it reacts in ~250ms instead of waiting up to 2s + a Gemini round trip.
 *
 * This is intentionally NOT trying to identify *what* the object is - it
 * only says "something moved suddenly in your path, be careful right now."
 * The regular Gemini cycle still runs immediately after and gives the real
 * description ("RUKO! Gaadi aa rahi hai"). Treating this as a generic
 * early-warning layer rather than a replacement is what makes it honest
 * and safe to combine with the existing system - it doesn't claim to know
 * more than it does.
 */

const TICK_MS = 250;
const SAMPLE_WIDTH = 40;
const SAMPLE_HEIGHT = 30;
const ROLLING_WINDOW = 15;
const SPIKE_STD_MULTIPLIER = 3.0;
const MIN_ABSOLUTE_SCORE = 25.0;
const DEBOUNCE_TICKS = 6;

function buildWeightMask(width: number, height: number): Float32Array {
  const mask = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const verticalWeight = y < height * 0.4 ? 0.3 + 0.7 * (y / (height * 0.4)) : 1.0;
    for (let x = 0; x < width; x++) {
      const centerDistance = Math.abs(x - width / 2) / (width / 2);
      const horizontalWeight = 1.0 - 0.5 * centerDistance;
      mask[y * width + x] = verticalWeight * horizontalWeight;
    }
  }
  return mask;
}

export interface MotionAlertOptions {
  onAlert: () => void;
  enabled: boolean;
}

export function useMotionAlert(
  videoRef: RefObject<HTMLVideoElement>,
  { onAlert, enabled }: MotionAlertOptions
) {
  const [currentScore, setCurrentScore] = useState(0);
  const [lastAlertAt, setLastAlertAt] = useState<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevFrameRef = useRef<Uint8ClampedArray | null>(null);
  const historyRef = useRef<number[]>([]);
  const tickCountRef = useRef(0);
  const lastAlertTickRef = useRef(-999);
  const weightMaskRef = useRef<Float32Array | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const runTick = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;

    if (!canvasRef.current) {
      canvasRef.current = document.createElement("canvas");
      canvasRef.current.width = SAMPLE_WIDTH;
      canvasRef.current.height = SAMPLE_HEIGHT;
    }
    if (!weightMaskRef.current) {
      weightMaskRef.current = buildWeightMask(SAMPLE_WIDTH, SAMPLE_HEIGHT);
    }

    const ctx = canvasRef.current.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const frame = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;

    const gray = new Uint8ClampedArray(SAMPLE_WIDTH * SAMPLE_HEIGHT);
    for (let i = 0; i < gray.length; i++) {
      const r = frame[i * 4];
      const g = frame[i * 4 + 1];
      const b = frame[i * 4 + 2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    const prev = prevFrameRef.current;
    prevFrameRef.current = gray;

    if (!prev) return;

    const mask = weightMaskRef.current;
    let weightedSum = 0;
    for (let i = 0; i < gray.length; i++) {
      const diff = Math.abs(gray[i] - prev[i]);
      weightedSum += diff * mask[i];
    }
    const score = weightedSum / (SAMPLE_WIDTH * SAMPLE_HEIGHT);
    setCurrentScore(score);

    const history = historyRef.current;
    tickCountRef.current += 1;

    if (history.length >= 3) {
      const mean = history.reduce((a, b) => a + b, 0) / history.length;
      const variance = history.reduce((a, b) => a + (b - mean) ** 2, 0) / history.length;
      const std = Math.sqrt(variance);
      const threshold = mean + SPIKE_STD_MULTIPLIER * std;

      const isSpike = score > threshold && score > MIN_ABSOLUTE_SCORE;
      const ticksSinceLastAlert = tickCountRef.current - lastAlertTickRef.current;

      if (isSpike && ticksSinceLastAlert >= DEBOUNCE_TICKS) {
        lastAlertTickRef.current = tickCountRef.current;
        setLastAlertAt(Date.now());
        onAlert();
      }
    }

    history.push(score);
    if (history.length > ROLLING_WINDOW) history.shift();
  }, [videoRef, onAlert]);

  useEffect(() => {
    if (!enabled) {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
      prevFrameRef.current = null;
      historyRef.current = [];
      tickCountRef.current = 0;
      lastAlertTickRef.current = -999;
      return;
    }
    intervalRef.current = setInterval(runTick, TICK_MS);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [enabled, runTick]);

  return { currentScore, lastAlertAt };
}
