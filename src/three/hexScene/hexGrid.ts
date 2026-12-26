// ─── RepoCiv — Faint hex grid lines (structure layer) ────────────────────────────────

import { LineSegments, LineBasicMaterial, BufferGeometry, Float32BufferAttribute } from 'three';
import { AXIAL_DIRECTIONS, type Axial } from '../../hex.ts';
import { tileKey } from '../../types.ts';
import type { GameState } from '../../game.ts';
import { terrainElevation } from '../../isoHex.ts';
import { HEX_SIZE } from '../../constants.ts';
import { terrainRevision } from '../terrainRevision.ts';
import { axialToWorld3D, hexCornerAngle3D, TILE_HEIGHT } from '../axialToWorld3D.ts';
import { _testResetPrevUnrevealed } from '../FogTransition3D.ts';
import { terrainGroup } from './terrainGroup.ts';
import { DIR_TO_EDGE } from './edges.ts';

let hexGridLines: LineSegments | null = null;
let hexGridSignature = '';

/** Civ V-style subtle hex grid: very faint white lines on revealed tile edges.
 *  Visible only when showStructure is true (layer toggle). Low LOD thins it further. */
export function rebuildHexGrid(
  state: GameState,
  visible: boolean,
  lod: 'low' | 'medium' | 'high',
): void {
  const tiles = Array.from(state.world.tiles.values());
  // The grid sits on the terrain: a painted hex needs its lines re-seated.
  const sig = `t${terrainRevision()}:${visible}:${lod}:${tiles.filter((t) => t.revealed).length}`;
  if (sig === hexGridSignature && hexGridLines) return;
  hexGridSignature = sig;

  if (hexGridLines) {
    terrainGroup.remove(hexGridLines);
    hexGridLines.geometry.dispose();
    (hexGridLines.material as LineBasicMaterial).dispose();
    hexGridLines = null;
  }
  if (!visible) return;

  // Civ V grid = actual hex outlines. The old implementation pushed
  // center-to-center segments — a triangular lattice crossing every tile
  // face, which read as seams on flat ocean. Draw each tile's real edges
  // instead, deduped so interior edges render once.
  const segments: number[] = [];
  const drawn = new Set<string>();
  const getTile = (c: Axial) => state.world.tiles.get(tileKey(c));

  for (const tile of tiles) {
    if (!tile.revealed) continue;
    const elev = terrainElevation(tile.terrain);
    const center = axialToWorld3D(tile.coord.q, tile.coord.r, elev);
    for (let d = 0; d < 6; d++) {
      const nCoord = {
        q: tile.coord.q + AXIAL_DIRECTIONS[d]!.q,
        r: tile.coord.r + AXIAL_DIRECTIONS[d]!.r,
      };
      const nKey = tileKey(nCoord);
      const selfKey = tileKey(tile.coord);
      const ek = selfKey < nKey ? `${selfKey}|${nKey}` : `${nKey}|${selfKey}`;
      if (drawn.has(ek)) continue;
      drawn.add(ek);
      const n = getTile(nCoord);
      // Open sea reads as one continuous surface in Civ V — drawing the
      // grid there was the strongest "tiled jelly" cue on the ocean. Keep
      // the grid on land and along the coastline.
      if (tile.terrain === 'ocean' && (!n || n.terrain === 'ocean')) continue;
      // Lines sit on the higher tile's top so steps don't bury them.
      const nElev = n ? terrainElevation(n.terrain) : elev;
      const y = Math.max(elev, nElev) * TILE_HEIGHT + 1.5;
      const e = DIR_TO_EDGE[d]!;
      const a1 = hexCornerAngle3D(e);
      const a2 = hexCornerAngle3D((e + 1) % 6);
      segments.push(
        center.x + HEX_SIZE * Math.cos(a1),
        y,
        center.z + HEX_SIZE * Math.sin(a1),
        center.x + HEX_SIZE * Math.cos(a2),
        y,
        center.z + HEX_SIZE * Math.sin(a2),
      );
    }
  }

  if (segments.length === 0) return;

  const geom = new BufferGeometry();
  geom.setAttribute('position', new Float32BufferAttribute(segments, 3));
  const mat = new LineBasicMaterial({
    // Warm-dark groove, not cold white: a faint earth-dark line reads as a
    // recessed seam UNDER the paint — Civ V's lattice that ties tiles together.
    //
    // The old opacities (0.10/0.07/0.035) were tuned by eye against a darker
    // build and are invisible on the current terrain: a hex map you cannot
    // count hexes on. These read as a seam without becoming a wireframe.
    // Low LOD stays faint on purpose — at that zoom a hex is a few pixels and
    // a stronger line turns into moire.
    color: 0x3a2f22,
    transparent: true,
    opacity: lod === 'high' ? 0.3 : lod === 'medium' ? 0.2 : 0.08,
    linewidth: 1,
  });
  hexGridLines = new LineSegments(geom, mat);
  terrainGroup.add(hexGridLines);
}

export function disposeHexGrid(): void {
  if (hexGridLines) {
    terrainGroup.remove(hexGridLines);
    hexGridLines.geometry.dispose();
    (hexGridLines.material as LineBasicMaterial).dispose();
    hexGridLines = null;
  }
  hexGridSignature = '';
}
