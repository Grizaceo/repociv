// ─── Three.js scene: terrain instancing, lights, territory, sub-groups ─────
import {
  AmbientLight,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  MeshLambertMaterial,
  Scene,
  SphereGeometry,
  Quaternion,
  Vector3,
} from 'three';
import { AXIAL_DIRECTIONS, type Axial } from '../hex.ts';
import { tileKey, type Tile } from '../types.ts';
import type { GameState } from '../game.ts';
import { terrainElevation } from '../isoHex.ts';
import { HEX_SIZE } from '../constants.ts';
import { sharedFlatHexGeometry, sharedHexGeometry } from './hexGeometry.ts';
import { noteTerrainMeshSignature, resetTerrainRevision } from './terrainRevision.ts';
import { axialToWorld3D } from './axialToWorld3D.ts';
import { territoryColorFor } from '../nations.ts';
import { instanceColorForTile } from './FogOfWar3D.ts';
import { HexPicker } from './HexPicker.ts';
import {
  createTerrainMaterial,
  updateTerrainShaderTime,
  updateTerrainShaderAtlas,
  TERRAIN_ATLAS_INDEX,
  SKY_TOP,
  SKY_HORIZON,
  FOG_DENSITY,
} from './terrainShader.ts';
import { loadTerrainAtlas, type LoadedTerrainAtlas } from './TerrainTextureAtlas.ts';
import {
  getTileDecorGroup,
  rebuildTileDecor,
  setDecorVisible,
  clearTileDecor,
} from './TileDecor3D.ts';
import {
  getCityGroup,
  rebuildCityClusters,
  setCitiesVisible,
  clearCityClusters,
  tickCities,
} from './CityCluster3D.ts';
import {
  getUnitGroup,
  rebuildUnits,
  setUnitsVisible,
  clearUnits,
  tickUnits,
} from './UnitMesh3D.ts';
import {
  getUnitPathGroup,
  rebuildUnitPaths,
  setUnitPathsVisible,
  clearUnitPaths,
} from './UnitPathRibbon3D.ts';
import { rebuildMapLabels, getLabelGroup } from './MapLabels3D.ts';
import { rebuildGroundPlane, getGroundMesh, disposeGroundMesh } from './GroundPlane3D.ts';
import {
  getMountainPropsGroup,
  ensureMountainPropsLoad,
  rebuildMountainProps,
  clearMountainProps,
} from './MountainProps3D.ts';
import {
  getForestPropsGroup,
  ensureForestPropsLoad,
  rebuildForestProps,
  clearForestProps,
} from './ForestProps3D.ts';
import {
  getCityPropsGroup,
  ensureCityPropsLoad,
  areCityPropsSettled,
  rebuildCityProps,
  clearCityProps,
} from './CityProps3D.ts';
import {
  getCityWallsGroup,
  ensureCityWallsLoad,
  areCityWallsSettled,
  rebuildCityWalls,
  clearCityWalls,
} from './CityWalls3D.ts';
import { ensureUnitPropsLoad } from './UnitProps3D.ts';
import { getTileFlashGroup, flashTile, tickTileFlash, clearTileFlash } from './TileFlash3D.ts';
import { getTilePopupGroup, clearTilePopup } from './TilePopup3D.ts';
import {
  getFogTransitionGroup,
  updateFogTransition,
  tickFogTransition,
  clearFogTransition,
  _testResetPrevUnrevealed,
} from './FogTransition3D.ts';
import {
  getResourcePropsGroup,
  ensureResourcePropsLoad,
  rebuildResourceProps,
  clearResourceProps,
} from './ResourceProps3D.ts';
import {
  getTerrainScatterGroup,
  ensureTerrainScatterLoad,
  rebuildTerrainScatter,
  clearTerrainScatter,
} from './TerrainScatter3D.ts';
import { getTileYieldsGroup, rebuildTileYields, clearTileYields } from './TileYields3D.ts';
import { getRiverGroup, ensureRiverBridgeLoad, rebuildRivers, clearRivers } from './Rivers3D.ts';
import { createSkyDome, disposeSkyDome } from './SkyDome3D.ts';
import {
  getWonderPropsGroup,
  ensureWonderPropsLoad,
  rebuildWonderProps,
  clearWonderProps,
  setWonderVisible,
} from './WonderProps3D.ts';
import {
  getAmbientLifeGroup,
  rebuildAmbientLife,
  tickAmbientLife,
  disposeAmbientLife,
} from './AmbientLife3D.ts';
import { terrainGroup } from './hexScene/terrainGroup.ts';
export { buildRibbonGeometry } from './hexScene/territory.ts';
import {
  animateTerritoryPulse,
  disposeTerritory,
  rebuildTerritoryLines,
} from './hexScene/territory.ts';
import { disposeShoreline, rebuildShorelineRings } from './hexScene/shoreline.ts';
import { animateFoamPulse, disposeFoam, rebuildFoam } from './hexScene/foam.ts';
import { disposeHexGrid, rebuildHexGrid } from './hexScene/hexGrid.ts';

