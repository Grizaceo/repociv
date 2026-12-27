// ─── RepoCiv — Territories, roads and city add/move/remove on a live world ──

import {
  type Axial,
  axialDistance,
  axialNeighbours,
  axialAdd,
  axialEquals,
  axialSub,
  axialRange,
} from '../hex.ts';
import { type Terrain, type Tile, type City, type World, tileKey } from '../types.ts';
import { loadManualLayout, updateManualRepoCoord } from '../manualLayout.ts';
import { aStarPath, invalidatePathCache } from '../pathfinding.ts';
import {
  clearHexTerrain,
  findPlacedCityEntry,
  placeCity,
  setHexTerrain,
  terrainOverrideFor,
} from '../mapEdits.ts';
import type { ScannedRepo } from './repoSelection.ts';
import { inferTerrain, terrainWithActivity } from './terrain.ts';
import type { MovedCityPersist } from './editOps.ts';

// ─── Voronoi Territory Partitioning (Civilization-style) ─────────────────────
export function recalculateAllTerritories(world: World): void {
  const { cities } = world;
  if (cities.length === 0) return;

  const coordToCities = new Map<string, { coord: Axial; cityIndices: number[] }>();

  // Collect all unique coordinates in range 2 of any city
  for (let i = 0; i < cities.length; i++) {
    const city = cities[i]!;
    const rangeCoords = axialRange(city.coord, 2);
    for (const c of rangeCoords) {
      const key = tileKey(c);
      // A hex erased with the editor is not on the map: it must not come back
      // into a territory (the border would be drawn around the hole).
      if (!world.tiles.has(key)) continue;
      if (!coordToCities.has(key)) {
        coordToCities.set(key, { coord: c, cityIndices: [] });
      }
      coordToCities.get(key)!.cityIndices.push(i);
    }
  }

  const newTerritories = Array.from({ length: cities.length }, () => [] as Axial[]);

  // Assign each coordinate to the nearest city center (Voronoi partition)
  for (const { coord, cityIndices } of coordToCities.values()) {
    let bestIndex = -1;
    let minDist = Infinity;

    for (const idx of cityIndices) {
      const city = cities[idx]!;
      const dist = axialDistance(coord, city.coord);
      if (dist < minDist) {
        minDist = dist;
        bestIndex = idx;
      } else if (dist === minDist) {
        // Consistent tie-breaker: capital first, then by ID
        if (city.isCapital) {
          bestIndex = idx;
          minDist = dist;
        } else if (bestIndex === -1 || cities[bestIndex]!.isCapital) {
          // keep previous or let capital override if it just matched
        } else if (city.id < cities[bestIndex]!.id) {
          bestIndex = idx;
        }
      }
    }

    if (bestIndex !== -1) {
      newTerritories[bestIndex]!.push(coord);
    }
  }

  // Update city territories, filtering out their districts
  for (let i = 0; i < cities.length; i++) {
    const city = cities[i]!;
    city.territory = newTerritories[i]!.filter(
      (c) => !city.districts.some((d) => d.coord.q === c.q && d.coord.r === c.r),
    );
  }
}

