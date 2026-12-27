// ─── RepoCiv — Map edit operations (paint, erase, found, move, remove) and their inverses ─

import { type Axial, axialDistance, axialEquals, axialRing } from '../hex.ts';
import {
  type Terrain,
  type Tile,
  type City,
  type District,
  type Unit,
  type World,
  tileKey,
} from '../types.ts';
import { updateManualRepoCoord } from '../manualLayout.ts';
import {
  clearHexTerrain,
  findPlacedCityEntry,
  getMapEdits,
  isCityRemoved,
  isFilesystemPath,
  PAINTABLE_TERRAINS,
  placeCity,
  removeCityFromMap,
  removeHex,
  removePlacedCity,
  restoreCityToMap,
  restoreHex,
  setHexTerrain,
  terrainOverrideFor,
  type PlacedCityEntry,
} from '../mapEdits.ts';
import { cityKey, getNationStore } from '../nations.ts';
import { invalidatePathCache } from '../pathfinding.ts';
import type { ScannedRepo } from './repoSelection.ts';
import {
  recalculateAllTerritories,
  addCityToWorld,
  removeCityFromWorld,
  moveCityInWorld,
  cityFootprintMoves,
  persistCityCoord,
  occupiedCityCoords,
  resolveRepoPathForCity,
  reconnectCities,
} from './cityOps.ts';

// ─── Map edit operations ────────────────────────────────────────────────────
//
// One version of every edit rule, shared by the live editor (renderer.ts) and
// the reload (applyMapEdits). They never touch GameState, the path cache or the
// UI — that is the caller's business. With `record: true` they also persist the
// edit in localStorage and return what an undo would need to put it back.

export interface MapEditOpts {
  /** Persist the edit (the live editor does; a reload replays without saving). */
  record: boolean;
}

/** What taking a city off the map removed, for undo. */
export interface RemovedCity {
  city: City;
  /** Position in world.cities before the removal. */
  index: number;
  /** Units that leave with the city: its workers and the ones on its hex. */
  units: Unit[];
  /** placedCities entry the city owned, if any. */
  placedEntry: PlacedCityEntry | null;
  /** Whether removedCities already carried the city key. */
  wasRemovedKey: boolean;
}

/** Saved state a move overwrote, for undo. */
export interface MovedCityPersist {
  /** Manual layout entry the move updated (its stable key) and its old coord. */
  manual: { repoPath: string; coord: Axial } | null;
  /** placedCities entry the move updated or created, with its old coord. */
  placed: { repoPath: string; repoName: string; coord: Axial; moved?: boolean } | null;
  /** False when the move created the entry (undo removes it). */
  placedExisted: boolean;
  /** Saved terrain override per destination hex, before the move. */
  terrain: Array<{ coord: Axial; terrain: Terrain | null }>;
}

export interface MovedCity {
  city: City;
  from: Axial;
  to: Axial;
  /** `city.repoPath` before the move (relocateCity may have set it). */
  prevRepoPath: string | undefined;
  /** Copies of every footprint tile (origins and destinations) before the move. */
  prevTiles: Array<{ coord: Axial; tile: Tile }>;
  /** District coordinates before the move. */
  prevDistrictCoords: Array<{ district: District; coord: Axial }>;
  /** Units that travelled with the city (they stood on the old centre hex). */
  units: Unit[];
  /** Null when the move was replayed with `record: false`. */
  prevPersist: MovedCityPersist | null;
}

/** What founding a city replaced, for undo. */
export interface FoundedCity {
  city: City;
  /** The tile addCityToWorld replaced on that hex. */
  prevTile: Tile;
  /** Whether removedCities already carried the key before founding. */
  wasRemovedKey: boolean;
  /** placedCities entry the repo already had, if any. */
  prevPlaced: PlacedCityEntry | null;
}

export const NO_RECORD: MapEditOpts = { record: false };
const PAINTABLE = new Set<string>(PAINTABLE_TERRAINS);

/** A hex can be painted unless it is missing or the capital's sacred ground. */
function canPaintHex(world: World, coord: Axial): boolean {
  const tile = world.tiles.get(tileKey(coord));
  return !!tile && !tile.city?.isCapital;
}