export interface HexSceneRenderOptions {
  fogEnabled: boolean;
  lod: 'low' | 'medium' | 'high';
  showStructure: boolean;
  showOps: boolean;
  showLabels: boolean;
  animTime: number;
  /** Delta time in seconds since the last frame. Drives per-frame
   *  animations (unit spawn/despawn tweens, idle breath, walk pose)
   *  that progress independently of the dirty-flag rebuilds. */
  dt: number;
}

/** Wonder props are structures first: they follow the `structure` layer. */
export function wonderVisibilityForLayers(opts: Pick<HexSceneRenderOptions, 'showStructure'>): {
  generic: boolean;
} {
  return { generic: opts.showStructure };
}

let terrainMesh: InstancedMesh | null = null;
let fogCoverMesh: InstancedMesh | null = null;
let fogPuffMesh: InstancedMesh | null = null;
let fogCoverSignature = '';
let groundMeshRef: import('three').Mesh | null = null;
let groundSignature = '';
let tileCountSignature = '';
let terrainMaterial: MeshStandardMaterial | null = null;
let sunLight: DirectionalLight | null = null;
let atlasLoadStarted = false;
let loadedTerrainAtlas: LoadedTerrainAtlas | null = null;
let areCityPropsSettledCalled = false;
let areCityWallsSettledCalled = false;

// Fixed late-afternoon sun. Stable position is the whole point: the old
// code re-set sunLight.position every frame and made shadows swim.
const SUN_POSITION = { x: -1659, y: 1377, z: 1056 } as const;

export function createHexWorldScene(): Scene {
  const scene = new Scene();
  scene.background = SKY_TOP.clone();
  scene.fog = new FogExp2(SKY_HORIZON.getHex(), FOG_DENSITY);
  // Gradient sky dome (zenith blue → warm horizon haze); the flat
  // background colour stays underneath as fallback while shaders compile.
  scene.add(createSkyDome());

  // Civ V-style warm afternoon lighting — golden sun, warm ambient.
  // Flat-light budget (ambient + hemi) stays well under the sun so faces
  // actually model; the old 0.55/0.45 vs 1.05 split washed everything out.
  scene.add(new AmbientLight(0xdacfb6, 0.38));
  scene.add(new HemisphereLight(0xb0d8f0, 0x7aaa60, 0.34));
  sunLight = new DirectionalLight(0xffe7bd, 1.3);
  // Fixed angle: updateHexWorldScene only breathes colour/intensity.
  sunLight.position.set(SUN_POSITION.x, SUN_POSITION.y, SUN_POSITION.z);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -2800;
  sunLight.shadow.camera.right = 2800;
  sunLight.shadow.camera.top = 2800;
  sunLight.shadow.camera.bottom = -2800;
  sunLight.shadow.camera.near = 0.1;
  sunLight.shadow.camera.far = 6000;
  // Ortho frustum edits don't take effect until the projection is rebuilt —
  // without this the shadow window stays at the ±5-unit default and the
  // whole world renders unshadowed.
  sunLight.shadow.camera.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.8;
  scene.add(sunLight);
  scene.add(sunLight.target);
  // Soft fill light from opposite side to reduce harsh shadows
  const fillLight = new DirectionalLight(0xd0e8ff, 0.16);
  fillLight.position.set(80, 60, -100);
  scene.add(fillLight);

  scene.add(terrainGroup);
  scene.add(getRiverGroup());
  scene.add(getTileDecorGroup());
  scene.add(getMountainPropsGroup());
  scene.add(getForestPropsGroup());
  scene.add(getCityGroup());
  scene.add(getCityPropsGroup());
  scene.add(getCityWallsGroup());
  scene.add(getResourcePropsGroup());
  scene.add(getTerrainScatterGroup());
  scene.add(getTileYieldsGroup());
  scene.add(getUnitPathGroup());
  scene.add(getUnitGroup());
  scene.add(getTileFlashGroup());
  scene.add(getTilePopupGroup());
  scene.add(getFogTransitionGroup());
  scene.add(getLabelGroup());
  scene.add(getWonderPropsGroup());
  scene.add(getAmbientLifeGroup());

  ensureTerrainAtlasLoad();
  // Props arriving flips areMountainPropsReady(), which participates in the
  // ThreeMapRenderer dirty signature — the next frame rebuilds decor (cones
  // out) and instances the glTF peaks.
  ensureMountainPropsLoad();
  ensureForestPropsLoad();
  ensureCityPropsLoad();
  ensureCityWallsLoad();
  ensureUnitPropsLoad();
  ensureResourcePropsLoad();
  ensureTerrainScatterLoad();
  ensureWonderPropsLoad();
  ensureRiverBridgeLoad();

  return scene;
}

