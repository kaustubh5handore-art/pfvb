"use client";

import { DangerLevel } from "@/hooks/useVoiceOutput";

interface VoiceAlertProps {
  description: string;
  dangerLevel: DangerLevel;
  language: string;
  latencyMs?: number;
  cached?: boolean;
}

const LEVEL_STYLES: Record<DangerLevel, string> = {
  critical: "alert-critical",
  warning: "alert-warning",
  normal: "alert-normal",
  clear: "alert-clear",
};

const LEVEL_LABELS: Record<DangerLevel, string> = {
  critical: "DANGER",
  warning: "WARNING",
  normal: "OBSTACLE",
  clear: "CLEAR",
};

const LANG_LABELS: Record<string, string> = {
  hindi: "हिन्दी",
  marathi: "मराठी",
  tamil: "தமிழ்",
  english: "English",
};

/**
 * Visual mirror of the spoken alert — extra-large, high-contrast, ARIA-live
 * so screen-reader users get the same cue instantly.
 */
export default function VoiceAlert({
  description,
  dangerLevel,
  language,
  latencyMs,
  cached,
}: VoiceAlertProps) {
  return (
    <div
      className={`alert-banner ${LEVEL_STYLES[dangerLevel]}`}
      role="status"
      aria-live="assertive"
      aria-atomic="true"
    >
      <span className="alert-level">{LEVEL_LABELS[dangerLevel]}</span>
      <p className="alert-text">{description}</p>
      <div className="alert-meta">
        <span>{LANG_LABELS[language] ?? language}</span>
        {typeof latencyMs === "number" && <span>{latencyMs} ms</span>}
        {cached && <span>cached</span>}
      </div>
    </div>
  );
}
