// ─── RepoCiv — 3D tile flash, loaded lazily with the WebGL renderer ───────
// Filled in by Renderer.ensureThreeMap so Three.js stays in its own lazy chunk;
// it stays null (a no-op) until WebGL is active.

export const threeOverlays: {
  tileFlash: typeof import('../three/TileFlash3D.ts') | null;
} = { tileFlash: null };