/** Pack all six neighbors' terrain indices into one float, base-8 digit per
 *  AXIAL_DIRECTIONS slot (indices are 0-7, so 6×3 bits = 18 bits — exact in a
 *  float32 mantissa). Directions with no neighbor, or a same-terrain
 *  neighbor, encode the tile's OWN index: the shader skips digits equal to
 *  the tile terrain, so "self" doubles as "no blend on this edge". This
 *  replaced a single dominant-neighbor scalar that blended one texture into
 *  the whole rim — a tile with desert east and forest west smeared the same
 *  biome into both edges. */
export function packNeighborTerrains(
  tile: { coord: Axial; terrain: string },
  getTile: (key: string) => { terrain: string } | undefined,
): number {
  const self = TERRAIN_ATLAS_INDEX[tile.terrain as keyof typeof TERRAIN_ATLAS_INDEX] ?? 0;
  let packed = 0;
  for (let k = AXIAL_DIRECTIONS.length - 1; k >= 0; k--) {
    const d = AXIAL_DIRECTIONS[k]!;
    const n = getTile(tileKey({ q: tile.coord.q + d.q, r: tile.coord.r + d.r }));
    const idx = n
      ? (TERRAIN_ATLAS_INDEX[n.terrain as keyof typeof TERRAIN_ATLAS_INDEX] ?? self)
      : self;
    packed = packed * 8 + idx;
  }
  return packed;
}

function rebuildGround(state: GameState): void {
  const tiles = Array.from(state.world.tiles.values());
  const sig = `${tiles.length}`;
  if (sig === groundSignature && groundMeshRef) return;
  groundSignature = sig;

  if (groundMeshRef) {
    terrainGroup.remove(groundMeshRef);
    groundMeshRef = null;
  }
  rebuildGroundPlane(state);
  const mesh = getGroundMesh();
  if (mesh) {
    groundMeshRef = mesh;
    // Insert at index 0 so ground renders behind tiles
    terrainGroup.add(mesh);
  }
}

