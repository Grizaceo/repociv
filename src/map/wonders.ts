// ─── RepoCiv — Wonder placement on the world map ────────────────────────────

import { CAPITAL_ID } from './capital.ts';
import { type Axial, spiralCoords } from '../hex.ts';
import { type District, type Building, type World, tileKey } from '../types.ts';
import { listIframeWonders } from '../wonders/manifest.ts';
import type { WonderManifest } from '../wonders/types.ts';

// ─── Wonder placement ───────────────────────────────────────────────────────
export interface WonderPlacement {
  manifest: WonderManifest;
  coord: Axial;
}

/** Assign a hex coordinate to each connected iframe wonder around the capital
 *  (0,0). Deterministic: wonders take successive tiles of an outward spiral in
 *  registry order, so the same set of connected wonders always lands the same
 *  way and goldens stay stable. */
export function assignWonderCoords(wonders: WonderManifest[]): WonderPlacement[] {
  const ring = spiralCoords({ q: 0, r: 0 }, 19).slice(1); // outward, skip center
  const out: WonderPlacement[] = [];
  let cursor = 0;
  for (const manifest of wonders) {
    if (cursor >= ring.length) break;
    out.push({ manifest, coord: ring[cursor++]! });
  }
  return out;
}

/** Build the capital's wonder building + district for one placement. Shared by
 *  world-gen and the runtime sync so both stay in lockstep. */
export function makeWonderEntities(
  manifest: WonderManifest,
  coord: Axial,
): { building: Building; district: District } {
  return {
    building: {
      id: `wonder-${manifest.id}`,
      name: manifest.title,
      type: 'wonder',
      wonderType: manifest.id,
      cityId: CAPITAL_ID,
      progress: 100,
      durationSeconds: 0,
      elapsedSeconds: 0,
      state: 'complete',
    },
    district: {
      id: `district-${manifest.id}`,
      name: manifest.title,
      type: 'wonder',
      coord,
      wonderType: manifest.id,
    },
  };
}

/** Reconcile the live world's capital wonders with the currently-connected
 *  iframe wonders (listIframeWonders). Adds tiles/districts/buildings for newly
 *  connected wonders and reverts tiles for disconnected ones — so a Maravilla
 *  shows up on the map the moment it's connected, without a full reload.
 *  Returns true if anything changed. */
export function syncWorldWonders(world: World): boolean {
  const capital = world.cities.find((c) => c.isCapital);
  if (!capital) return false;

  const placements = assignWonderCoords(listIframeWonders());
  const desired = new Map(placements.map((p) => [p.manifest.id, p]));
  const present = new Set(
    (capital.districts ?? []).filter((d) => d.type === 'wonder').map((d) => d.wonderType),
  );
  let changed = false;

  // Remove wonders no longer connected → revert their tile to plains territory.
  for (const d of (capital.districts ?? []).filter((dd) => dd.type === 'wonder')) {
    if (d.wonderType && !desired.has(d.wonderType)) {
      const t = world.tiles.get(tileKey(d.coord));
      if (t) {
        t.district = undefined;
        t.terrain = 'plains';
      }
      changed = true;
    }
  }
  capital.districts = (capital.districts ?? []).filter(
    (d) => d.type !== 'wonder' || (d.wonderType !== undefined && desired.has(d.wonderType)),
  );
  capital.buildings = (capital.buildings ?? []).filter(
    (b) => b.type !== 'wonder' || (b.wonderType !== undefined && desired.has(b.wonderType)),
  );

  // Add newly connected wonders.
  for (const { manifest, coord } of placements) {
    if (present.has(manifest.id)) continue;
    const { building, district } = makeWonderEntities(manifest, coord);
    capital.districts.push(district);
    capital.buildings.push(building);
    world.tiles.set(tileKey(coord), {
      coord,
      terrain: 'sacred',
      district,
      resources: { gold: 0, science: 3, production: 3 },
      inFog: false,
      revealed: true,
    });
    changed = true;
  }

  capital.wonders = (capital.buildings ?? []).filter((b) => b.type === 'wonder');
  return changed;
}
