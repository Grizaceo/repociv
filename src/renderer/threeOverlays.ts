// ─── RepoCiv — 3D tile overlays, loaded lazily with the WebGL renderer ───────
// Filled in by Renderer.ensureThreeMap so Three.js stays in its own lazy chunk;
// both stay null (no-ops) until WebGL is active.

export const threeOverlays: {
  tilePopup: typeof import('../three/TilePopup3D.ts') | null;
  tileFlash: typeof import('../three/TileFlash3D.ts') | null;
} = { tilePopup: null, tileFlash: null };
