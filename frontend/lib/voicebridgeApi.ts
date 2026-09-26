const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";

// 45s rather than a shorter default: gemini-3.6-flash reasons internally
// before responding on harder prompts (dense images, longer complaints),
// which adds real latency on top of normal network/API time. If timeouts
// are still hit on complex images, raise this further rather than assuming
// something is broken.

export interface AskResponse {
  answer: string;
  risk_flag: "low" | "medium" | "high";
}

export interface DocumentResponse {
  guidance: string;
  risk_flag: "low" | "medium" | "high";
}

export interface GrievanceResponse {
  id: string;
  ministry_or_department: string;
  urgency: string;
  subject: string;
  formal_complaint_text: string;
  missing_information: string[];
}

export interface GrievanceHistoryItem extends GrievanceResponse {
  created_at: string;
}

async function handle<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.detail ?? `Backend error ${response.status}`);
  }
  return response.json();
}

export async function askQuestion(text: string, language: string): Promise<AskResponse> {
  const response = await fetch(`${BACKEND_URL}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language }),
    signal: AbortSignal.timeout(45000),
  });
  return handle<AskResponse>(response);
}

export async function readDocument(file: File, language: string): Promise<DocumentResponse> {
  const form = new FormData();
  form.append("file", file);
  form.append("language", language);
  const response = await fetch(`${BACKEND_URL}/api/document`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  return handle<DocumentResponse>(response);
}

export async function fileGrievance(
  spoken_complaint: string,
  language: string,
  session_id: string
): Promise<GrievanceResponse> {
  const response = await fetch(`${BACKEND_URL}/api/grievance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spoken_complaint, language, session_id }),
    signal: AbortSignal.timeout(45000),
  });
  return handle<GrievanceResponse>(response);
}

export async function getGrievanceHistory(session_id: string): Promise<GrievanceHistoryItem[]> {
  // POST by security design: the session credential must not travel in the
  // URL, where access logs and proxies would record it.
  const response = await fetch(`${BACKEND_URL}/api/grievance/history`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id }),
    signal: AbortSignal.timeout(10000),
  });
  return handle<GrievanceHistoryItem[]>(response);
}

/** Stable per-browser session id, shared across VoiceBridge features. */
export function getVoiceBridgeSessionId(): string {
  if (typeof window === "undefined") return "";
  let id = window.localStorage.getItem("voicebridge_session_id");
  if (!id) {
    id = crypto.randomUUID();
    window.localStorage.setItem("voicebridge_session_id", id);
  }
  return id;
}
