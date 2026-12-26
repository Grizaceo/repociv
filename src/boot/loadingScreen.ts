// ─── RepoCiv — boot loading screen ───────────────────────────────────────────
// The loading screen used to step through six messages, 200 ms each, before
// hiding: 1.2 s of waiting that loaded nothing. Now it hides as soon as boot
// reaches this point. The CSS opacity transition (0.6 s on #loading-screen)
// still fades it out, so the map does not flash in.

/** Matches `transition: opacity 0.6s` on #loading-screen in styles/index.css. */
export const LOADING_FADE_MS = 600;

type ElementLookup = Pick<Document, 'getElementById'>;

/** Fills the bar, fades the loading screen out and removes it from layout. */
export function finishLoadingScreen(doc: ElementLookup = document): void {
  const text = doc.getElementById('loading-text');
  if (text) text.textContent = 'Imperio listo.';
  const fill = doc.getElementById('loading-fill');
  if (fill) fill.style.width = '100%';
  const screen = doc.getElementById('loading-screen');
  if (!screen) return;
  screen.style.opacity = '0';
  screen.style.pointerEvents = 'none';
  setTimeout(() => {
    screen.style.display = 'none';
  }, LOADING_FADE_MS);
}