// ─── Reconnect disconnected cities (dynamic + initial generation) ────────────
export async function reconnectCities(world: World): Promise<void> {
  const { tiles, cities } = world;
  const capitalCity = cities.find((c) => c.isCapital) ?? cities[0];
  if (!capitalCity) return;

  const connectedKeys = new Set<string>();
  const queue: Axial[] = [capitalCity.coord];
  connectedKeys.add(tileKey(capitalCity.coord));

  // BFS to find all tiles connected to the capital
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const nb of axialNeighbours(current)) {
      const key = tileKey(nb);
      if (connectedKeys.has(key)) continue;
      const tile = tiles.get(key);
      if (!tile) continue;
      // Check if tile is part of any city's territory or is a city itself
      const isConnectedTile = cities.some(
        (c) =>
          (c.coord.q === nb.q && c.coord.r === nb.r) || // city itself
          c.territory.some((t) => t.q === nb.q && t.r === nb.r), // territory tile
      );
      if (isConnectedTile) {
        connectedKeys.add(key);
        queue.push(nb);
      }
    }
  }

  // Find disconnected cities and process them
  for (const city of cities) {
    if (city.isCapital) continue;
    if (connectedKeys.has(tileKey(city.coord))) continue;

    // Disconnected city: find nearest connected city
    let nearestConnectedCity: City | null = null;
    let minDist = Infinity;
    for (const connectedCity of cities) {
      if (connectedCity === city) continue;
      if (!connectedKeys.has(tileKey(connectedCity.coord))) continue;
      const dist = axialDistance(city.coord, connectedCity.coord);
      if (dist < minDist) {
        minDist = dist;
        nearestConnectedCity = connectedCity;
      }
    }

    if (!nearestConnectedCity) continue;

    // Compute A* path from disconnected city to nearest connected city
    const path = aStarPath(city.coord, nearestConnectedCity.coord, world, 'hero');
    if (path.length === 0) continue;

    // Fetch folder structure for the disconnected city's repo
    let folderStructure: string[] = [];
    try {
      const repoId = city.repoPath ?? city.id;
      const res = await fetch(`/api/files/${encodeURIComponent(repoId)}`);
      if (res.ok) {
        const data = (await res.json()) as { files: string[] };
        // Extract unique top-level folders
        const folders = new Set<string>();
        for (const f of data.files) {
          const slash = f.indexOf('/');
          if (slash > 0) folders.add(f.slice(0, slash));
        }
        folderStructure = Array.from(folders);
      }
    } catch {
      /* ignore */
    }

    // Set intermediate tiles: terrain = 'plains', add folder structure
    for (const coord of path) {
      const key = tileKey(coord);
      let tile = tiles.get(key);
      if (!tile) {
        // Create new tile if it doesn't exist
        tile = {
          coord,
          terrain: 'plains',
          resources: { gold: 0, science: 0, production: 0 },
          inFog: false,
          revealed: true,
          folderStructure: folderStructure.length > 0 ? folderStructure : undefined,
        };
        tiles.set(key, tile);
      } else {
        tile.terrain = 'plains';
        tile.inFog = false;
        tile.revealed = true;
        if (folderStructure.length > 0) tile.folderStructure = folderStructure;
      }
    }
  }

  // Clear path cache since tiles changed
  invalidatePathCache();
}

// ─── Per-city territory color palette ─────────────────────────────────
/** Vivid, evenly-hued Civ V player colors — saturated enough that the
 *  culture-border ribbons read as distinct empires against golden-hour
 *  terrain, not as roads. RGB 0-1. The old palette clustered three warm
 *  tones (orange/amber/gold) that were hard to tell apart and blended
 *  into tan terrain. */
// Heraldic, not screen-primary. These drive the culture-border ribbons and the
// city flags, both of which render UNLIT and with `toneMapped: false` — they
// bypass the tone curve every other surface goes through, so a saturated value
// here lands on the map at full strength and reads as a debug quad rather than
// a banner. Pulled ~30% off saturation and into the warm-earth value range of
// the terrain, keeping ten separable hues so cities stay tellable apart.
const CITY_PALETTE: [number, number, number][] = [
  [0.29, 0.44, 0.72], // azul heráldico
  [0.78, 0.3, 0.28], // rojo óxido
  [0.24, 0.58, 0.55], // verdemar
  [0.51, 0.36, 0.63], // púrpura apagado
  [0.85, 0.53, 0.24], // ámbar quemado
  [0.36, 0.6, 0.34], // verde bandera
  [0.79, 0.44, 0.55], // rosa palo
  [0.87, 0.72, 0.33], // oro viejo
  [0.33, 0.63, 0.76], // celeste
  [0.6, 0.66, 0.32], // oliva
];

/** Deterministic per-city color from a hash of the city id. FNV-1a + an
 *  avalanche step distributes near-identical ids (repos that share a long
 *  path prefix) across the palette far better than the old djb2 `% n`,
 *  which collided three sibling repos onto one color. */
export function cityColorFromId(id: string): [number, number, number] {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash = (hash ^ (hash >>> 13)) >>> 0;
  return CITY_PALETTE[hash % CITY_PALETTE.length]!;
}

// ─── Dynamic city add/remove helpers ────────────────────────────────
export function addCityToWorld(
  world: World,
  repo: ScannedRepo & { terrain?: Terrain; science?: number; production?: number },
  coord: Axial,
): City {
  const city: City = {
    id: repo.path,
    name: repo.name,
    coord,
    repoPath: repo.repoPath ?? repo.path,
    population: repo.population,
    territory: [], // recalculated below
    districts: [],
    buildings: [],
    isCapital: false,
    color: cityColorFromId(repo.path),
  };
  world.cities.push(city);
  // Add city tile to world.tiles
  world.tiles.set(tileKey(coord), {
    coord,
    // Sin terreno explícito: lenguaje+actividad si hay extensiones reales;
    // plains cuando el repo no trae datos (contrato histórico del editor).
    terrain:
      repo.terrain ??
      (Object.keys(repo.extensions).length > 0
        ? terrainWithActivity(inferTerrain(repo.extensions), repo.lastCommitDays)
        : 'plains'),
    city,
    resources: { gold: repo.gold, science: repo.science ?? 0, production: repo.production ?? 0 },
    inFog: false,
    revealed: true,
  });
  recalculateAllTerritories(world);
  return city;
}

