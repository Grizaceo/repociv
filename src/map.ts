// ─── RepoCiv — Map Generator ─────────────────────────────────────────────────
// Fetches real workspace metadata from /api/repos and builds a hex tile world.

import { CAPITAL_ID, CAPITAL_NAME } from './map/capital.ts';
import { logger } from './logger.ts';
import { type Axial, spiralCoords, axialDistance, axialAdd, axialEquals } from './hex.ts';
import {
  type Terrain,
  type Tile,
  type City,
  type District,
  type Building,
  type World,
  tileKey,
} from './types.ts';
import { loadManualLayout } from './manualLayout.ts';
import { invalidatePathCache } from './pathfinding.ts';
import { listIframeWonders } from './wonders/manifest.ts';
import { getMapEdits, type PlacedCityEntry } from './mapEdits.ts';
import { applyNationsToWorld, cityKey } from './nations.ts';
import {
  selectionKeysForRepo,
  repoMatchesSelection,
  findRepoOnDisk,
  filterReposToDisk,
  selectionIncludesValue,
  loadSelectedRepoPaths,
  saveSelectedRepoPaths,
  fetchRepoSelectionState,
  fetchScannedRepos,
  fetchSelectedRepos,
} from './map/repoSelection.ts';
import type { ScannedRepo } from './map/repoSelection.ts';
import { inferTerrain } from './map/terrain.ts';
import { assignWonderCoords, makeWonderEntities } from './map/wonders.ts';
import {
  recalculateAllTerritories,
  reconnectCities,
  cityColorFromId,
  relocateTargetHexes,
} from './map/cityOps.ts';
import {
  NO_RECORD,
  paintHexOp,
  eraseHexOp,
  removeCityOp,
  foundCityOp,
  moveCityOp,
} from './map/editOps.ts';
export {
  paintHexOp,
  eraseHexOp,
  removeCityOp,
  foundCityOp,
  moveCityOp,
  undoPaintHex,
  undoEraseHex,
  undoRemoveCity,
  undoFoundCity,
  undoMoveCity,
} from './map/editOps.ts';
export type {
  MapEditOpts,
  RemovedCity,
  MovedCityPersist,
  MovedCity,
  FoundedCity,
} from './map/editOps.ts';
export {
  recalculateAllTerritories,
  reconnectCities,
  addCityToWorld,
  removeCityFromWorld,
  canRelocateCityTo,
  moveCityInWorld,
} from './map/cityOps.ts';
export { moveCitySync, relocateCity } from './map/editOps.ts';
export { assignWonderCoords, syncWorldWonders } from './map/wonders.ts';
export type { WonderPlacement } from './map/wonders.ts';
export { TERRAIN_COLOR } from './map/terrain.ts';
export {
  loadSelectedRepoPaths,
  saveSelectedRepoPaths,
  fetchRepoSelectionState,
  persistRootSelection,
  addSelectedRepoPath,
  removeSelectedRepoPath,
  fetchScannedRepos,
  fetchMapRoots,
  addMapRoot,
  activateMapRoot,
  removeMapRoot,
  pickMapRootFolder,
} from './map/repoSelection.ts';
export type {
  ScannedRepo,
  RepoSelectionState,
  MapRootInfo,
  MapRootsResponse,
} from './map/repoSelection.ts';

// ─── Skill & session metadata (from Hermes workspace) ───────────────────────
async function fetchSkillHealth(repoName: string): Promise<'ok' | 'stale' | 'broken' | undefined> {
  try {
    const res = await fetch(`/api/skill-health/${encodeURIComponent(repoName)}`);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { health: 'ok' | 'stale' | 'broken' };
    return data.health;
  } catch {
    return undefined;
  }
}

async function fetchSessionTint(
  repoName: string,
): Promise<'bright' | 'normal' | 'fog' | undefined> {
  try {
    const res = await fetch(`/api/session-tint/${encodeURIComponent(repoName)}`);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { tint: 'bright' | 'normal' | 'fog' };
    return data.tint;
  } catch {
    return undefined;
  }
}

