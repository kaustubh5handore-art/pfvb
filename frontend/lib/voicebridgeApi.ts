function getBackendUrl(): string {
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  ) {
    return "";
  }
  return process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";
}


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
  /** P1: structured confidence from the document JSON contract
   *  (high|medium|low). Older deployments may omit it — undefined is
   *  treated as "medium" (act with the existing honest behavior). */
  confidence?: "high" | "medium" | "low";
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

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function handle<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new ApiError(response.status, detail?.detail ?? `Backend error ${response.status}`);
  }
  return response.json();
}

/** Plain-language message for a failed document read.
 *
 *  Categories are taken from the verified /api/document contract:
 *  400 unsupported file type and 413 oversize come from
 *  validate_image_upload, 429 covers both the 10/minute rate limit and
 *  Gemini quota exhaustion, 5xx is a server failure; the 45s client cap
 *  surfaces as a DOMException "TimeoutError" that never reaches the
 *  backend. Pure and status-driven — raw exception text, stack traces
 *  and backend detail strings are never shown to the user. */
export function documentErrorMessage(err: unknown, isOnline: boolean): string {
  if (err instanceof ApiError) {
    if (err.status === 400) {
      return "I can only read JPEG, PNG or WEBP photos. Please pick a photo in one of those formats.";
    }
    if (err.status === 413) {
      return "That photo file is too large. Please pick a smaller photo.";
    }
    if (err.status === 429) {
      return "PFVB is at its request limit right now — please try again in a few minutes.";
    }
    if (err.status === 504) {
      return "PFVB took too long to read that document. Please try again.";
    }
    if (err.status >= 500) {
      return "Something went wrong on our side. Please try again in a moment.";
    }
    return "I couldn't read that document. Please try again in better light, with the whole document in frame.";
  }
  // Client-side 45s cap (readDocument's AbortSignal.timeout): the request
  // never completed, so this is a timeout — not an unreadable photo.
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    err.name === "TimeoutError"
  ) {
    return "PFVB took too long to read that document. Please try again.";
  }
  if (!isOnline) {
    return "You're offline. Reading a document needs the internet — on-device tools like captions and SOS still work.";
  }
  if (err instanceof TypeError) {
    // fetch() rejects with TypeError when the network itself fails.
    return "I couldn't reach PFVB. Please check your internet connection and try again.";
  }
  return "I couldn't read that document. Please try again in a moment.";
}

export async function askQuestion(
  text: string,
  language: string,
  signal?: AbortSignal
): Promise<AskResponse> {
  const response = await fetch(`${getBackendUrl()}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language }),
    // Combine the caller's cancel signal with the hard 45s cap.
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000),
  });
  return handle<AskResponse>(response);
}

export async function readDocument(file: File, language: string): Promise<DocumentResponse> {
  const form = new FormData();
  form.append("file", file);
  form.append("language", language);
  const response = await fetch(`${getBackendUrl()}/api/document`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  return handle<DocumentResponse>(response);
}

export async function fileGrievance(
  spoken_complaint: string,
  language: string,
  credentials: SessionCredentials
): Promise<GrievanceResponse> {
  const response = await fetch(`${getBackendUrl()}/api/grievance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      spoken_complaint,
      language,
      session_id: credentials.sessionId,
      session_secret: credentials.sessionSecret,
    }),
    signal: AbortSignal.timeout(45000),
  });
  return handle<GrievanceResponse>(response);
}

export async function getGrievanceHistory(
  credentials: SessionCredentials
): Promise<GrievanceHistoryItem[]> {
  // POST by security design: the session credential must not travel in the
  // URL, where access logs and proxies would record it. Phase B adds the
  // server-issued session_secret to the body — a leaked session_id alone
  // no longer grants access to a session's history.
  const response = await fetch(`${getBackendUrl()}/api/grievance/history`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: credentials.sessionId,
      session_secret: credentials.sessionSecret,
    }),
    signal: AbortSignal.timeout(10000),
  });
  return handle<GrievanceHistoryItem[]>(response);
}

// ---------------------------------------------------------------------------
// Session credential (Phase B)
// ---------------------------------------------------------------------------
//
// The credential is a PAIR stored as one JSON blob in localStorage:
//   sessionId     client-generated UUID, identifier only
//   sessionSecret SERVER-generated 256-bit token, delivered exactly once by
//                 POST /api/session/init; the backend keeps only a one-way
//                 digest, so a leaked sessionId alone grants nothing.
// The secret travels exclusively inside POST bodies — never in URLs, never
// in logs, never in analytics. There is deliberately ONE credential
// mechanism for VoiceBridge; the separate `pathfinder_session_id`
// (frontend/lib/api.ts) is analytics-only and stays secret-free by design.

const SESSION_STORAGE_KEY = "voicebridge_session";

export interface SessionCredentials {
  sessionId: string;
  sessionSecret: string;
}

interface StoredSession {
  sessionId: string;
  sessionSecret: string;
}

function loadStoredSession(): StoredSession | null {
  const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (parsed.sessionId && parsed.sessionSecret) {
      return { sessionId: parsed.sessionId, sessionSecret: parsed.sessionSecret };
    }
  } catch {
    // Corrupt blob — treat as absent and re-establish below.
  }
  return null;
}

async function initSession(sessionId: string): Promise<string> {
  const response = await fetch(`${getBackendUrl()}/api/session/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId }),
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 409) {
    // This session_id is already established and its secret is never
    // re-issued (e.g. a legacy pre-Phase-B session, or a partially cleared
    // store). Signal the caller to rotate to a fresh id.
    throw new Error("SESSION_EXISTS");
  }
  if (!response.ok) {
    throw new Error(`Session init failed (${response.status})`);
  }
  const data = (await response.json()) as { session_secret: string };
  if (!data.session_secret) throw new Error("Session init returned no secret");
  return data.session_secret;
}

/** Establish (or load) the session credential. Idempotent and safe to call
 * before every grievance operation. On 409 the session id is rotated once
 * so the user always ends up with a working, fully-credentialed session. */
export async function ensureSessionCredentials(): Promise<SessionCredentials> {
  if (typeof window === "undefined") throw new Error("No browser session");
  const stored = loadStoredSession();
  if (stored) return stored;

  // Legacy stores kept the bare id under the old key; reuse it as the
  // starting id (the backend rotates us off it if it is already taken).
  let sessionId =
    window.localStorage.getItem("voicebridge_session_id") ?? crypto.randomUUID();
  let sessionSecret: string;
  try {
    sessionSecret = await initSession(sessionId);
  } catch (err) {
    if ((err as Error).message !== "SESSION_EXISTS") throw err;
    // Fresh, fully-credentialed session; the old id is abandoned (its
    // server-side data, if any, was never accessible without its secret).
    sessionId = crypto.randomUUID();
    sessionSecret = await initSession(sessionId);
  }
  const established: StoredSession = { sessionId, sessionSecret };
  window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(established));
  return established;
}
