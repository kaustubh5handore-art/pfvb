import Link from "next/link";

export default function NotFound() {
  return (
    <main className="not-found-page">
      <p className="nf-code" aria-hidden="true">
        404
      </p>
      <h1>This path is not clear.</h1>
      <p className="nf-sub">The page you asked for does not exist.</p>
      <Link href="/" className="btn-primary btn-large">
        ← Back to safety
      </Link>
    </main>
  );
}
