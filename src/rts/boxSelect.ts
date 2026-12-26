// ─── RepoCiv — Box select (RTS) ───────────────────────────────────────────────
// Ctrl+drag draws a rectangle; every visible agent whose hex centre lands in
// it joins the multi-selection. Plain drag stays camera pan and Shift+drag
// stays the area directive, so nothing existing changes meaning.

import type { Unit } from '../types.ts';

export interface ScreenBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Ids of the visible units whose screen point falls inside the box, nearest to its start first. */
export function unitsInBox(
  units: readonly Unit[],
  toScreen: (unit: Unit) => { x: number; y: number } | null,
  box: ScreenBox,
): string[] {
  const minX = Math.min(box.x0, box.x1);
  const maxX = Math.max(box.x0, box.x1);
  const minY = Math.min(box.y0, box.y1);
  const maxY = Math.max(box.y0, box.y1);
  const hits: Array<{ id: string; d: number }> = [];
  for (const u of units) {
    if (u.hidden) continue;
    const p = toScreen(u);
    if (!p) continue;
    if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
    hits.push({ id: u.id, d: (p.x - box.x0) ** 2 + (p.y - box.y0) ** 2 });
  }
  hits.sort((a, b) => a.d - b.d || a.id.localeCompare(b.id));
  return hits.map((h) => h.id);
}

/** True when the pointer moved enough to count as a box, not a click. */
export function isBoxDrag(box: ScreenBox, minPx = 6): boolean {
  return Math.abs(box.x1 - box.x0) >= minPx || Math.abs(box.y1 - box.y0) >= minPx;
}