export function removeCityFromWorld(world: World, cityRef: string): boolean {
  const idx = world.cities.findIndex(
    (c) => c.name === cityRef || c.id === cityRef || c.repoPath === cityRef,
  );
  if (idx === -1) return false;
  const [city] = world.cities.splice(idx, 1);
  const removed = city!;
  // The hex stays on the map with its terrain: deleting it left a permanent
  // hole, live and after a reload.
  const cityTile = world.tiles.get(tileKey(removed.coord));
  if (cityTile?.city === removed) cityTile.city = undefined;
  // The districts belong to the city: free their tiles so their labels stop
  // drawing and the editor can erase or reuse them.
  for (const district of removed.districts) {
    const tile = world.tiles.get(tileKey(district.coord));
    if (tile?.district?.id === district.id) tile.district = undefined;
  }
  // The vacated hexes pass to the neighbouring cities.
  recalculateAllTerritories(world);
  // Remove any units on this city
  world.units = world.units.filter((u) => tileKey(u.coord) !== tileKey(removed.coord));
  return true;
}

/** Hex keys this city currently occupies (center + district tiles). */
function cityOccupiedKeys(city: City): Set<string> {
  const keys = new Set<string>([tileKey(city.coord)]);
  for (const d of city.districts) keys.add(tileKey(d.coord));
  return keys;
}

/** Destination hexes after moving `city` so its center lands on `targetCoord`. */
export function relocateTargetHexes(city: City, targetCoord: Axial): Axial[] {
  const delta = axialSub(targetCoord, city.coord);
  const out: Axial[] = [targetCoord];
  for (const d of city.districts) out.push(axialAdd(d.coord, delta));
  return out;
}

export function resolveRepoPathForCity(city: City, fallback: string | null): string | null {
  if (fallback) return fallback;
  if (city.repoPath) return city.repoPath;
  const store = loadManualLayout();
  const hit = store.entries.find((e) => e.repoPath === city.id || e.repoName === city.name);
  return hit?.repoFsPath ?? hit?.repoPath ?? null;
}

/**
 * Whether the city can move its footprint (center + shifted districts) onto the map.
 * Vacating hexes are allowed; foreign cities, foreign districts, ocean, or blocking units fail.
 */
export function canRelocateCityTo(world: World, city: City, targetCoord: Axial): boolean {
  if (axialEquals(city.coord, targetCoord)) return false;

  const delta = axialSub(targetCoord, city.coord);
  for (const d of city.districts) {
    const nd = axialAdd(d.coord, delta);
    // District cannot land on the city center hex (still occupied until relocate runs).
    if (axialEquals(nd, city.coord)) return false;
    // District cannot share the destination hex with the city tile.
    if (axialEquals(nd, targetCoord)) return false;
  }

  const sources = cityOccupiedKeys(city);
  const targets = relocateTargetHexes(city, targetCoord);
  const seen = new Set<string>();
  for (const t of targets) {
    const k = tileKey(t);
    if (seen.has(k)) return false;
    seen.add(k);

    const tile = world.tiles.get(k);
    if (!tile) return false;
    if (tile.terrain === 'ocean') return false;

    if (!sources.has(k)) {
      if (tile.city) return false;
      if (tile.district) return false;
      for (const u of world.units) {
        if (tileKey(u.coord) === k && !axialEquals(u.coord, city.coord)) return false;
      }
    } else {
      for (const u of world.units) {
        if (tileKey(u.coord) !== k) continue;
        if (axialEquals(u.coord, city.coord)) continue;
        return false;
      }
    }
  }
  return true;
}

/**
 * Synchronous core of `relocateCity`: moves the center, districts, units and
 * territory inside the world, with no persistence and no reconnection.
 * `applyMapEdits` needs it to reposition hand-moved cities on a reload.
 */
