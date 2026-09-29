/**
 * Route-level loading state — announced to screen readers, respects the
 * sensory/reduce-motion settings (plain surface, no shimmer).
 */
export default function Loading() {
  return (
    <main aria-busy="true">
      <span className="visually-hidden" role="status">
        Loading.
      </span>
      <div className="skeleton" style={{ minHeight: "220px", borderRadius: 12 }} />
    </main>
  );
}