function rebuildFogCover(state: GameState): void {
  const unrevealed = Array.from(state.world.tiles.values()).filter((t) => !t.revealed);
  const signature =
    unrevealed.length === 0
      ? 'none'
      : `${unrevealed.length}:${unrevealed.map((t) => tileKey(t.coord)).join(',')}`;

  if (signature === fogCoverSignature && (unrevealed.length === 0 || fogCoverMesh)) return;
  fogCoverSignature = signature;

  if (fogCoverMesh) {
    terrainGroup.remove(fogCoverMesh);
    fogCoverMesh.dispose();
    fogCoverMesh = null;
  }
  if (fogPuffMesh) {
    terrainGroup.remove(fogPuffMesh);
    fogPuffMesh.geometry.dispose();
    (fogPuffMesh.material as MeshLambertMaterial).dispose();
    fogPuffMesh = null;
  }

  if (unrevealed.length === 0) return;

  // Civ V unexplored look: pale cloud cover, not a near-black void. The old
  // 0x2a2a35 slate read as black wedges wherever an unrevealed hill/mountain
  // poked between revealed tiles. Emissive lifts the Lambert side faces so
  // the prism flanks stay cloud-gray instead of going black in shade.
  const mat = new MeshLambertMaterial({
    color: 0xc6cdc9,
    emissive: 0x5a6164,
    transparent: true,
    opacity: 0.93,
  });
  fogCoverMesh = new InstancedMesh(sharedFlatHexGeometry, mat, unrevealed.length);

  const matrix = new Matrix4();
  unrevealed.forEach((tile, i) => {
    const elev = terrainElevation(tile.terrain);
    const pos = axialToWorld3D(tile.coord.q, tile.coord.r, elev);
    pos.y += 0.5;
    matrix.makeTranslation(pos.x, pos.y, pos.z);
    fogCoverMesh!.setMatrixAt(i, matrix);
  });
  fogCoverMesh.instanceMatrix.needsUpdate = true;
  terrainGroup.add(fogCoverMesh);

  // Cloud tops: 3 squashed puffs per unrevealed tile turn the flat prism
  // lid into Civ V's billowing unexplored cover. Hash-deterministic
  // placement (same coords → same puffs → SHA-stable goldens), static —
  // no per-frame cost, the fog reads volumetric from the play camera.
  const puffGeom = new SphereGeometry(HEX_SIZE * 0.3, 8, 6);
  const puffMat = new MeshLambertMaterial({
    color: 0xdde3e1,
    emissive: 0x767d80,
    transparent: true,
    opacity: 0.9,
  });
  const PUFFS = 3;
  fogPuffMesh = new InstancedMesh(puffGeom, puffMat, unrevealed.length * PUFFS);
  const puffSpots: Array<[number, number]> = [
    [-0.18, -0.1],
    [0.2, 0.06],
    [-0.02, 0.2],
  ];
  const pPos = new Vector3();
  const pQuat = new Quaternion();
  const pScl = new Vector3();
  const up = new Vector3(0, 1, 0);
  let pi = 0;
  for (const tile of unrevealed) {
    const elev = terrainElevation(tile.terrain);
    const pos = axialToWorld3D(tile.coord.q, tile.coord.r, elev);
    const h = Math.abs((tile.coord.q * 73856093) ^ (tile.coord.r * 19349663));
    for (let p = 0; p < PUFFS; p++) {
      const [ox, oz] = puffSpots[p]!;
      const jx = (((h >> (p * 2)) % 9) - 4) * 0.015;
      const jz = (((h >> (p * 2 + 3)) % 9) - 4) * 0.015;
      const sc = 0.85 + ((h >> (p + 5)) % 5) * 0.1;
      pPos.set(pos.x + (ox + jx) * HEX_SIZE, pos.y + 2.5, pos.z + (oz + jz) * HEX_SIZE);
      pQuat.setFromAxisAngle(up, ((h + p * 53) % 6) * (Math.PI / 3));
      pScl.set(sc * 1.35, sc * 0.42, sc * 1.0);
      matrix.compose(pPos, pQuat, pScl);
      fogPuffMesh.setMatrixAt(pi++, matrix);
    }
  }
  fogPuffMesh.instanceMatrix.needsUpdate = true;
  terrainGroup.add(fogPuffMesh);
}

/**
 * Signature of the terrain-mesh inputs that need a full rebuild (instance
 * matrix from terrainElevation, instanceTerrain atlas index, packed neighbours,
 * coast masks, ocean depth) instead of a colour-only update. The tile list
 * alone is not enough: painting a hex keeps the keys and the count unchanged,
 * so each tile's terrain is part of the signature — otherwise the fast path
 * below only recolours and the hex keeps its old height and atlas.
 */
export function terrainMeshSignature(tiles: Iterable<Tile>): string {
  let out = '';
  let count = 0;
  for (const tile of tiles) {
    out += `${count === 0 ? '' : ','}${tileKey(tile.coord)}=${tile.terrain}`;
    count++;
  }
  return `${count}:${out}`;
}

