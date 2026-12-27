// Renderer camera helpers: world-bounds framing, ?cam= URL camera, keyboard pan

import { axialToPixel } from '../hex.ts';
import { HEX_SIZE } from '../constants.ts';
import type { Renderer } from '../renderer.ts';

export function focusOnWorldBounds(r: Renderer): void {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const tile of r.state.world.tiles.values()) {
    const pos = axialToPixel(tile.coord, HEX_SIZE);
    minX = Math.min(minX, pos.x);
    maxX = Math.max(maxX, pos.x);
    minY = Math.min(minY, pos.y);
    maxY = Math.max(maxY, pos.y);
  }
  if (!Number.isFinite(minX)) return;
  r.cam.x = (minX + maxX) / 2;
  r.cam.y = (minY + maxY) / 2;
}

export function applyCameraFromUrl(r: Renderer): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('cam');
  if (raw) {
    const parts = raw.split(',');
    if (parts[0] === 'auto') {
      // `?cam=auto,<zoom>` keeps the app's own (deterministic) centering
      // and overrides only the zoom — the golden captures use r so
      // they don't need to know the world centroid for a given seed.
      const zoom = Number(parts[1]);
      if (Number.isFinite(zoom) && zoom > 0) {
        r.setCamera(r.cam.x, r.cam.y, zoom);
      }
    } else {
      const nums = parts.map((s) => Number(s.trim()));
      const x = nums[0];
      const y = nums[1];
      const zoom = nums[2];
      if (
        x !== undefined &&
        y !== undefined &&
        zoom !== undefined &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(zoom) &&
        zoom > 0
      ) {
        r.setCamera(x, y, zoom);
      }
    }
  }
  // `?freeze=<seconds>` pins animTime to a constant. Without it, the
  // SHA-exact golden comparison depends on capture-timing jitter:
  // shoreline pulse, sun arc, and territory shimmer all read animTime.
  const freezeRaw = params.get('freeze');
  if (freezeRaw !== null) {
    const t = Number(freezeRaw);
    r._frozenAnimTime = Number.isFinite(t) && t >= 0 ? t : 0;
    r.animTime = r._frozenAnimTime;
  }
}

export function applyKeyboardPan(r: Renderer, dt: number): void {
  if (r.panDirs.size === 0) return;
  const baseSpeed = 520; // px/s at zoom=1
  const speed = r._panFast ? baseSpeed * 1.8 : baseSpeed;
  let dx = 0;
  let dy = 0;
  if (r.panDirs.has('left')) dx -= 1;
  if (r.panDirs.has('right')) dx += 1;
  if (r.panDirs.has('up')) dy -= 1;
  if (r.panDirs.has('down')) dy += 1;
  if (dx !== 0 && dy !== 0) {
    const inv = Math.SQRT1_2;
    dx *= inv;
    dy *= inv;
  }
  const px = dx * speed * dt;
  const py = dy * speed * dt;
  if (r.state.viewMode === 'local') {
    r.localR?.panBy(px, py);
  } else {
    r.cam.x += px / r.cam.zoom;
    r.cam.y += py / r.cam.zoom;
  }
}
