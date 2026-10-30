/**
 * Returns the backend base URL for use at request time (NOT at module load
 * time). On localhost the Next.js proxy rewrites /api/* → Azure, so same-
 * origin ("") is correct. On Vercel/production the env var is used directly.
 *
 * IMPORTANT: always call this function inside each fetch call, never cache
 * it as a module-level constant, because the module is first evaluated
 * during SSR where window is undefined.
 */
function getBackendUrl(): string {
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  ) {
    return "";
  }
  return process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";
}

export interface GuideServiceSummary {
  id: string;
  name: string;
  name_hi: string;
  description: string;
  documents: string[];
  fee: string;
  total_steps: number;
  sensitive_steps: number;
}

export interface GuideStep {
  n: number;
  title: string;
  detail: string;
  title_hi?: string;
  detail_hi?: string;
  sensitive?: boolean;
  confirm?: boolean;
}

export interface GuideServiceDetail extends GuideServiceSummary {
  portal_url: string;
  documents_hi?: string[];
  steps: GuideStep[];
}

export interface ScreenAnalysis {
  matched_step: number;
  confidence: "high" | "medium" | "low";
  screen_summary: string;
  actions: string[];
  sensitive_warning: string;
  needs_confirmation: boolean;
  next_step_hint: string;
  language: string;
}

async function handle<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.detail ?? `Backend error ${response.status}`);
  }
  return response.json();
}

/** Service picker list — static playbooks, no AI call, works offline of Gemini. */
export async function listGuideServices(): Promise<GuideServiceSummary[]> {
  const response = await fetch(`${getBackendUrl()}/api/guide/services`, {
    signal: AbortSignal.timeout(10000),
  });
  return handle<GuideServiceSummary[]>(response);
}

/** Full playbook for one service. */
export async function getGuideService(
  serviceId: string
): Promise<GuideServiceDetail> {
  const response = await fetch(
    `${getBackendUrl()}/api/guide/services/${encodeURIComponent(serviceId)}`,
    { signal: AbortSignal.timeout(10000) }
  );
  return handle<GuideServiceDetail>(response);
}

/**
 * Send a screenshot/photo of the current portal screen for step-matching.
 * 45s like Ask/Document — one deliberate analysis, not a live loop.
 */
export async function analyzePortalScreen(
  imageBase64: string,
  serviceId: string,
  language: string,
  currentStep: number,
  signal?: AbortSignal
): Promise<ScreenAnalysis> {
  let requestSignal: AbortSignal;
  if (signal) {
    if (typeof AbortSignal.any === "function") {
      requestSignal = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
    } else {
      requestSignal = signal;
    }
  } else {
    requestSignal = AbortSignal.timeout(45000);
  }
  const response = await fetch(`${getBackendUrl()}/api/guide/screen`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_base64: imageBase64,
      service_id: serviceId,
      language,
      current_step: currentStep,
    }),
    signal: requestSignal,
  });
  return handle<ScreenAnalysis>(response);
}
