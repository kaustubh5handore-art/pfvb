const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";

export type Language = "hindi" | "marathi" | "tamil" | "english";

export interface AnalyzeResponse {
  description: string;
  description_roman?: string;
  danger_level: "critical" | "warning" | "normal" | "clear";
  language: Language;
  cached: boolean;
  response_ms: number;
}

export interface ImpactStats {
  available: boolean;
  total_sessions: number;
  total_events: number;
  by_danger_level: Record<string, number>;
  by_language: Record<string, number>;
  avg_response_ms: number;
}

/** Send a JPEG frame (base64, no prefix) for navigation analysis.
 *  10s timeout, not the 45s used for Ask/Document: this fires every 2s in a
 *  live loop, so a call that's genuinely taking 45s is already useless for
 *  real-time navigation - better to fail fast and let the fallback cue
 *  speak, then try again on the next frame. If failures are frequent,
 *  gemini-3.6-flash's reasoning latency may make this loop unworkable at
 *  its current speed; consider a lighter model via GEMINI_MODEL for this
 *  endpoint specifically (see TROUBLESHOOTING.md).
 */
export async function analyzeFrame(
  imageBase64: string,
  language: Language,
  sessionId: string
): Promise<AnalyzeResponse> {
  if (!imageBase64) throw new Error("Empty frame");

  const response = await fetch(`${BACKEND_URL}/api/navigate/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_base64: imageBase64,
      language,
      session_id: sessionId,
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.detail ?? `Backend error ${response.status}`);
  }
  return response.json();
}

export async function getStats(): Promise<ImpactStats> {
  const response = await fetch(`${BACKEND_URL}/api/analytics/stats`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Backend error ${response.status}`);
  return response.json();
}

export async function checkHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/health`, {
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export interface SpeechAudio {
  audio_base64: string;
  format: string;
}

// Small LRU-ish cache: identical cues (the common case) skip the network.
const ttsCache = new Map<string, SpeechAudio>();
const TTS_CACHE_MAX = 50;

/** Fetch native-speaker audio for a cue (cloud voice). */
export async function synthesizeSpeech(
  text: string,
  language: Language
): Promise<SpeechAudio | null> {
  const key = `${language}:${text}`;
  const cached = ttsCache.get(key);
  if (cached) return cached;

  const response = await fetch(`${BACKEND_URL}/api/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;

  const data = (await response.json()) as SpeechAudio;
  if (ttsCache.size >= TTS_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
  }
  ttsCache.set(key, data);
  return data;
}

/** Probe whether the cloud voice is available (backend 503 = not configured). */
export async function cloudVoiceAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "test", language: "hindi" }),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok || response.status !== 503;
  } catch {
    return false;
  }
}

/** Stable per-browser session id for analytics correlation. */
export function getSessionId(): string {
  if (typeof window === "undefined") return "";
  let id = window.localStorage.getItem("pathfinder_session_id");
  if (!id) {
    id = crypto.randomUUID();
    window.localStorage.setItem("pathfinder_session_id", id);
  }
  return id;
}