// ─── Top-level subdirs detection (best-effort from extensions distribution) ─
async function fetchSubdirs(repoId: string): Promise<{ name: string; terrain: Terrain }[]> {
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(repoId)}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { files: string[] };
    // Group files by top-level directory
    const groups = new Map<string, Record<string, number>>();
    for (const f of data.files) {
      const slash = f.indexOf('/');
      if (slash < 0) continue;
      const top = f.slice(0, slash);
      const dot = f.lastIndexOf('.');
      if (dot < 0) continue;
      const ext = f.slice(dot + 1).toLowerCase();
      if (!groups.has(top)) groups.set(top, {});
      const g = groups.get(top)!;
      g[ext] = (g[ext] ?? 0) + 1;
    }
    return Array.from(groups.entries())
      .filter(([_, exts]) => Object.values(exts).reduce((a, b) => a + b, 0) >= 3)
      .slice(0, 4)
      .map(([name, exts]) => ({ name, terrain: inferTerrain(exts) }));
  } catch {
    return [];
  }
}

// ─── World generator ─────────────────────────────────────────────────
/**
 * Hexes taken by a city center or a district. Those are never free to paint
 * over, erase or place a city on.
 */

/**
 * The disk repo a placement entry points to: exact keys first (`repoPath` /
 * `path`), and the repo name only when exactly one repo carries it. Two repos
 * called `api` in different folders must not be guessed.
 */
function findDiskRepoForEntry(
  diskRepos: ScannedRepo[],
  entry: PlacedCityEntry,
): ScannedRepo | undefined {
  const exact = diskRepos.find(
    (r) =>
      r.repoPath === entry.repoPath || r.path === entry.repoPath || r.repoPath === entry.repoName,
  );
  if (exact) return exact;
  const byName = diskRepos.filter((r) => r.name === entry.repoName);
  return byName.length === 1 ? byName[0] : undefined;
}

export function applyMapEdits(world: World, diskRepos: ScannedRepo[] = []): void {
  const edits = getMapEdits();
  const hasEdits =
    edits.removedCities.length > 0 ||
    edits.removedHexes.length > 0 ||
    edits.placedCities.length > 0 ||
    Object.keys(edits.terrain).length > 0;
  if (!hasEdits) {
    applyNationsToWorld(world);
    return;
  }

  // 1) Cities the user took off the map.
  for (const key of edits.removedCities) {
    const city = world.cities.find((c) => cityKey(c) === key || c.id === key);
    if (!city) continue;
    if (!removeCityOp(world, city, NO_RECORD)) continue;
    // Units working in that city leave with it.
    world.units = world.units.filter((u) => u.cityId !== city.id);
  }

  // 2) Cities the user placed (or repositioned) by hand. Two passes: first
  //    move the cities already in the world, then (after the painted terrain)
  //    place the new ones. Moving frees the hex the city came from, and the
  //    order of the entries must not decide whether a placement fits.
  const placedEntries = edits.placedCities.filter((e) => !edits.removedCities.includes(e.repoPath));
  // (a) Move the cities already in the world. Repeat until a full round moves
  // nothing: a city may be waiting for the hex another one is about to leave,
  // so the entry order must not decide the outcome. generateWorld starts a
  // swap (A↔B) on its saved hexes; one that still gets here is reported below.
  let pendingMoves = placedEntries.flatMap((entry) => {
    const city = world.cities.find((c) => cityKey(c) === entry.repoPath || c.id === entry.repoPath);
    return city && !axialEquals(city.coord, entry.coord) ? [{ entry, city }] : [];
  });
  // Step 3 paints after the moves, but a hex painted to land already has to
  // read as land here or the ocean rule refuses the city.
  for (const { city, entry } of pendingMoves) {
    for (const hex of relocateTargetHexes(city, entry.coord)) {
      const terrain = edits.terrain[tileKey(hex)];
      const isOcean = world.tiles.get(tileKey(hex))?.terrain === 'ocean';
      if (terrain && isOcean) paintHexOp(world, hex, terrain, NO_RECORD);
    }
  }
  while (pendingMoves.length > 0) {
    const moved = pendingMoves.filter((p) => moveCityOp(world, p.city, p.entry.coord, NO_RECORD));
    if (moved.length === 0) break;
    pendingMoves = pendingMoves.filter((p) => !moved.includes(p));
  }
  for (const pending of pendingMoves) {
    logger.warn(
      `[map] no pude devolver ${pending.city.name} a (${pending.entry.coord.q}, ${pending.entry.coord.r})`,
    );
  }

  // 3) Painted terrain, before founding a city: a hex painted to land is city
  //    ground, and the ocean rule is then the same live and on reload.
  for (const [key, terrain] of Object.entries(edits.terrain)) {
    const tile = world.tiles.get(key);
    if (!tile) continue;
    paintHexOp(world, tile.coord, terrain, NO_RECORD);
  }

  // 4) Cities the user placed by hand (on the map as it looks after step 3).
  for (const entry of placedEntries) {
    // A moved city is already on the map, or its repo was deselected on purpose.
    if (entry.moved) continue;
    const repo = findDiskRepoForEntry(diskRepos, entry);
    if (!repo) continue;
    const repoKey = repo.repoPath ?? repo.path;
    // The entry may describe a city that is already on the map (the editor
    // moved it) or one the user removed — also after the repo folder moved.
    const alreadyThere = world.cities.some(
      (c) => cityKey(c) === repoKey || c.id === repo.path || c.repoPath === repo.path,
    );
    if (alreadyThere) continue;
    if (edits.removedCities.includes(repoKey) || edits.removedCities.includes(repo.path)) {
      continue;
    }
    if (!foundCityOp(world, repo, entry.coord, NO_RECORD)) {
      logger.warn(
        `[map] no pude colocar ${repo.name} en (${entry.coord.q}, ${entry.coord.r}): el hex no está libre`,
      );
    }
  }

  // 5) Erased hexes. City and district hexes are protected by the shared rule —
  //    erase the city itself instead of punching a hole under it.
  for (const key of edits.removedHexes) {
    const tile = world.tiles.get(key);
    if (!tile) continue;
    eraseHexOp(world, tile.coord, NO_RECORD);
  }
  // 6) Territories follow the tiles that are left, then the nation layer.
  for (const city of world.cities) {
    city.territory = city.territory.filter((c) => world.tiles.has(tileKey(c)));
  }

  applyNationsToWorld(world);
  invalidatePathCache();
}

