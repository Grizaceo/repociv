// ─── RepoCiv — Map editor brush tools (paint, nation, erase, place repo) ──────

import type { Axial } from '../hex.ts';
import { type Unit, tileKey } from '../types.ts';
import {
  eraseHexOp,
  foundCityOp,
  paintHexOp,
  removeCityOp,
  undoEraseHex,
  undoFoundCity,
  undoPaintHex,
  undoRemoveCity,
  type ScannedRepo,
} from '../map.ts';
import { pushMapEdit } from '../mapEditHistory.ts';
import { applyNationsToWorld, assignCityToNation, cityKey, getNationStore } from '../nations.ts';
import { invalidatePathCache } from '../pathfinding.ts';
import { clearMapEditorRepoSelection, selectMapEditorRepo } from '../ui/mapEditor.ts';
import type { Renderer } from '../renderer.ts';

export function applyMapEditorTool(r: Renderer): void {
  const wantsRelocate = r._mapEditorMode && r._mapEditorTool === 'move';
  r._cityRelocateMode = wantsRelocate;
  if (!wantsRelocate) r.clearCityRelocateDrag();
}

export function paintTerrainAt(r: Renderer, coord: Axial): void {
  const terrain = r._mapEditorTerrain;
  const result = paintHexOp(r.state.world, coord, terrain, { record: true });
  if (!result) return;
  // The redo replaces the result: undoing again must use the newest one.
  let current = result;
  pushMapEdit({
    label: 'Pintar',
    undo: () => undoPaintHex(r.state.world, coord, current),
    redo: () => {
      current = paintHexOp(r.state.world, coord, terrain, { record: true }) ?? current;
    },
  });
  // Cached routes do not depend on terrain: repaint them from scratch.
  invalidatePathCache();
  r.state.notifyUpdate();
}

export function assignNationAt(r: Renderer, coord: Axial): void {
  const city = r.state.world.tiles.get(tileKey(coord))?.city;
  if (!city) return;
  const key = cityKey(city);
  const next = r._mapEditorNation;
  const prev = getNationStore().assignments[key] ?? null;
  if (prev === next) return;
  assignCityToNation(key, next);
  applyNationsToWorld(r.state.world);
  pushMapEdit({
    label: `Nación de ${city.name}`,
    undo: () => {
      assignCityToNation(key, prev);
      applyNationsToWorld(r.state.world);
    },
    redo: () => {
      assignCityToNation(key, next);
      applyNationsToWorld(r.state.world);
    },
  });
  r.state.notifyUpdate();
}

export function eraseAt(r: Renderer, coord: Axial): void {
  const tile = r.state.world.tiles.get(tileKey(coord));
  if (!tile) return;
  if (tile.city) {
    const city = tile.city;
    const key = cityKey(city);
    const removed = removeCityOp(r.state.world, city, { record: true });
    if (!removed) return; // the capital is not removable
    let current = removed;
    // Go through GameState so unitMap, selectedUnit, the path cache and the
    // unitRemoved callbacks stay in sync — otherwise a unit coming back with
    // the same id is handed the ghost and never re-enters world.units.
    for (const u of current.units) r.state.removeUnit(u.id);
    pushMapEdit({
      label: `Sacar ${city.name}`,
      undo: () => {
        undoRemoveCity(r.state.world, current);
        for (const u of current.units) r.state.restoreUnit(u);
      },
      redo: () => {
        // Redoing a founding builds a new City, so the object captured here
        // may be gone. The new removal collects the units that joined the
        // city meanwhile.
        const live = r.state.world.cities.find((c) => cityKey(c) === key);
        current = (live && removeCityOp(r.state.world, live, { record: true })) ?? current;
        for (const u of current.units) r.state.removeUnit(u.id);
      },
    });
  } else {
    const removedTile = eraseHexOp(r.state.world, coord, { record: true });
    if (!removedTile) return; // a district belongs to its city
    let current = removedTile;
    pushMapEdit({
      label: 'Borrar hex',
      undo: () => undoEraseHex(r.state.world, current),
      redo: () => {
        current = eraseHexOp(r.state.world, coord, { record: true }) ?? current;
      },
    });
  }
  invalidatePathCache();
  r.state.notifyUpdate();
}

export function placeRepoAt(r: Renderer, coord: Axial): void {
  const repo = r._mapEditorRepo;
  if (!repo) return;
  foundRepoCity(r, repo, coord);
}

/** Found a city for `repo` on `coord`; shared by the editor and add-to-map. */
export function foundRepoCity(r: Renderer, repo: ScannedRepo, coord: Axial): boolean {
  const found = foundCityOp(r.state.world, repo, coord, { record: true });
  if (!found) return false;
  let current = found;
  // Units that appeared in the new city leave through GameState on undo and
  // come back on redo (removeCityFromWorld alone would leave them in unitMap).
  let foundedUnits: Unit[] = [];
  pushMapEdit({
    label: `Fundar ${repo.name}`,
    undo: () => {
      foundedUnits = r.state.world.units.filter(
        (u) => u.cityId === current.city.id || tileKey(u.coord) === tileKey(current.city.coord),
      );
      undoFoundCity(r.state.world, current);
      for (const u of foundedUnits) r.state.removeUnit(u.id);
      // The repo goes back to the picker so it can be founded again (the
      // renderer keeps its own selection even when the bar is not mounted).
      r._mapEditorRepo = repo;
      selectMapEditorRepo(repo);
    },
    redo: () => {
      current = foundCityOp(r.state.world, repo, coord, { record: true }) ?? current;
      for (const u of foundedUnits) r.state.restoreUnit(u);
      r._mapEditorRepo = null;
      clearMapEditorRepoSelection();
    },
  });
  // One city per repo: drop the selection and redraw the bar so the repo
  // leaves the dropdown.
  r._mapEditorRepo = null;
  clearMapEditorRepoSelection();
  invalidatePathCache();
  r.state.notifyUpdate();
  window.dispatchEvent?.(
    new CustomEvent('repociv:city-founded', {
      detail: { repoPath: repo.repoPath ?? repo.path },
    }),
  );
  return true;
}
