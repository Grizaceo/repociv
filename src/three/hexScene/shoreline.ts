// ─── RepoCiv — Shoreline rings with an in-place pulse ────────────────────────────────

import { LineSegments, LineBasicMaterial, BufferGeometry, Float32BufferAttribute } from 'three';
import { AXIAL_DIRECTIONS, type Axial } from '../../hex.ts';
import { tileKey } from '../../types.ts';
import type { GameState } from '../../game.ts';
import { terrainElevation } from '../../isoHex.ts';
import { HEX_SIZE } from '../../constants.ts';
import { axialToWorld3D, hexCornerAngle3D } from '../axialToWorld3D.ts';
import { _testResetPrevUnrevealed } from '../FogTransition3D.ts';
import { terrainGroup } from './terrainGroup.ts';

let shorelineRings: LineSegments | null = null;
let shorelineSignature = '';
// Per-vertex base data for the in-place pulse: [cx, cy, cz, ux, uz] × vertex.
// The pulse scales each ring around its own tile center; scaling the whole
// LineSegments object would drift rings toward/away from the world origin.
let shorelineBase: Float32Array | null = null;

/** Shoreline rings: rebuild geometry only when ocean tiles change.
 *  Per-frame pulse writes vertex positions in place, avoiding allocations.
 *  The tile scan + signature build allocate, so they only run on dirty
 *  frames — the world signature already covers terrain/revealed changes. */
export function rebuildShorelineRings(state: GameState, animTime: number, stateDirty = true): void {
  if (!stateDirty) {
    animateShorelinePulse(animTime);
    return;
  }
  const tiles = Array.from(state.world.tiles.values());
  const getTile = (c: Axial) => state.world.tiles.get(tileKey(c));

  // Check which ocean tiles have land neighbors (need shoreline display)
  const shorelineTiles = tiles.filter((t) => {
    if (t.terrain !== 'ocean' || !t.revealed) return false;
    const neighbors = AXIAL_DIRECTIONS.map((d) =>
      getTile({ q: t.coord.q + d.q, r: t.coord.r + d.r }),
    );
    return neighbors.some((n) => n && n.terrain !== 'ocean');
  });
  const shorelineSig = shorelineTiles.map((t) => tileKey(t.coord)).join(',');

  // Geometry rebuild only when shoreline composition changes
  if (shorelineSig !== shorelineSignature) {
    shorelineSignature = shorelineSig;

    if (shorelineRings) {
      terrainGroup.remove(shorelineRings);
      shorelineRings.geometry.dispose();
      (shorelineRings.material as LineBasicMaterial).dispose();
      shorelineRings = null;
      shorelineBase = null;
    }

    if (shorelineTiles.length === 0) return;

    const segments: number[] = [];
    const base: number[] = [];
    for (const tile of shorelineTiles) {
      const elev = terrainElevation(tile.terrain);
      const center = axialToWorld3D(tile.coord.q, tile.coord.r, elev);
      for (let i = 0; i < 6; i++) {
        const a = hexCornerAngle3D(i);
        const b = hexCornerAngle3D((i + 1) % 6);
        // x/z are filled in by the per-frame pulse below; cache each
        // vertex's ring center + unit offset so the update is in-place.
        segments.push(center.x, center.y + 1.2, center.z, center.x, center.y + 1.2, center.z);
        base.push(center.x, center.y + 1.2, center.z, Math.cos(a), Math.sin(a));
        base.push(center.x, center.y + 1.2, center.z, Math.cos(b), Math.sin(b));
      }
    }

    const geom = new BufferGeometry();
    geom.setAttribute('position', new Float32BufferAttribute(segments, 3));
    const mat = new LineBasicMaterial({
      color: 0x96dcff,
      transparent: true,
      opacity: 0.35,
    });
    shorelineBase = new Float32Array(base);
    shorelineRings = new LineSegments(geom, mat);
    terrainGroup.add(shorelineRings);
  }

  animateShorelinePulse(animTime);
}

/** Per-frame pulse: write vertex x/z in place (no allocations). Each ring
 *  scales around its own tile center — matching the original per-tile
 *  `r = HEX_SIZE * pulse * 0.82` look. Scaling the whole LineSegments
 *  object instead would drift rings toward/away from the world origin. */
function animateShorelinePulse(animTime: number): void {
  if (!shorelineRings || !shorelineBase) return;
  const pulse = 0.88 + 0.08 * Math.sin(animTime * 2);
  const r = HEX_SIZE * 0.82 * pulse;
  const posAttr = shorelineRings.geometry.getAttribute('position') as Float32BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const vertexCount = arr.length / 3;
  for (let v = 0; v < vertexCount; v++) {
    const b = v * 5;
    arr[v * 3] = shorelineBase[b]! + shorelineBase[b + 3]! * r;
    arr[v * 3 + 2] = shorelineBase[b + 2]! + shorelineBase[b + 4]! * r;
  }
  posAttr.needsUpdate = true;
}

export function disposeShoreline(): void {
  if (shorelineRings) {
    terrainGroup.remove(shorelineRings);
    shorelineRings.geometry.dispose();
    (shorelineRings.material as LineBasicMaterial).dispose();
    shorelineRings = null;
  }
  shorelineBase = null;
  shorelineSignature = '';
}