function rebuildTerrainMesh(state: GameState, fogEnabled: boolean, picker: HexPicker): void {
  const tiles = Array.from(state.world.tiles.values());
  const signature = terrainMeshSignature(tiles);
  // Bump the shared terrain revision so every layer that sits on the terrain
  // rebuilds its heights. Same signature (the atlas-finished rebuild) keeps it.
  noteTerrainMeshSignature(signature);
  // Colour-only changes (fog, territory, nation tint) keep the same signature
  // and take the cheap path; anything that alters the geometry rebuilds.
  if (signature === tileCountSignature && terrainMesh) {
    tiles.forEach((tile, i) => {
      terrainMesh!.setColorAt(i, instanceColorForTile(tile, fogEnabled));
    });
    if (terrainMesh.instanceColor) terrainMesh.instanceColor.needsUpdate = true;
    // P5: Update city colors for territory fill tint (territory may have changed)
    const cityColorAttr = terrainMesh.geometry.getAttribute('instanceCityColor') as
      InstancedBufferAttribute | undefined;
    if (cityColorAttr) {
      const tileCityColor = new Map<string, [number, number, number]>();
      for (const city of state.world.cities) {
        const c = territoryColorFor(city);
        for (const coord of city.territory) tileCityColor.set(tileKey(coord), c);
        tileCityColor.set(tileKey(city.coord), c);
      }
      tiles.forEach((tile, i) => {
        const cc = tileCityColor.get(tileKey(tile.coord));
        if (cc) {
          cityColorAttr.array[i * 3] = cc[0];
          cityColorAttr.array[i * 3 + 1] = cc[1];
          cityColorAttr.array[i * 3 + 2] = cc[2];
        } else {
          cityColorAttr.array[i * 3] = 1;
          cityColorAttr.array[i * 3 + 1] = 1;
          cityColorAttr.array[i * 3 + 2] = 1;
        }
      });
      cityColorAttr.needsUpdate = true;
    }
    rebuildFogCover(state);
    return;
  }
  tileCountSignature = signature;

  if (terrainMesh) {
    terrainGroup.remove(terrainMesh);
    terrainMesh.dispose();
    terrainMesh = null;
  }

  if (
    !terrainMaterial ||
    !!(terrainMaterial.userData as { atlasBound?: boolean }).atlasBound !==
      !!loadedTerrainAtlas?.texture
  ) {
    if (terrainMaterial) terrainMaterial.dispose();
    terrainMaterial = createTerrainMaterial({
      terrainAtlas: loadedTerrainAtlas?.texture ?? null,
      normalAtlas: loadedTerrainAtlas?.normalTexture ?? null,
      roughnessAtlas: loadedTerrainAtlas?.roughnessTexture ?? null,
    });
    (terrainMaterial.userData as { atlasBound?: boolean }).atlasBound =
      !!loadedTerrainAtlas?.texture;
  }
  // Clone shared geometry so we can safely attach an instanceTerrain attribute
  const clonedGeom = sharedHexGeometry.clone();
  terrainMesh = new InstancedMesh(clonedGeom, terrainMaterial, tiles.length);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = false;

  const terrainIndices = new Float32Array(tiles.length);
  const neighborIndices = new Float32Array(tiles.length);
  const coastMasks = new Float32Array(tiles.length);
  const sideCullMasks = new Float32Array(tiles.length);
  const oceanDepths = new Float32Array(tiles.length);
  const cityColors = new Float32Array(tiles.length * 3);
  const instanceEntries: Array<{ instanceId: number; coord: Axial }> = [];
  const matrix = new Matrix4();

  const getTile = (key: string) => state.world.tiles.get(key);

  // Ocean depth: BFS hops from the nearest coastal water tile, normalized to
  // 0..1 at 3 hops. Drives the Civ V shallow-turquoise → deep-blue gradient
  // (and the specular falloff) in the terrain shader.
  const oceanHops = new Map<string, number>();
  {
    let frontier: Axial[] = [];
    for (const tile of tiles) {
      if (tile.terrain !== 'ocean') continue;
      const coastal = AXIAL_DIRECTIONS.some((d) => {
        const n = getTile(tileKey({ q: tile.coord.q + d.q, r: tile.coord.r + d.r }));
        return n !== undefined && n.terrain !== 'ocean';
      });
      if (coastal) {
        oceanHops.set(tileKey(tile.coord), 0);
        frontier.push(tile.coord);
      }
    }
    while (frontier.length > 0) {
      const next: Axial[] = [];
      for (const c of frontier) {
        const hops = oceanHops.get(tileKey(c))!;
        for (const d of AXIAL_DIRECTIONS) {
          const nc = { q: c.q + d.q, r: c.r + d.r };
          const nk = tileKey(nc);
          const n = getTile(nk);
          if (!n || n.terrain !== 'ocean' || oceanHops.has(nk)) continue;
          oceanHops.set(nk, hops + 1);
          next.push(nc);
        }
      }
      frontier = next;
    }
  }

  // Build tileKey → city color map for territory fill tint (P5)
  const tileCityColor = new Map<string, [number, number, number]>();
  for (const city of state.world.cities) {
    const c = territoryColorFor(city);
    for (const coord of city.territory) {
      tileCityColor.set(tileKey(coord), c);
    }
    // City center tile
    tileCityColor.set(tileKey(city.coord), c);
  }

  tiles.forEach((tile, i) => {
    const elev = terrainElevation(tile.terrain);
    const pos = axialToWorld3D(tile.coord.q, tile.coord.r, elev);
    matrix.makeTranslation(pos.x, pos.y, pos.z);
    terrainMesh!.setMatrixAt(i, matrix);
    terrainMesh!.setColorAt(i, instanceColorForTile(tile, fogEnabled));
    terrainIndices[i] = TERRAIN_ATLAS_INDEX[tile.terrain];
    neighborIndices[i] = packNeighborTerrains(tile, getTile);
    // 6-bit mask (AXIAL_DIRECTIONS order) of edges where ocean meets land —
    // drives the Civ V shoreline foam ring in terrainShader.ts. Both sides
    // of the boundary get their bit so the foam straddles the shared edge.
    let mask = 0;
    const selfOcean = tile.terrain === 'ocean';
    AXIAL_DIRECTIONS.forEach((d, k) => {
      const n = getTile(tileKey({ q: tile.coord.q + d.q, r: tile.coord.r + d.r }));
      if (n && (n.terrain === 'ocean') !== selfOcean) mask |= 1 << k;
    });
    coastMasks[i] = mask;
    // Cull side faces where a neighbor is at the same or higher elevation step,
    // OR where both tiles are land (land-to-land edges ramp their top caps to
    // meet seamlessly in terrainShader.ts, so any internal vertical cliff wall
    // underneath the ramp only risks poking through at 3-tile corners).
    let sideCull = 0;
    const selfLand = tile.terrain !== 'ocean' && tile.terrain !== 'ice';
    AXIAL_DIRECTIONS.forEach((d, k) => {
      const n = getTile(tileKey({ q: tile.coord.q + d.q, r: tile.coord.r + d.r }));
      if (!n) return;
      const nLand = n.terrain !== 'ocean' && n.terrain !== 'ice';
      if (terrainElevation(n.terrain) >= elev || (selfLand && nLand)) {
        sideCull |= 1 << k;
      }
    });
    sideCullMasks[i] = sideCull;
    // Average the integer BFS hop count with the ocean neighbors': raw
    // per-tile hops render as hex-shaped depth bands on the open sea;
    // fractional averages read as one continuous deep→shallow gradient.
    if (tile.terrain === 'ocean') {
      let sum = oceanHops.get(tileKey(tile.coord)) ?? 3;
      let cnt = 1;
      for (const d of AXIAL_DIRECTIONS) {
        const nk = tileKey({ q: tile.coord.q + d.q, r: tile.coord.r + d.r });
        const n = getTile(nk);
        if (n?.terrain === 'ocean') {
          sum += oceanHops.get(nk) ?? 3;
          cnt++;
        }
      }
      oceanDepths[i] = Math.min(1, sum / cnt / 3);
    } else {
      oceanDepths[i] = 0;
    }
    instanceEntries.push({ instanceId: i, coord: tile.coord });
    // P5: Territory fill tint — look up city color for this tile
    const cc = tileCityColor.get(tileKey(tile.coord));
    if (cc) {
      cityColors[i * 3] = cc[0];
      cityColors[i * 3 + 1] = cc[1];
      cityColors[i * 3 + 2] = cc[2];
    } else {
      cityColors[i * 3] = 1;
      cityColors[i * 3 + 1] = 1;
      cityColors[i * 3 + 2] = 1;
    }
  });

  terrainMesh.geometry.setAttribute(
    'instanceTerrain',
    new InstancedBufferAttribute(terrainIndices, 1),
  );
  terrainMesh.geometry.setAttribute(
    'instanceNeighborPacked',
    new InstancedBufferAttribute(neighborIndices, 1),
  );
  terrainMesh.geometry.setAttribute(
    'instanceCoastMask',
    new InstancedBufferAttribute(coastMasks, 1),
  );
  terrainMesh.geometry.setAttribute(
    'instanceSideCullMask',
    new InstancedBufferAttribute(sideCullMasks, 1),
  );
  terrainMesh.geometry.setAttribute(
    'instanceOceanDepth',
    new InstancedBufferAttribute(oceanDepths, 1),
  );
  terrainMesh.geometry.setAttribute(
    'instanceCityColor',
    new InstancedBufferAttribute(cityColors, 3),
  );
  terrainMesh.frustumCulled = false;
  terrainMesh.instanceMatrix.needsUpdate = true;
  if (terrainMesh.instanceColor) terrainMesh.instanceColor.needsUpdate = true;
  terrainGroup.add(terrainMesh);
  picker.setInstanceMap(instanceEntries);
  rebuildFogCover(state);
}

