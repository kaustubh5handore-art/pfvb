const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";

export interface CurrencyResult {
  kind: string;
  denomination: string;
  spoken: string;
  confidence: "high" | "medium" | "low";
  language: string;
}

/** Identify an Indian banknote from a JPEG photo (multipart, like Document). */
export async function identifyCurrency(
  file: Blob,
  language: string
): Promise<CurrencyResult> {
  const form = new FormData();
  form.append("file", file, "note.jpg");
  form.append("language", language);
  form.append("kind", "currency");
  const response = await fetch(`${BACKEND_URL}/api/identify`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.detail ?? `Backend error ${response.status}`);
  }
  return response.json();
}