export function paintHexOp(
  world: World,
  coord: Axial,
  terrain: Terrain,
  opts: MapEditOpts,
): { prevTerrain: Terrain; prevOverride: Terrain | null } | null {
  if (!canPaintHex(world, coord) || !PAINTABLE.has(terrain)) return null;
  const tile = world.tiles.get(tileKey(coord))!;
  const prevTerrain = tile.terrain;
  const prevOverride = terrainOverrideFor(coord);
  // Brush early exit: the hex already shows this terrain and is saved that way,
  // so there is nothing to write or redraw.
  if (opts.record && prevTerrain === terrain && prevOverride === terrain) return null;
  if (opts.record) setHexTerrain(coord, terrain);
  tile.terrain = terrain;
  return { prevTerrain, prevOverride };
}

/** A hex can be erased unless it holds a city, a district or belongs to one. */
function canEraseHex(world: World, coord: Axial): boolean {
  const tile = world.tiles.get(tileKey(coord));
  if (!tile) return false;
  if (tile.city || tile.district) return false;
  return !occupiedCityCoords(world).has(tileKey(coord));
}

export function eraseHexOp(world: World, coord: Axial, opts: MapEditOpts): Tile | null {
  if (!canEraseHex(world, coord)) return null;
  const key = tileKey(coord);
  const tile = world.tiles.get(key)!;
  if (opts.record) removeHex(coord);
  world.tiles.delete(key);
  for (const city of world.cities) {
    city.territory = city.territory.filter((c) => world.tiles.has(tileKey(c)));
  }
  return tile;
}

/** A city can be taken off the map unless it is the capital. */
function canRemoveCity(world: World, city: City): boolean {
  return !city.isCapital && world.cities.includes(city);
}

export function removeCityOp(world: World, city: City, opts: MapEditOpts): RemovedCity | null {
  if (!canRemoveCity(world, city)) return null;
  const index = world.cities.indexOf(city);
  // Units leave with the city: collect them before it disappears (the live
  // editor removes them through GameState, a reload filters world.units).
  const units = world.units.filter(
    (u) => u.cityId === city.id || tileKey(u.coord) === tileKey(city.coord),
  );
  const placedEntry = findPlacedCityEntry(city);
  const key = cityKey(city);
  const wasRemovedKey = isCityRemoved(key);
  if (opts.record) {
    if (placedEntry) removePlacedCity(placedEntry.repoPath);
    removeCityFromMap(key);
  }
  removeCityFromWorld(world, city.id);
  return { city, index, units, placedEntry, wasRemovedKey };
}

export const MIN_CITY_DISTANCE = 3;

/** A repo can be founded on a free hex that is not the ocean. */
function canFoundCity(world: World, repo: ScannedRepo, coord: Axial): boolean {
  const tile = world.tiles.get(tileKey(coord));
  if (!tile || tile.city || tile.district) return false;
  if (tile.terrain === 'ocean') return false;
  if (occupiedCityCoords(world).has(tileKey(coord))) return false;
  // One city per repo: compare every key the city may be stored under.
  const key = repo.repoPath ?? repo.path;
  return !world.cities.some(
    (c) => c.id === key || c.repoPath === key || c.id === repo.path || c.repoPath === repo.path,
  );
}

/**
 * Closest free hex for a repo added to the map without the editor: around its
 * nation's cities when the repo is aligned to one, else around the capital.
 */
export function autoCityCoord(world: World, repo: ScannedRepo): Axial | null {
  const cities = world.cities;
  const assignments = getNationStore().assignments;
  const nationId = assignments[repo.repoPath ?? repo.path];
  let anchors = nationId ? cities.filter((c) => assignments[cityKey(c)] === nationId) : [];
  if (anchors.length === 0) {
    const capital = cities.find((c) => c.isCapital) ?? cities[0];
    anchors = capital ? [capital] : [];
  }
  // Prefer MIN_CITY_DISTANCE like generated cities; dense worlds may leave no
  // such hex, so fall back to any legal founding spot in the same ring order.
  for (const minDist of [MIN_CITY_DISTANCE, 1]) {
    for (let r = MIN_CITY_DISTANCE; r <= 12; r++) {
      for (const anchor of anchors) {
        for (const coord of axialRing(anchor.coord, r)) {
          if (!canFoundCity(world, repo, coord)) continue;
          if (cities.every((c) => axialDistance(coord, c.coord) >= minDist)) {
            return coord;
          }
        }
      }
    }
  }
  return null;
}

