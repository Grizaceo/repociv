// ─── RepoCiv — Renderer click routing (units, cities, wonders, map editor) ───

import { tileKey } from '../types.ts';
import type { Renderer } from '../renderer.ts';
import { threeOverlays } from './threeOverlays.ts';

export function handleRendererClick(r: Renderer, e: MouseEvent) {
  // Backstop: even if a code path bypasses the listener-level
  // bailIfLocal() guard (e.g. a future refactor, or direct call from
  // a test), refuse to do global click work while local view owns the
  // canvas. This is Layer 3 of the local-view input isolation.
  if (r.state.viewMode === 'local') return;
  if (r.canvas.dataset['localActive'] === 'true') return;

  const rect = r.canvas.getBoundingClientRect();
  const wx = e.clientX - rect.left;
  const wy = e.clientY - rect.top;
  const coord = r.pickAxial(wx, wy);
  const tile = r.state.world.tiles.get(tileKey(coord));
  const city = tile?.city ?? r.getCityAtScreen(wx, wy);

  // Map editor tools act on the hex and swallow the normal selection.
  if (r._mapEditorMode) {
    switch (r._mapEditorTool) {
      case 'terrain':
        return;
      case 'nation':
        r.assignNationAt(coord);
        return;
      case 'erase':
        r.eraseAt(coord);
        return;
      case 'place':
        r.placeRepoAt(coord);
        return;
      case 'move':
        break;
    }
  }

  // Placing mode: click empty hex → callback, then exit placing mode
  if (r._placingMode) {
    if (!city && !r.state.getUnitAt(coord)) {
      r.onEmptyTileClick?.(coord);
    }
    r.setPlacingMode(false);
    return;
  }

  if (r.actionMode === 'move' && r.selectedUnit) {
    r.state.moveUnit(r.selectedUnit.id, coord);
    r.actionMode = 'none';
    return;
  }

  if (r.actionMode === 'build' && r.selectedUnit && city) {
    const proj = city.currentProject;
    r.state.startBuilding(
      city.id,
      proj?.id ?? `building-${Date.now()}`,
      proj?.name ?? 'New Building',
      proj?.durationSeconds ?? 60,
    );
    r.actionMode = 'none';
    return;
  }

  const unit = r.unitAtPoint(coord, wx, wy);
  if (unit && e.shiftKey && r.onUnitShiftClick) {
    r.onUnitShiftClick(unit);
    return;
  }
  if (unit) {
    r.selectedUnit = unit;
    r.selectedCity = null;
    r.state.selectUnit(unit);
    r.canvas.style.cursor = 'pointer';
    r.onUnitSelect?.(unit);
    return;
  }

  if (city) {
    r.selectedUnit = null;
    r.selectedCity = city;
    r.state.selectUnit(null);
    r.onUnitSelect?.(null);
    r.onCitySelect?.(city.id);
    r.onTileInspect?.(city.name, city.coord, city.id);
    // City panel (onCitySelect) is enough — no 3D billboard overlay.
    if (r.worldRenderMode === 'webgl') {
      threeOverlays.tilePopup?.clearTilePopup();
    }
    return;
  }

  // Empty tile click: clear any existing 3D popup.
  if (r.worldRenderMode === 'webgl') {
    threeOverlays.tilePopup?.clearTilePopup();
  }

  r.selectedUnit = null;
  r.selectedCity = null;
  r.state.selectUnit(null);
  r.onUnitSelect?.(null);
}
