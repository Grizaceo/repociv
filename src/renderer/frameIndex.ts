// ─── RepoCiv — per-frame lookups for the macro map ───────────────────────────
// The frame used to ask the same questions inside its loops: "is this city
// building something?" once per tile (tiles × buildings), and "how many
// detachments does this agent have?" once per agent (agents²). Both answers
// are built once per frame here, in one pass each. Pure: no DOM, no canvas.

import type { Building, Unit, World } from '../types.ts';
import type { Camera } from '../hex.ts';

export interface FrameIndex {
  /** First building of each city that is under construction (same pick as a `find`). */
  activeBuildingByCity: Map<string, Building>;
  /** Ephemeral (detachment) children per parent unit id. */
  ephemeralChildCount: Map<string, number>;
  /**
   * Detachments shown on the map: per parent, the first {@link MAX_DRAWN_DETACHMENTS}
   * awake ones in world order (Renderer._shouldDrawEphemeralOnMap's rule).
   */
  drawnEphemeral: Set<string>;
}

export const MAX_DRAWN_DETACHMENTS = 5;

/** Same answer as Renderer._shouldDrawEphemeralOnMap, from the index. */
export function shouldDrawOnMap(idx: FrameIndex, unit: Unit): boolean {
  if (!unit.ephemeral || !unit.parentUnitId) return true;
  return idx.drawnEphemeral.has(unit.id);
}

export function buildFrameIndex(world: Pick<World, 'buildings' | 'units'>): FrameIndex {
  const activeBuildingByCity = new Map<string, Building>();
  for (const b of world.buildings) {
    if (b.state === 'building' && !activeBuildingByCity.has(b.cityId)) {
      activeBuildingByCity.set(b.cityId, b);
    }
  }
  const ephemeralChildCount = new Map<string, number>();
  const awakeShown = new Map<string, number>();
  const drawnEphemeral = new Set<string>();
  for (const u of world.units as readonly Unit[]) {
    if (!u.ephemeral || !u.parentUnitId) continue;
    ephemeralChildCount.set(u.parentUnitId, (ephemeralChildCount.get(u.parentUnitId) ?? 0) + 1);
    if (u.state === 'sleeping') continue;
    const n = awakeShown.get(u.parentUnitId) ?? 0;
    if (n < MAX_DRAWN_DETACHMENTS) drawnEphemeral.add(u.id);
    awakeShown.set(u.parentUnitId, n + 1);
  }
  return { activeBuildingByCity, ephemeralChildCount, drawnEphemeral };
}

export interface WorldRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * The part of the world the 2D canvas shows, grown by `margin` world pixels.
 * Mirrors the frame's transform: translate(cx, cy) · scale(zoom) · translate(-x, -y).
 */
export function visibleWorldRect(
  cam: Pick<Camera, 'x' | 'y' | 'cx' | 'cy' | 'zoom'>,
  width: number,
  height: number,
  margin: number,
): WorldRect {
  const zoom = cam.zoom > 0 ? cam.zoom : 1;
  return {
    minX: cam.x - cam.cx / zoom - margin,
    maxX: cam.x + (width - cam.cx) / zoom + margin,
    minY: cam.y - cam.cy / zoom - margin,
    maxY: cam.y + (height - cam.cy) / zoom + margin,
  };
}

export function inRect(rect: WorldRect, x: number, y: number): boolean {
  return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
}
