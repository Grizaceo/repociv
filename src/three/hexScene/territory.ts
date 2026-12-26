// ─── RepoCiv — Territory borders: Civ V culture ribbons per city ─────────────────────

import {
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  BufferGeometry,
  Float32BufferAttribute,
  Color,
} from 'three';
import { AXIAL_DIRECTIONS, type Axial } from '../../hex.ts';
import { tileKey } from '../../types.ts';
import { type GameState } from '../../game.ts';
import { terrainElevation } from '../../isoHex.ts';
import { HEX_SIZE } from '../../constants.ts';
import { terrainRevision } from '../terrainRevision.ts';
import { axialToWorld3D, hexCornerAngle3D } from '../axialToWorld3D.ts';
import { terrainSurfaceY } from '../terrainSurfaceY.ts';
import { territoryColorFor } from '../../nations.ts';
import { _testResetPrevUnrevealed } from '../FogTransition3D.ts';
import { terrainGroup } from './terrainGroup.ts';
import { DIR_TO_EDGE } from './edges.ts';

// Per-city territory borders. Each entry is one ribbon Mesh (a flat colored
// band lying on the terrain) with that city's color — Civ V's glowing culture
// borders. WebGL caps line width at 1px, so LineSegments borders were
// invisible at strategic zoom; ribbons are real geometry that read at any
// distance. Caps at 50 cities; beyond that, falls back to single-color.
let territoryBorders: Mesh[] = [];
// Dirty-flag for the borders: they depend on territory shape, per-city colour,
// capital flag, the structure-layer toggle, and LOD — but NOT on unit movement,
// which also flips the global signature. Without this gate every unit step
// rebuilt all border geometry. Mirrors shorelineSignature.
let territorySignature = '';