function ensureTerrainAtlasLoad(): void {
  if (atlasLoadStarted) return;
  atlasLoadStarted = true;
  loadTerrainAtlas().then((atlas) => {
    loadedTerrainAtlas = atlas;
    if (atlas) {
      // Try hot-update if shader already compiled
      if (terrainMaterial) {
        updateTerrainShaderAtlas(
          terrainMaterial,
          atlas.texture,
          atlas.normalTexture,
          atlas.roughnessTexture,
        );
      }
      // Always dispose + null so the next rebuild creates a fresh material via
      // createTerrainMaterial({terrainAtlas: atlas.texture, ...}) — this avoids
      // the race where atlas loads before onBeforeCompile fires for the first time.
      if (terrainMaterial) {
        terrainMaterial.dispose();
        terrainMaterial = null;
      }
    }
    // Force rebuild on next updateHexWorldScene by clearing the signature.
    // Also null the mesh so rebuildTerrainMesh can't early-return on the
    // stale untextured mesh — it must recreate with the now-loaded atlas.
    tileCountSignature = '';
    if (terrainMesh) {
      terrainGroup.remove(terrainMesh);
      terrainMesh.dispose();
      terrainMesh = null;
    }
  });
}

export function getTerrainMesh(): InstancedMesh | null {
  return terrainMesh;
}

