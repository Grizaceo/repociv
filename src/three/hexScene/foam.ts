// ─── RepoCiv — Coast foam spheres ────────────────────────────────────────────────────

import { InstancedMesh, Matrix4, MeshLambertMaterial, SphereGeometry, Vector3 } from 'three';
import { AXIAL_DIRECTIONS, type Axial } from '../../hex.ts';
import { tileKey } from '../../types.ts';
import type { GameState } from '../../game.ts';
import { terrainElevation } from '../../isoHex.ts';
import { HEX_SIZE } from '../../constants.ts';
import { axialToWorld3D, hexCornerAngle3D } from '../axialToWorld3D.ts';
import { _testResetPrevUnrevealed } from '../FogTransition3D.ts';
import { terrainGroup } from './terrainGroup.ts';
import { DIR_TO_EDGE } from './edges.ts';

let foamMesh: InstancedMesh | null = null;
let foamSignature = '';

/** Foam spheres at coast-land edges. */
export function rebuildFoam(state: GameState, _animTime: number): void {
  const tiles = Array.from(state.world.tiles.values());
  const sig = tiles
    .filter((t) => t.terrain === 'ocean' && t.revealed)
    .map((t) => tileKey(t.coord))
    .join(',');
  if (sig === foamSignature) return;
  foamSignature = sig;

  if (foamMesh) {
    terrainGroup.remove(foamMesh);
    foamMesh.geometry.dispose();
    (foamMesh.material as MeshLambertMaterial).dispose();
    foamMesh = null;
  }

  const getTile = (c: Axial) => state.world.tiles.get(tileKey(c));
  // 3 dots per shore edge: full-size at the midpoint, smaller ones offset
  // along the edge tangent — a broken foam line like Civ V's coast, not a
  // string of even beads.
  const foamPositions: Array<{ x: number; y: number; z: number; s: number }> = [];

  for (const tile of state.world.tiles.values()) {
    if (tile.terrain !== 'ocean' || !tile.revealed) continue;
    const elev = terrainElevation(tile.terrain);
    const center = axialToWorld3D(tile.coord.q, tile.coord.r, elev);

    for (let i = 0; i < 6; i++) {
      const d = AXIAL_DIRECTIONS[i]!;
      const neighbor = getTile({ q: tile.coord.q + d.q, r: tile.coord.r + d.r });
      if (!neighbor || neighbor.terrain === 'ocean') continue;

      // Foam at the midpoint of the edge actually facing this neighbor
      const e = DIR_TO_EDGE[i]!;
      const a = hexCornerAngle3D(e);
      const b = hexCornerAngle3D((e + 1) % 6);
      const mx = center.x + (HEX_SIZE * Math.cos(a) + HEX_SIZE * Math.cos(b)) * 0.5;
      const mz = center.z + (HEX_SIZE * Math.sin(a) + HEX_SIZE * Math.sin(b)) * 0.5;
      // Edge tangent (corner a → corner b), for the side dots
      let tx = Math.cos(b) - Math.cos(a);
      let tz = Math.sin(b) - Math.sin(a);
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      foamPositions.push({ x: mx, y: center.y + 1.0, z: mz, s: 1.0 });
      foamPositions.push({
        x: mx + tx * HEX_SIZE * 0.22,
        y: center.y + 1.0,
        z: mz + tz * HEX_SIZE * 0.22,
        s: 0.55,
      });
      foamPositions.push({
        x: mx - tx * HEX_SIZE * 0.22,
        y: center.y + 1.0,
        z: mz - tz * HEX_SIZE * 0.22,
        s: 0.55,
      });
    }
  }

  if (foamPositions.length === 0) return;

  const foamGeom = new SphereGeometry(HEX_SIZE * 0.08, 6, 4);
  const foamMat = new MeshLambertMaterial({
    color: 0xe8f8ff,
    transparent: true,
    opacity: 0.55,
  });
  foamMesh = new InstancedMesh(foamGeom, foamMat, foamPositions.length);
  const m = new Matrix4();
  const fs = new Vector3();
  foamPositions.forEach((pos, i) => {
    fs.set(pos.s, pos.s * 0.8, pos.s);
    m.makeScale(fs.x, fs.y, fs.z);
    m.setPosition(pos.x, pos.y, pos.z);
    foamMesh!.setMatrixAt(i, m);
  });
  foamMesh.instanceMatrix.needsUpdate = true;
  terrainGroup.add(foamMesh);
}

/** Per-frame foam breath: one material-opacity write, allocation-free.
 *  Deterministic under ?freeze (input is animTime). */
export function animateFoamPulse(animTime: number): void {
  if (!foamMesh) return;
  (foamMesh.material as MeshLambertMaterial).opacity = 0.45 + 0.15 * Math.sin(animTime * 1.7);
}

export function disposeFoam(): void {
  if (foamMesh) {
    terrainGroup.remove(foamMesh);
    foamMesh.geometry.dispose();
    (foamMesh.material as MeshLambertMaterial).dispose();
    foamMesh = null;
  }
  foamSignature = '';
}
