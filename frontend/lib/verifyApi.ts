const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";

export interface FaceVerifyResult {
  same_person: boolean;
  confidence: "high" | "medium" | "low";
  note: string;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(",");
  const mime = head.match(/:(.*?);/)?.[1] ?? "image/jpeg";
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

/** Compare the stored enrollment photo with a fresh capture (both JPEG data URLs). */
export async function verifyFace(
  enrollDataUrl: string,
  currentDataUrl: string
): Promise<FaceVerifyResult> {
  const form = new FormData();
  form.append("enroll_image", dataUrlToBlob(enrollDataUrl), "enroll.jpg");
  form.append("current_image", dataUrlToBlob(currentDataUrl), "current.jpg");
  const response = await fetch(`${BACKEND_URL}/api/verify/face`, {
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