export function foundCityOp(
  world: World,
  repo: ScannedRepo,
  coord: Axial,
  opts: MapEditOpts,
): FoundedCity | null {
  if (!canFoundCity(world, repo, coord)) return null;
  const prevTile = world.tiles.get(tileKey(coord))!;
  const key = repo.repoPath ?? repo.path;
  const wasRemovedKey = isCityRemoved(key);
  const prevPlaced = getMapEdits().placedCities.find((p) => p.repoPath === key) ?? null;
  // A painted hex keeps its painted terrain; an unpainted one is plains, like
  // after a reload (the fill terrain is randomized per load).
  const city = addCityToWorld(
    world,
    { ...repo, terrain: terrainOverrideFor(coord) ?? undefined },
    coord,
  );
  if (opts.record) placeCity({ repoPath: key, repoName: repo.name, coord });
  return { city, prevTile, wasRemovedKey, prevPlaced };
}

export function moveCityOp(
  world: World,
  city: City,
  coord: Axial,
  opts: MapEditOpts,
): MovedCity | null {
  if (!world.cities.includes(city)) return null;
  const from = city.coord;
  const prevRepoPath = city.repoPath;
  // Footprint before the move: it drives both the terrain that travels with the
  // city and the saved overrides.
  const footprint = cityFootprintMoves(city, coord);
  const prevTiles = footprintTileCopies(world, footprint);
  const prevDistrictCoords = city.districts.map((district) => ({
    district,
    coord: { ...district.coord },
  }));
  const units = world.units.filter((u) => axialEquals(u.coord, from));
  if (!moveCityInWorld(world, city, coord)) return null;
  const prevPersist = opts.record ? persistCityCoord(world, city, coord, footprint) : null;
  return { city, from, to: coord, prevRepoPath, prevTiles, prevDistrictCoords, units, prevPersist };
}

/** Shallow copies of every footprint tile (origins + destinations), deduped. */
function footprintTileCopies(
  world: World,
  footprint: Array<{ from: Axial; to: Axial }>,
): Array<{ coord: Axial; tile: Tile }> {
  const seen = new Set<string>();
  const copies: Array<{ coord: Axial; tile: Tile }> = [];
  for (const move of footprint) {
    for (const coord of [move.from, move.to]) {
      const key = tileKey(coord);
      if (seen.has(key)) continue;
      const tile = world.tiles.get(key);
      if (!tile) continue;
      seen.add(key);
      copies.push({ coord, tile: { ...tile } });
    }
  }
  return copies;
}

// ─── Inverses ───────────────────────────────────────────────────────────────
//
// Each one puts back exactly what its operation changed, in the world and in
// the saved store — never the whole store: a nation or a city created between
// the edit and its undo must survive. Redo is the operation itself.

export function undoPaintHex(
  world: World,
  coord: Axial,
  result: { prevTerrain: Terrain; prevOverride: Terrain | null },
): void {
  const tile = world.tiles.get(tileKey(coord));
  if (tile) tile.terrain = result.prevTerrain;
  if (result.prevOverride) setHexTerrain(coord, result.prevOverride);
  else clearHexTerrain(coord);
}

export function undoEraseHex(world: World, tile: Tile): void {
  world.tiles.set(tileKey(tile.coord), tile);
  restoreHex(tile.coord);
  recalculateAllTerritories(world);
}

export function undoRemoveCity(world: World, removed: RemovedCity): void {
  const { city } = removed;
  const index =
    removed.index >= 0 && removed.index <= world.cities.length
      ? removed.index
      : world.cities.length;
  world.cities.splice(index, 0, city);
  const cityTile = world.tiles.get(tileKey(city.coord));
  if (cityTile) cityTile.city = city;
  for (const district of city.districts) {
    const tile = world.tiles.get(tileKey(district.coord));
    if (tile) tile.district = district;
  }
  if (removed.placedEntry) {
    placeCity({
      repoPath: removed.placedEntry.repoPath,
      repoName: removed.placedEntry.repoName,
      coord: removed.placedEntry.coord,
      moved: removed.placedEntry.moved,
    });
  }
  if (!removed.wasRemovedKey) restoreCityToMap(cityKey(city));
  recalculateAllTerritories(world);
}