export async function generateWorld(): Promise<World> {
  const MIN_CITY_DISTANCE = 3;
  const tiles = new Map<string, Tile>();
  const cities: City[] = [];
  // Shared selection (state.json, served by /api/repo-selections) is the source
  // of truth; the client-side cache is only a mirror and offline fallback.
  let selectedRepoPaths = loadSelectedRepoPaths();

  // Workspace scan is the source of truth for which repos exist on this machine.
  let diskRepos: ScannedRepo[] | null = null;
  try {
    diskRepos = await fetchScannedRepos();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    logger.error('[map] /api/repos failed', e);
    showMapLoadError(`No pude cargar repos reales: ${message}`);
  }

  // Fetch real repos — shared selection wins; the cache only fills in when the
  // shared state has no selections at all (e.g. bridge down on a stale browser).
  let repos: ScannedRepo[] = [];
  let selectionFromShared = false;
  try {
    const shared = await fetchRepoSelectionState();
    if (shared.selectedRepoPaths.length > 0) {
      selectionFromShared = true;
      const sharedPaths = new Set(shared.selectedRepoPaths);
      selectedRepoPaths = sharedPaths;
      saveSelectedRepoPaths(shared.selectedRepoPaths); // re-mirror the cache
      repos = (diskRepos ?? []).filter((repo) => repoMatchesSelection(repo, sharedPaths));
    }
  } catch (e) {
    logger.error('[map] /api/repo-selections failed', e);
  }

  if (!selectionFromShared) {
    try {
      if (selectedRepoPaths !== null && selectedRepoPaths.size > 0) {
        repos = (diskRepos ?? []).filter((repo) => repoMatchesSelection(repo, selectedRepoPaths));
      } else {
        repos = await fetchSelectedRepos();
        saveSelectedRepoPaths(repos.map((repo) => repo.path));
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      logger.error('[map] /api/repos/selected failed', e);
      showMapLoadError(
        selectedRepoPaths !== null && selectedRepoPaths.size > 0
          ? `No pude cargar repos reales: ${message}`
          : `No pude cargar repos seleccionados: ${message}`,
      );
      if (selectedRepoPaths !== null && selectedRepoPaths.size > 0) {
        try {
          repos = await fetchSelectedRepos();
        } catch {
          repos = [];
        }
      }
    }
  }

  if (selectedRepoPaths !== null && selectedRepoPaths.size > 0) {
    repos = repos.filter((repo) => repoMatchesSelection(repo, selectedRepoPaths));
  }

  const manualLayout = loadManualLayout();
  const manualRepoMap = new Map<string, Axial>();
  for (const entry of manualLayout.entries) {
    manualRepoMap.set(entry.repoPath, { q: entry.coord.q, r: entry.coord.r });
    const coord = { q: entry.coord.q, r: entry.coord.r };
    const exact = repos.find(
      (repo) =>
        repo.path === entry.repoPath ||
        repo.repoPath === entry.repoPath ||
        (entry.repoFsPath && repo.repoPath === entry.repoFsPath),
    );
    // Only when no key matches: two repos can share a name.
    const existing = exact ?? repos.find((repo) => repo.name === entry.repoName);
    if (existing) {
      existing.manualCoord = coord;
      continue;
    }
    const ghost: ScannedRepo = {
      name: entry.repoName,
      path: entry.repoPath,
      repoPath: entry.repoFsPath,
      population: 0,
      extensions: {},
      gold: 0,
      lastCommitDays: 999,
      isLegacy: false,
      hasGit: false,
      manualCoord: coord,
    };
    const onDisk = diskRepos ? findRepoOnDisk(ghost, diskRepos) : undefined;
    if (onDisk) {
      repos.push({ ...onDisk, manualCoord: coord });
    }
  }

  if (diskRepos) {
    repos = filterReposToDisk(repos, diskRepos);
  }
  // Sort: preserve selection order if available, otherwise most-populated first → capital
  if (selectedRepoPaths !== null) {
    // Preserve selection order: selectedRepoPaths is a Set, convert to Array to iterate in insertion order
    const selectedOrder = Array.from(selectedRepoPaths);
    const orderedRepos: ScannedRepo[] = [];
    for (const path of selectedOrder) {
      const found = repos.find(
        (r) =>
          selectionIncludesValue(selectedRepoPaths, path) && selectionKeysForRepo(r).includes(path),
      );
      if (found && !orderedRepos.some((repo) => repo.path === found.path)) orderedRepos.push(found);
    }
    // Add any remaining repos that weren't in selectedRepoPaths (e.g., manual entries)
    for (const repo of repos) {
      if (!orderedRepos.some((item) => item.path === repo.path)) orderedRepos.push(repo);
    }
    repos = orderedRepos;
  } else {
    repos.sort((a, b) => b.population - a.population);
  }
  // Inferred terrain per repo
  const reposWithTerrain = repos.map((r) => ({
    ...r,
    terrain: r.isLegacy
      ? ('ice' as Terrain)
      : r.population === 0
        ? ('ocean' as Terrain)
        : inferTerrain(r.extensions),
    science: Math.min(99, Math.floor(r.gold / 10)),
    production: Math.min(99, Math.floor(r.gold / 50)),
    // Keep the coord the manual loop resolved: an old entry keyed by the
    // absolute path is not in manualRepoMap (keyed by the stable id).
    manualCoord: r.manualCoord ?? manualRepoMap.get(r.path),
  }));
  // All selected repos are cities (regardless of population)
  // Orphans only exist when there's no selection and population <= 5
  let cityRepos: typeof reposWithTerrain;
  let orphanRepos: typeof reposWithTerrain;
  if (selectedRepoPaths !== null) {
    // With selection: all selected repos are cities
    cityRepos = reposWithTerrain;
    orphanRepos = [];
  } else {
    // Without selection: original behavior
    cityRepos = reposWithTerrain.filter((r) => r.population > 5 || !!r.manualCoord);
    orphanRepos = reposWithTerrain.filter((r) => r.population <= 5 && !r.manualCoord);
  }

  // ─── Exclude the capital repo folder from regular cities ─────────────────────
  const _capSlug = CAPITAL_NAME.toLowerCase();
  cityRepos = cityRepos.filter((r) => !(r.path.endsWith(_capSlug) || r.name === _capSlug));
  orphanRepos = orphanRepos.filter((r) => !(r.path.endsWith(_capSlug) || r.name === _capSlug));

  const maxAutoCoords = Math.max(
    cityRepos.length * MIN_CITY_DISTANCE * MIN_CITY_DISTANCE * 3,
    cityRepos.length + 32,
  );
  const cityCoords = spiralCoords({ q: 0, r: 0 }, maxAutoCoords);
  const occupiedCoords = new Set<string>();
  const cityCoordLookup = new Map<string, Axial>();
  // Reserve capital + connected-wonder district hexes so repos don't land on
  // them. Wonders are whatever the user connected (hydrated before world-gen);
  // out-of-the-box this is empty (nothing pre-installed).
  const wonderPlacements = assignWonderCoords(listIframeWonders());
  occupiedCoords.add(tileKey({ q: 0, r: 0 })); // capital
  for (const wp of wonderPlacements) {
    occupiedCoords.add(tileKey(wp.coord));
  }
  // Hexes the user already chose for a city in the editor, keyed by the entry
  // that owns them: the automatic layout leaves each one free for its own city
  // (a city moved back to its generated hex keeps it) and out of the way for
  // the rest, so applyMapEdits can put the city back there.
  const placedHexOwners = new Map<string, string>();
  const mapEdits = getMapEdits();
  for (const entry of mapEdits.placedCities) {
    if (mapEdits.removedCities.includes(entry.repoPath)) continue;
    placedHexOwners.set(tileKey(entry.coord), entry.repoPath);
  }
  // A repo with an edit of its own leaves its generated hex in applyMapEdits, so
  // it can still start on a hex saved for another city. Skipping that hex would
  // push every later city one slot along, edited or not.
  const leavingRepos = new Set([
    ...mapEdits.removedCities,
    ...mapEdits.placedCities.map((entry) => entry.repoPath),
  ]);
  let autoCoordCursor = 0;
  for (const repo of cityRepos) {
    if (repo.manualCoord) {
      const key = tileKey(repo.manualCoord);
      occupiedCoords.add(key);
      cityCoordLookup.set(repo.path, repo.manualCoord);
      continue;
    }
    while (autoCoordCursor < cityCoords.length) {
      const coord = cityCoords[autoCoordCursor]!;
      autoCoordCursor++;
      const key = tileKey(coord);
      if (occupiedCoords.has(key)) continue;
      // A hex saved by the editor is skipped only when it belongs to another
      // city. persistCityCoord saves `city.repoPath ?? city.id`.
      const owner = placedHexOwners.get(key);
      const ownsHex = owner === (repo.repoPath ?? repo.path) || owner === repo.path;
      const leaves = leavingRepos.has(repo.repoPath ?? repo.path) || leavingRepos.has(repo.path);
      if (owner !== undefined && !ownsHex && !leaves) continue;

      // Enforce minimum distance from all previously assigned city coordinates
      let tooClose = false;
      for (const assignedCoord of cityCoordLookup.values()) {
        if (axialDistance(coord, assignedCoord) < MIN_CITY_DISTANCE) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      occupiedCoords.add(key);
      cityCoordLookup.set(repo.path, coord);
      break;
    }
  }

  // Saved hexes that form a cycle (A on B's hex, B on A's) cannot be replayed
  // one move at a time: those cities start on their saved hex.
  const savedHexes = new Map<string, Axial>();
  for (const repo of cityRepos) {
    const entry = mapEdits.placedCities.find(
      (e) => e.repoPath === (repo.repoPath ?? repo.path) || e.repoPath === repo.path,
    );
    if (entry && !mapEdits.removedCities.includes(entry.repoPath)) {
      savedHexes.set(repo.path, entry.coord);
    }
  }
  const generatedOn = new Map(
    [...cityCoordLookup].map(([path, coord]) => [tileKey(coord), path] as const),
  );
  for (const [start, saved] of savedHexes) {
    const cycle = [start];
    let next = generatedOn.get(tileKey(saved));
    while (next && next !== start && savedHexes.has(next) && !cycle.includes(next)) {
      cycle.push(next);
      next = generatedOn.get(tileKey(savedHexes.get(next)!));
    }
    if (next !== start || cycle.length < 2) continue;
    for (const path of cycle) cityCoordLookup.set(path, savedHexes.get(path)!);
  }

  // Fetch subdirs + skill health + session tint in parallel
  const [subdirsPerRepo, skillHealthPerRepo, sessionTintPerRepo] = await Promise.all([
    Promise.all(cityRepos.map((r) => fetchSubdirs(r.path))),
    Promise.all(cityRepos.map((r) => fetchSkillHealth(r.name))),
    Promise.all(cityRepos.map((r) => fetchSessionTint(r.name))),
  ]);

  for (let i = 0; i < cityRepos.length; i++) {
    const repo = cityRepos[i]!;
    const coord = cityCoordLookup.get(repo.path) ?? cityCoords[i]!;
    const subdirs = subdirsPerRepo[i] ?? [];
    const skillHealth = skillHealthPerRepo[i];
    const sessionTint = sessionTintPerRepo[i];

    const districtCoords = spiralCoords(coord, Math.min(subdirs.length + 1, 7));
    const districts: District[] = subdirs.map((sub, j) => ({
      id: `${repo.name}-${sub.name}`,
      name: sub.name,
      type:
        sub.terrain === 'forest'
          ? 'campus'
          : sub.terrain === 'mountain'
            ? 'industrial'
            : sub.terrain === 'plains'
              ? 'commercial'
              : 'encamp',
      coord: districtCoords[j + 1] ?? axialAdd(coord, { q: j, r: 0 }),
    }));

    const city: City = {
      id: repo.name,
      name: repo.name,
      coord,
      repoPath: repo.repoPath ?? repo.path,
      population: repo.population,
      territory: [], // recalculated below
      districts,
      buildings: [],
      isCapital: false,
      color: cityColorFromId(repo.name),
    };
    cities.push(city);

    // City tile
    tiles.set(tileKey(coord), {
      coord,
      terrain: repo.terrain,
      city,
      resources: { gold: repo.gold, science: repo.science, production: repo.production },
      inFog: false,
      revealed: true,
      skillHealth,
      sessionTint,
    });

    // District tiles
    for (let j = 0; j < districts.length; j++) {
      const d = districts[j]!;
      const sub = subdirs[j]!;
      tiles.set(tileKey(d.coord), {
        coord: d.coord,
        terrain: sub.terrain,
        district: d,
        resources: { gold: 0, science: 0, production: 0 },
        inFog: false,
        revealed: true,
      });
    }
  }

  // Place orphan repos as small terrain dots in outer ring
  if (orphanRepos.length > 0) {
    const outerStart = cityRepos.length;
    const outerCoords = spiralCoords({ q: 0, r: 0 }, outerStart + orphanRepos.length + 5);
    for (let i = 0; i < orphanRepos.length; i++) {
      const repo = orphanRepos[i]!;
      const coord = outerCoords[outerStart + i + 5];
      if (!coord) break;
      if (tiles.has(tileKey(coord))) continue;
      tiles.set(tileKey(coord), {
        coord,
        terrain: repo.terrain,
        resources: { gold: repo.gold, science: 0, production: 0 },
        inFog: false,
        revealed: true,
      });
    }
  }

  // Fill gaps with ocean
  const existingKeys = new Set<string>();
  for (const tile of tiles.values()) existingKeys.add(tileKey(tile.coord));

  let minQ = 0,
    maxQ = 0,
    minR = 0,
    maxR = 0;
  for (const tile of tiles.values()) {
    if (tile.coord.q < minQ) minQ = tile.coord.q;
    if (tile.coord.q > maxQ) maxQ = tile.coord.q;
    if (tile.coord.r < minR) minR = tile.coord.r;
    if (tile.coord.r > maxR) maxR = tile.coord.r;
  }
  const padding = 5;
  for (let q = minQ - padding; q <= maxQ + padding; q++) {
    for (let r = minR - padding; r <= maxR + padding; r++) {
      const key = tileKey({ q, r });
      if (!existingKeys.has(key)) {
        const isWithinBounds = q >= minQ && q <= maxQ && r >= minR && r <= maxR;
        let terrain: Terrain = 'ocean';
        if (isWithinBounds) {
          // Generate a beautiful, natural continental landscape inside bounding box
          const rand = Math.random();
          if (rand < 0.15) terrain = 'forest';
          else if (rand < 0.3) terrain = 'hills';
          else terrain = 'plains';
        }
        tiles.set(key, {
          coord: { q, r },
          terrain,
          resources: { gold: 0, science: 0, production: 0 },
          inFog: !isWithinBounds,
          revealed: isWithinBounds,
        });
      }
    }
  }

  const totalGold = reposWithTerrain.reduce((acc, r) => acc + r.gold, 0);
  const totalScience = reposWithTerrain.reduce((acc, r) => acc + r.science, 0);
  const totalProduction = reposWithTerrain.reduce((acc, r) => acc + r.production, 0);

  // ─── Spawn Capital + Wonder Districts ────────────────────────────────────────
  const capCoord: Axial = { q: 0, r: 0 };

  // One district/building/tile per connected iframe wonder (dynamic — see
  // assignWonderCoords). Empty out-of-the-box; the user connects wonders from
  // the Maravillas guide and they appear here on the next world-gen.
  const wonderBuildings: Building[] = [];
  const wonderDistricts: District[] = [];
  for (const { manifest, coord } of wonderPlacements) {
    const { building, district } = makeWonderEntities(manifest, coord);
    wonderBuildings.push(building);
    wonderDistricts.push(district);
  }

  const territory = spiralCoords(capCoord, 7).slice(1, 7); // 6 neighbours at radius 1

  const capitalCity: City = {
    id: CAPITAL_ID,
    name: CAPITAL_NAME,
    coord: capCoord,
    population: 1,
    territory,
    districts: wonderDistricts,
    buildings: wonderBuildings,
    wonders: wonderBuildings,
    isCapital: true,
    color: cityColorFromId(CAPITAL_ID),
  };
  cities.push(capitalCity);

  // Capital tile (sacred terrain)
  tiles.set(tileKey(capCoord), {
    coord: capCoord,
    terrain: 'sacred',
    city: capitalCity,
    resources: { gold: 10, science: 10, production: 10 },
    inFog: false,
    revealed: true,
  });

  // Wonder district tiles (sacred terrain)
  for (const district of wonderDistricts) {
    tiles.set(tileKey(district.coord), {
      coord: district.coord,
      terrain: 'sacred',
      district,
      resources: { gold: 0, science: 3, production: 3 },
      inFog: false,
      revealed: true,
    });
  }

  // Claim remaining territory tiles for the capital
  for (const t of territory) {
    const k = tileKey(t);
    if (tiles.has(k)) continue; // don't overwrite wonder district tiles
    tiles.set(k, {
      coord: t,
      terrain: 'plains',
      resources: { gold: 0, science: 0, production: 0 },
      inFog: false,
      revealed: true,
    });
  }

  // Detect disconnected cities and generate intermediate tiles with folder structures
  const world: World = {
    tiles,
    cities,
    units: [],
    buildings: [],
    resources: { gold: totalGold, science: totalScience, production: totalProduction },
    generatedAt: Date.now(),
    restAreas: [],
  };

  // Manual map edits (terrain paint, erased hexes, hand-placed cities) are
  // applied before the territory pass so the edited map is the one Voronoi'd.
  applyMapEdits(world, diskRepos ?? repos);

  // Recalculate territories dynamically to prevent overlaps (Civilization Voronoi)
  recalculateAllTerritories(world);

  // Reconnect cities dynamically (BFS + A* + intermediate tiles)
  await reconnectCities(world);

  // The nation layer is editorial: re-apply it last so a hand-picked flag
  // color survives every world regeneration.
  applyNationsToWorld(world);

  return world;
}

export function showMapLoadError(message: string) {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById('map-load-error');
  const el = existing ?? document.createElement('div');
  el.id = 'map-load-error';
  el.textContent = message;
  el.setAttribute('role', 'alert');
  el.style.position = 'fixed';
  el.style.left = '16px';
  el.style.bottom = '16px';
  el.style.zIndex = '9999';
  el.style.maxWidth = '560px';
  el.style.padding = '10px 12px';
  el.style.border = '1px solid #b45309';
  el.style.background = 'rgba(30, 20, 10, 0.92)';
  el.style.color = '#fbbf24';
  el.style.fontFamily = 'monospace';
  if (!existing) document.body.appendChild(el);
}