function clearTerritoryLines(): void {
  for (const mesh of territoryBorders) {
    terrainGroup.remove(mesh);
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  territoryBorders = [];
}

export function animateTerritoryPulse(animTime: number): void {
  if (territoryBorders.length === 0) return;
  const pulse = 0.9 + 0.07 * Math.sin(animTime * 2.2);
  for (const mesh of territoryBorders) {
    const mat = mesh.material as MeshBasicMaterial;
    const baseOpacity = (mat.userData.baseOpacity as number) ?? 0.5;
    mat.opacity = baseOpacity * pulse;
  }
}

// ── Civ V culture-border ribbon ────────────────────────────────────────────
// Borders are flat bands lying on the terrain, not 1px lines. Each boundary
// edge becomes a quad biased slightly INTO the owner's territory (Civ V's
// border hugs the inside of the frontier). A wider additive-blended glow band
// underneath gives the signature neon halo.
const BORDER_BAND_W = HEX_SIZE * 0.1;

interface BorderEdge {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  cx: number;
  cz: number;
  y: number;
  y2?: number;
  /** Mitre-extend this end (default true). False where the edge continues
   *  collinearly into the next piece (a split edge's midpoint): extending
   *  both halves there overlapped them by a full band width, and the
   *  transparent band blended twice into a darker patch. */
  extendStart?: boolean;
  extendEnd?: boolean;
}

/** Build a ribbon (in XZ, following each edge's y..y2 slope) from boundary edges.
 *  `width` is the band thickness; `inset` shifts the band toward the tile
 *  centre so it reads as the owner's inner frontier. Ends are mitre-extended
 *  by half-width (unless extendStart/extendEnd say otherwise) so consecutive
 *  segments close the corner gaps. */
export function buildRibbonGeometry(
  edges: BorderEdge[],
  width: number,
  inset: number,
): BufferGeometry {
  // Pre-sized: 2 triangles × 3 verts × 3 coords = 18 floats per edge.
  const pos = new Float32Array(edges.length * 18);
  const hw = width * 0.5;
  let o = 0;
  for (const e of edges) {
    const y1 = e.y;
    const y2 = e.y2 ?? e.y;
    let tx = e.x2 - e.x1;
    let tz = e.z2 - e.z1;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    // Edge normal in XZ; flip so it points toward the tile centre (inward).
    let nx = -tz;
    let nz = tx;
    const midx = (e.x1 + e.x2) * 0.5;
    const midz = (e.z1 + e.z2) * 0.5;
    if (nx * (e.cx - midx) + nz * (e.cz - midz) < 0) {
      nx = -nx;
      nz = -nz;
    }
    // Mitre-extend the ends along the tangent so corners don't gap.
    const ext1 = e.extendStart === false ? 0 : hw;
    const ext2 = e.extendEnd === false ? 0 : hw;
    const ax = e.x1 - tx * ext1;
    const az = e.z1 - tz * ext1;
    const bx = e.x2 + tx * ext2;
    const bz = e.z2 + tz * ext2;
    // Band spans [inset - hw, inset + hw] along the inward normal.
    const o1 = inset - hw;
    const o2 = inset + hw;
    const p1x = ax + nx * o1,
      p1z = az + nz * o1;
    const p2x = ax + nx * o2,
      p2z = az + nz * o2;
    const p3x = bx + nx * o2,
      p3z = bz + nz * o2;
    const p4x = bx + nx * o1,
      p4z = bz + nz * o1;
    pos[o++] = p1x;
    pos[o++] = y1;
    pos[o++] = p1z;
    pos[o++] = p2x;
    pos[o++] = y1;
    pos[o++] = p2z;
    pos[o++] = p3x;
    pos[o++] = y2;
    pos[o++] = p3z;
    pos[o++] = p1x;
    pos[o++] = y1;
    pos[o++] = p1z;
    pos[o++] = p3x;
    pos[o++] = y2;
    pos[o++] = p3z;
    pos[o++] = p4x;
    pos[o++] = y2;
    pos[o++] = p4z;
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new Float32BufferAttribute(pos, 3));
  return geom;
}

/** Add a thin culture-border band. No additive glow — it read as neon UI
 *  overlay on the terrain and fought the ground for depth. */
export function addBorderRibbon(edges: BorderEdge[], color: Color, bandOpacity: number): void {
  if (edges.length === 0) return;

  // Thinner band, fully inside the owner's frontier: with inset >= half-width
  // the span [inset-hw, inset+hw] starts at +0.6 (never negative = no overhang
  // into the neighbour's tile), so each civ paints only its own side of the
  // seam. Civ V borders hug the inside edge, they don't straddle it.
  const w = BORDER_BAND_W * 0.7;
  const bandGeom = buildRibbonGeometry(edges, w, w * 0.5 + HEX_SIZE * 0.012);
  const bandMat = new MeshBasicMaterial({
    color,
    transparent: true,
    opacity: bandOpacity,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    side: DoubleSide,
    fog: true,
    toneMapped: false,
  });
  bandMat.userData.baseOpacity = bandOpacity;
  const bandMesh = new Mesh(bandGeom, bandMat);
  bandMesh.renderOrder = 3;
  bandMesh.frustumCulled = false;
  terrainGroup.add(bandMesh);
  territoryBorders.push(bandMesh);
}

export function rebuildTerritoryLines(
  state: GameState,
  _animTime: number,
  visible: boolean,
  lod: 'low' | 'medium' | 'high',
): void {
  // Signature gate: skip the full clear+regroup+rebuild on dirty frames where
  // only unit positions changed (the common case). Granularity matches the
  // global world signature (per-city coord + territory size), plus colour,
  // capital, the visible toggle and LOD — everything border geometry reads.
  // The terrain revision covers the height the border sits at (painting does
  // not change any city input).
  const sig =
    `t${terrainRevision()}:` +
    (visible
      ? `${lod}:` +
        state.world.cities
          .map((c) => {
            const color = territoryColorFor(c);
            return `${tileKey(c.coord)};${c.territory.length};${c.isCapital ? 1 : 0};${color
              .map((v) => v.toFixed(3))
              .join(',')}`;
          })
          .join('|')
      : 'hidden');
  if (sig === territorySignature) return;
  territorySignature = sig;

  clearTerritoryLines();
  if (!visible || lod !== 'high') return;

  const getTile = (c: Axial) => state.world.tiles.get(tileKey(c));
  const cities = state.world.cities.filter((c) => c.territory.length > 0);

  // Collect the boundary edges of a city's territory as flat ribbon segments.
  const collectEdges = (
    territory: Axial[],
    inTerritory: Set<string>,
    yOff: number,
  ): BorderEdge[] => {
    const edges: BorderEdge[] = [];
    for (const coord of territory) {
      const tile = getTile(coord);
      const elev = tile ? terrainElevation(tile.terrain) : 0;
      const center = axialToWorld3D(coord.q, coord.r, elev);
      for (let d = 0; d < 6; d++) {
        const nKey = tileKey({
          q: coord.q + AXIAL_DIRECTIONS[d]!.q,
          r: coord.r + AXIAL_DIRECTIONS[d]!.r,
        });
        // Outline each city against its own frontier: draw an edge only where
        // the city's territory meets a tile it doesn't own. Ribbons render at
        // high LOD only, so the merged-empire (low-LOD) outline path is gone.
        if (inTerritory.has(nKey)) continue;
        const e = DIR_TO_EDGE[d]!;
        const a1 = hexCornerAngle3D(e);
        const a2 = hexCornerAngle3D((e + 1) % 6);
        const x1 = center.x + HEX_SIZE * Math.cos(a1);
        const z1 = center.z + HEX_SIZE * Math.sin(a1);
        const x2 = center.x + HEX_SIZE * Math.cos(a2);
        const z2 = center.z + HEX_SIZE * Math.sin(a2);
        const mx = (x1 + x2) * 0.5;
        const mz = (z1 + z2) * 0.5;
        const getTileByKey = (k: string) => state.world.tiles.get(k);
        // Sample at the inset band radius (~0.92) for both corners and the
        // edge midpoint, then emit two half-edges so the ribbon follows the
        // terrain slope continuously from corner 1 → midpoint → corner 2.
        const insetFrac = 0.92;
        const y1 = tile
          ? terrainSurfaceY(
              tile,
              (x1 - center.x) * insetFrac,
              (z1 - center.z) * insetFrac,
              getTileByKey,
            ) +
            1.4 +
            yOff
          : center.y + 1.4 + yOff;
        const ym = tile
          ? terrainSurfaceY(
              tile,
              (mx - center.x) * insetFrac,
              (mz - center.z) * insetFrac,
              getTileByKey,
            ) +
            1.4 +
            yOff
          : center.y + 1.4 + yOff;
        const y2 = tile
          ? terrainSurfaceY(
              tile,
              (x2 - center.x) * insetFrac,
              (z2 - center.z) * insetFrac,
              getTileByKey,
            ) +
            1.4 +
            yOff
          : center.y + 1.4 + yOff;
        edges.push(
          { x1, z1, x2: mx, z2: mz, cx: center.x, cz: center.z, y: y1, y2: ym, extendEnd: false },
          { x1: mx, z1: mz, x2, z2, cx: center.x, cz: center.z, y: ym, y2, extendStart: false },
        );
      }
    }
    return edges;
  };

  // Group boundary edges by render colour, then emit one merged ribbon per
  // colour. This keeps the border draw-call count bounded (≈palette size +
  // capitals) no matter how many cities — a real workspace has dozens, and
  // the old per-city path fell back to a single flat gold past 50, throwing
  // away every civ colour. Capitals form their own brighter group.
  interface BorderGroup {
    color: Color;
    capital: boolean;
    edges: BorderEdge[];
  }
  const groups = new Map<string, BorderGroup>();
  cities.forEach((city, cityIdx) => {
    const inTerritory = new Set(city.territory.map((c) => tileKey(c)));
    // Tiny per-city y stagger so two same-colour empires sharing a frontier
    // don't z-fight once their edges land in the same merged geometry. Wraps
    // at 64 (well above realistic same-colour city counts) so the cumulative
    // lift stays sub-0.4u and never separates a ribbon from its terrain.
    const edges = collectEdges(city.territory, inTerritory, (cityIdx % 64) * 0.006);
    if (edges.length === 0) return;
    const cc = territoryColorFor(city); // nation colour wins over the city colour
    const color = new Color(cc[0], cc[1], cc[2]);
    if (city.isCapital) color.lerp(new Color(1, 1, 1), 0.18);
    const key = `${city.isCapital ? 'cap' : 'c'}:${color.getHexString()}`;
    let g = groups.get(key);
    if (!g) {
      g = { color, capital: Boolean(city.isCapital), edges: [] };
      groups.set(key, g);
    }
    for (const e of edges) g.edges.push(e);
  });

  for (const g of groups.values()) {
    // Raised alongside the palette desaturation (see CITY_PALETTE): at the old
    // opacities a muted hue drops below the terrain's own value noise and
    // ownership stops reading. Higher alpha on a muted colour is still not neon.
    const baseOpacity = g.capital ? (lod === 'high' ? 0.74 : 0.62) : lod === 'high' ? 0.6 : 0.5;
    addBorderRibbon(g.edges, g.color, baseOpacity);
  }
}

export function disposeTerritory(): void {
  clearTerritoryLines();
  territorySignature = '';
}
