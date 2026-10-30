/**
 * Returns the backend base URL for use at request time.
 * In the browser (typeof window !== "undefined"), returns "" (same-origin)
 * so all client requests use Next.js same-origin `/api/*` rewrites on:
 *   - localhost development
 *   - Vercel Preview deployments
 *   - Vercel Production deployment
 *
 * This avoids cross-origin browser requests directly to Azure App Service,
 * eliminating CORS failures on Vercel Preview subdomains.
 *
 * During server-side rendering (SSR), window is undefined, so it returns
 * process.env.NEXT_PUBLIC_BACKEND_URL for server-to-server calls.
 */
export function getBackendUrl(): string {
  if (typeof window !== "undefined") {
    return "";
  }
  return process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000";
}
