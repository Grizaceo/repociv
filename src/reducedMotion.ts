// ─── RepoCiv — "reduce motion" preference, read cheaply ──────────────────────
// window.matchMedia() builds a new MediaQueryList on every call. The map asked
// it once per forest / coast / sacred tile per frame; one list kept here
// answers the same question (its `matches` stays live when the OS setting
// changes) without that per-call cost.

let query: MediaQueryList | null | undefined;

export function prefersReducedMotion(): boolean {
  if (query === undefined) {
    query =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
  }
  return query?.matches ?? false;
}

/** Tests only: forget the cached list so a new window stub is read. */
export function resetReducedMotionCache(): void {
  query = undefined;
}