export function undoFoundCity(world: World, found: FoundedCity): void {
  const { city } = found;
  const key = city.repoPath ?? city.id;
  removeCityFromWorld(world, city.id);
  world.tiles.set(tileKey(found.prevTile.coord), found.prevTile);
  if (found.prevPlaced) {
    placeCity({
      repoPath: found.prevPlaced.repoPath,
      repoName: found.prevPlaced.repoName,
      coord: found.prevPlaced.coord,
      moved: found.prevPlaced.moved,
    });
  } else {
    removePlacedCity(key);
  }
  if (found.wasRemovedKey) removeCityFromMap(cityKey(city));
  recalculateAllTerritories(world);
}

export function undoMoveCity(world: World, moved: MovedCity): void {
  const { city } = moved;
  // The copies point at the same city/district objects, so the links come back
  // with them (origins keep their terrain, destinations lose what the move put
  // there).
  for (const { coord, tile } of moved.prevTiles) world.tiles.set(tileKey(coord), tile);
  city.coord = { ...moved.from };
  city.repoPath = moved.prevRepoPath;
  for (const { district, coord } of moved.prevDistrictCoords) district.coord = coord;
  for (const unit of moved.units) unit.coord = { ...moved.from };
  restorePersist(moved.prevPersist);
  recalculateAllTerritories(world);
}

/** Put the saved state a move overwrote back (coordinates and terrain). */
function restorePersist(prev: MovedCityPersist | null): void {
  if (!prev) return;
  if (prev.manual) updateManualRepoCoord(prev.manual.repoPath, prev.manual.coord);
  if (prev.placed) {
    if (prev.placedExisted) {
      placeCity({
        repoPath: prev.placed.repoPath,
        repoName: prev.placed.repoName,
        coord: prev.placed.coord,
        moved: prev.placed.moved,
      });
    } else {
      removePlacedCity(prev.placed.repoPath);
    }
  }
  for (const saved of prev.terrain) {
    if (saved.terrain) setHexTerrain(saved.coord, saved.terrain);
    else clearHexTerrain(saved.coord);
  }
}

/**
 * Applies the manual map edits (painted terrain, erased hexes, cities taken
 * off the map and cities placed by hand) onto a freshly generated world.
 *
 * Runs before the territory recalculation so the edited map is the one that
 * gets Voronoi'd, and never touches the filesystem: a removed city is only
 * removed from the map, the repo stays on disk.
 */

/**
 * Synchronous half of `relocateCity`: resolves the city key, moves the city in
 * the world and records the new coordinate, returning what the move took. The
 * editor's drag and its redo need the result without waiting for
 * `reconnectCities`, so that part lives in `relocateCity`.
 */
export function moveCitySync(
  world: World,
  cityId: string,
  targetCoord: Axial,
  repoPathFallback: string | null,
): MovedCity | null {
  const city = world.cities.find((c) => c.id === cityId);
  if (!city) return null;
  // `city.repoPath` is the city key across reloads: only a real path may land
  // there. The stable id lives in `city.id`. Resolve it before the move so the
  // persisted key is the absolute path.
  const prevRepoPath = city.repoPath;
  const path = resolveRepoPathForCity(city, repoPathFallback);
  if (path && isFilesystemPath(path)) city.repoPath = path;
  const moved = moveCityOp(world, city, targetCoord, { record: true });
  if (!moved) {
    city.repoPath = prevRepoPath;
    return null;
  }
  // Undo has to put the original value back, not the one this call resolved.
  moved.prevRepoPath = prevRepoPath;
  return moved;
}

export async function relocateCity(
  world: World,
  cityId: string,
  targetCoord: Axial,
  repoPathFallback: string | null,
): Promise<MovedCity | null> {
  const moved = moveCitySync(world, cityId, targetCoord, repoPathFallback);
  if (!moved) return null;
  invalidatePathCache();
  await reconnectCities(world);
  return moved;
}