/** True once the terrain texture atlas finished loading. Participates in the
 *  ThreeMapRenderer dirty signature: the atlas arriving must force a rebuild
 *  (it resets tileCountSignature), otherwise the world stays untextured until
 *  an unrelated state change. Also used by the golden-capture script to wait
 *  for the final visual state. */
export function isTerrainAtlasReady(): boolean {
  return loadedTerrainAtlas !== null;
}

export function updateHexWorldScene(
  scene: Scene,
  state: GameState,
  opts: HexSceneRenderOptions,
  picker: HexPicker,
  stateDirty: boolean = true,
): void {
  if (terrainMaterial) updateTerrainShaderTime(terrainMaterial, opts.animTime);

  if (sunLight) {
    const t = opts.animTime * 0.04;
    const warmth = 0.88 + 0.12 * Math.sin(t);
    // Golden-hour bias: green and especially blue sit lower than before
    // (0.97/0.90) so the low sun reads late-afternoon gold, not noon white.
    // At strategic zoom (lod low/medium) the bias deepens — the world map
    // bathes in late gold like Civ V's continent view — and relaxes when
    // zoomed in so close-up materials stay true to the atlas palette.
    const lodBias = opts.lod === 'low' ? 0.06 : opts.lod === 'medium' ? 0.03 : 0;
    sunLight.color.setRGB(1, (0.94 - lodBias) * warmth, (0.8 - lodBias * 2) * warmth);
    sunLight.intensity = 1.3 + 0.08 * Math.sin(t * 0.6);
  }

  // Shoreline: geometry scan only on dirty frames (its inputs — terrain +
  // revealed — are covered by the world signature); the pulse animation
  // runs every frame, allocation-free. Foam is purely state-driven.
  rebuildShorelineRings(state, opts.animTime, stateDirty);
  animateTerritoryPulse(opts.animTime);
  if (stateDirty) rebuildFoam(state, opts.animTime);
  animateFoamPulse(opts.animTime);
  // Per-frame unit animations (spawn/despawn tweens, idle breath, walk
  // pose, movement tween). Runs every frame regardless of dirty state.
  // The onTileStep callback triggers a yellow tile flash when a unit
  // steps onto a new tile during the movement tween.
  tickUnits(opts.animTime, opts.dt, (q, r, elev) => flashTile(q, r, elev));
  // Per-frame city growth animations (spire rise tween). Invalidates the
  // city signature when a tween is in progress so the next dirty frame
  // rebuilds with updated spire heights.
  tickCities(opts.dt);
  // Per-frame tile flash fade-out. Frozen dt=0 keeps goldens stable.
  tickTileFlash(opts.dt);
  // Per-frame fog transition fade-out + particle animation.
  tickFogTransition(opts.dt);
  // Ambient life (flags, gulls, chimney smoke): animTime-driven so ?freeze
  // pins it; hidden (and skipped) below high LOD.
  tickAmbientLife(opts.animTime, opts.lod);

  // State-driven rebuilds: only when the world actually changed. These
  // are the heavy ones (terrain mesh, ground plane, territory lines,
  // city clusters, units, labels). Skipping them on idle frames is
  // the entire point of the dirty-flag.
  // Exception: if the terrain atlas just loaded (terrainMesh was nulled
  // by ensureTerrainAtlasLoad), we must rebuild even on an idle frame.
  // Same for city/forest/mountain props: their async GLB load settling
  // must trigger a rebuild or the props never get instanced.
  const atlasJustLoaded = !terrainMesh && loadedTerrainAtlas !== null;
  const propsJustLoaded = !areCityPropsSettledCalled && areCityPropsSettled();
  if (propsJustLoaded) areCityPropsSettledCalled = true;
  const wallsJustLoaded = !areCityWallsSettledCalled && areCityWallsSettled();
  if (wallsJustLoaded) areCityWallsSettledCalled = true;
  if (!stateDirty && !atlasJustLoaded && !propsJustLoaded && !wallsJustLoaded) return;
  rebuildTerrainMesh(state, opts.fogEnabled, picker);
  rebuildGround(state);
  // Detect newly-revealed tiles and start fog fade-out transitions +
  // city discovery particle bursts. Must run AFTER rebuildTerrainMesh
  // (which calls rebuildFogCover) so the main fog cover is already updated.
  updateFogTransition(Array.from(state.world.tiles.values()), (key) => state.world.tiles.get(key));
  rebuildTerritoryLines(state, opts.animTime, opts.showStructure, opts.lod);

  setDecorVisible(opts.showStructure || opts.showOps);
  rebuildHexGrid(state, opts.showStructure, opts.lod);
  rebuildTileDecor(Array.from(state.world.tiles.values()), opts.lod, state);
  // Mountain silhouettes are terrain, not toggleable decor — always visible.
  rebuildMountainProps(Array.from(state.world.tiles.values()));
  rebuildForestProps(Array.from(state.world.tiles.values()));
  rebuildResourceProps(Array.from(state.world.tiles.values()));
  rebuildTerrainScatter(Array.from(state.world.tiles.values()));
  rebuildRivers(state.world.tiles);

  setCitiesVisible(opts.showStructure);
  rebuildCityClusters(state.world.cities, (key) => state.world.tiles.get(key), opts.lod);
  rebuildCityProps(state.world.cities, (key) => state.world.tiles.get(key), opts.lod);
  rebuildCityWalls(state.world.cities, (key) => state.world.tiles.get(key), opts.lod);
  rebuildTileYields(Array.from(state.world.tiles.values()), opts.lod, opts.showStructure);

  setUnitsVisible(true);
  rebuildUnits(state.world.units, (key) => state.world.tiles.get(key), state.world.cities);
  setUnitPathsVisible(opts.showOps);
  rebuildUnitPaths(
    state.world.units,
    (key) => state.world.tiles.get(key),
    state.selectedUnit?.id ?? null,
  );

  // Wonder 3D props follow the structure layer — otherwise the 3D map would
  // show a wonder tile with no model on it.
  setWonderVisible(wonderVisibilityForLayers(opts).generic);
  rebuildWonderProps(Array.from(state.world.tiles.values()));

  rebuildAmbientLife(Array.from(state.world.tiles.values()), state.world.cities, (key) =>
    state.world.tiles.get(key),
  );

  rebuildMapLabels(scene, state, opts.lod, opts.showLabels, (key) => state.world.tiles.get(key));
}