export function moveCityInWorld(world: World, city: City, targetCoord: Axial): boolean {
  if (!canRelocateCityTo(world, city, targetCoord)) return false;

  const tiles = world.tiles;
  const delta = axialSub(targetCoord, city.coord);
  const oldCoord = city.coord;
  const oldCityTile = tiles.get(tileKey(oldCoord));
  const destKey = tileKey(targetCoord);

  // 1) Resolve every destination before touching anything. A district can land
  //    on the hex another district is leaving, so all the sources have to be
  //    copied first; a missing tile aborts without mutating the world.
  const districtMoves = city.districts.map((district) => ({
    district,
    to: axialAdd(district.coord, delta),
    src: tiles.get(tileKey(district.coord)),
  }));
  if (!oldCityTile || !tiles.has(destKey)) return false;
  if (districtMoves.some((m) => !tiles.has(tileKey(m.to)))) return false;

  // 2) Release the sources: no tile is deleted — the hexes stay on the map with
  //    their terrain, they just stop belonging to the city.
  oldCityTile.city = undefined;
  for (const m of districtMoves) {
    if (m.src?.district?.id === m.district.id) m.src.district = undefined;
  }

  // 3) Place the districts, carrying the terrain, resources and metadata of
  //    their own origin.
  for (const m of districtMoves) {
    const key = tileKey(m.to);
    const base = tiles.get(key)!;
    m.district.coord = m.to;
    tiles.set(key, {
      ...(m.src ?? base),
      coord: m.to,
      district: m.district,
    });
  }

  // 4) Place the city center on its destination (preserve metadata from the old
  //    city tile).
  city.coord = targetCoord;
  const destBase = tiles.get(destKey)!;
  const merged: Tile = {
    ...destBase,
    coord: targetCoord,
    terrain: oldCityTile.terrain,
    resources: oldCityTile.resources,
    city,
    district: undefined,
    skillHealth: oldCityTile.skillHealth ?? destBase.skillHealth,
    sessionTint: oldCityTile.sessionTint ?? destBase.sessionTint,
  };
  tiles.set(destKey, merged);

  // 5) Move units standing on the city center hex with the city
  for (const u of world.units) {
    if (axialEquals(u.coord, oldCoord)) u.coord = targetCoord;
  }

  recalculateAllTerritories(world);
  return true;
}

/** Origin → destination of every hex in the city's footprint for a move. */
export function cityFootprintMoves(
  city: City,
  targetCoord: Axial,
): Array<{ from: Axial; to: Axial }> {
  const delta = axialSub(targetCoord, city.coord);
  return [
    { from: city.coord, to: targetCoord },
    ...city.districts.map((d) => ({ from: d.coord, to: axialAdd(d.coord, delta) })),
  ];
}

/**
 * Remember the new coordinate of a moved city, whatever it came from:
 * a manual layout entry (keyed by the stable repo id), a `placedCities` entry
 * (keyed by the path `placeCity` used) or the automatic world generation.
 * Auto-generated cities get a `placedCities` entry too, which survives the
 * reload without adding a fake row to the construction panel (that panel lists
 * `manualLayout` entries only).
 *
 * The painted terrain travels with the footprint too: the live move carries each
 * origin's terrain to its destination, so the saved overrides have to follow or
 * a reload would paint the old terrain over the moved city.
 */
export function persistCityCoord(
  world: World,
  city: City,
  coord: Axial,
  footprint: Array<{ from: Axial; to: Axial }>,
): MovedCityPersist {
  const prev: MovedCityPersist = { manual: null, placed: null, placedExisted: false, terrain: [] };

  // Read every origin before writing any: a short move makes one origin the
  // destination of another hex of the same city.
  const saved = footprint.map((m) => ({ to: m.to, terrain: terrainOverrideFor(m.from) }));
  for (const m of saved) prev.terrain.push({ coord: m.to, terrain: terrainOverrideFor(m.to) });
  for (const m of saved) {
    const carried = world.tiles.get(tileKey(m.to))?.terrain;
    if (m.terrain) setHexTerrain(m.to, m.terrain);
    // A painted destination stays saved, with the terrain the move left there:
    // that paint may be the only reason the hex is land on the next reload.
    else if (terrainOverrideFor(m.to) && carried) setHexTerrain(m.to, carried);
    else clearHexTerrain(m.to);
  }

  const manual = loadManualLayout().entries.find(
    (e) =>
      e.repoPath === city.id ||
      e.repoPath === city.repoPath ||
      e.repoFsPath === city.id ||
      (!!city.repoPath && e.repoFsPath === city.repoPath),
  );
  if (manual) {
    prev.manual = { repoPath: manual.repoPath, coord: { ...manual.coord } };
    updateManualRepoCoord(manual.repoPath, coord);
    return prev;
  }

  const placed = findPlacedCityEntry(city);
  if (placed) {
    prev.placed = {
      repoPath: placed.repoPath,
      repoName: placed.repoName,
      coord: { ...placed.coord },
      moved: placed.moved,
    };
    prev.placedExisted = true;
    placeCity({
      repoPath: placed.repoPath,
      repoName: placed.repoName,
      coord,
      moved: placed.moved,
    });
    return prev;
  }

  const created = {
    repoPath: city.repoPath ?? city.id,
    repoName: city.name,
    coord: { ...coord },
    moved: true,
  };
  prev.placed = created;
  placeCity(created);
  return prev;
}

export function occupiedCityCoords(world: World): Set<string> {
  const occupied = new Set<string>();
  for (const city of world.cities) {
    occupied.add(tileKey(city.coord));
    for (const district of city.districts) occupied.add(tileKey(district.coord));
  }
  return occupied;
}