export function disposeHexWorldScene(scene: Scene): void {
  clearTileDecor();
  clearMountainProps();
  clearForestProps();
  clearCityProps();
  clearCityWalls();
  clearResourceProps();
  clearTerrainScatter();
  clearTileYields();
  clearRivers();
  clearWonderProps();
  disposeAmbientLife();
  disposeSkyDome();
  clearCityClusters();
  clearUnits();
  clearUnitPaths();
  clearTileFlash();
  clearTilePopup();
  clearFogTransition();
  areCityPropsSettledCalled = false;
  areCityWallsSettledCalled = false;
  // A recreated scene must not inherit the previous one's terrain revision.
  resetTerrainRevision();
  if (terrainMesh) {
    terrainGroup.remove(terrainMesh);
    terrainMesh.dispose();
    terrainMesh = null;
  }
  if (fogCoverMesh) {
    terrainGroup.remove(fogCoverMesh);
    fogCoverMesh.dispose();
    fogCoverMesh = null;
  }
  if (fogPuffMesh) {
    terrainGroup.remove(fogPuffMesh);
    fogPuffMesh.geometry.dispose();
    (fogPuffMesh.material as MeshLambertMaterial).dispose();
    fogPuffMesh = null;
  }
  disposeTerritory();
  disposeShoreline();
  disposeFoam();
  disposeHexGrid();
  // Reset rebuild signatures: a disposed scene must rebuild everything on
  // recreate, even when the world state (and thus each signature) is the
  // same — otherwise toggling render modes leaves ocean/fog/ground empty.
  fogCoverSignature = '';
  groundSignature = '';
  tileCountSignature = '';
  if (groundMeshRef) {
    terrainGroup.remove(groundMeshRef);
    disposeGroundMesh();
    groundMeshRef = null;
  }
  if (terrainMaterial) {
    terrainMaterial.dispose();
    terrainMaterial = null;
  }
  tileCountSignature = '';
  fogCoverSignature = '';
  groundSignature = '';
  scene.clear();
}
