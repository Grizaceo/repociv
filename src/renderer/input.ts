// ─── RepoCiv — Renderer input: mouse, keyboard, drag gestures on the world canvas ─

import { screenToWorld, clampZoom } from '../hex.ts';
import { type Tile, tileKey } from '../types.ts';
import { openCapitalPanel } from '../ui/lazyPanels.ts';
import { hideUnitPanel } from '../ui/panel.ts';
import {
  interpretUnitDrag,
  interpretCityToCityDrag,
  interpretAreaSelect,
  contextMenuForCity,
  contextMenuForUnit,
} from '../spatialDirectives.ts';
import { hideDirectivePreview, hideContextMenu } from '../ui/spatialPreview.ts';
import { moveCitySync, reconnectCities, undoMoveCity } from '../map.ts';
import { beginMapEditGroup, pushMapEdit } from '../mapEditHistory.ts';
import { invalidatePathCache } from '../pathfinding.ts';
import { refreshCityList } from '../ui/constructionPanel.ts';
import { isBoxDrag, unitsInBox } from '../rts/boxSelect.ts';
import { ORBIT_MMB_SENSITIVITY, clampOrbitPitch } from '../three/cameraOrbit.ts';
import type { Renderer } from '../renderer.ts';

export function setupRendererInput(r: Renderer) {
  // Phase 6+: when local view is active, the canvas is shared with
  // LocalRenderer (same element, both register listeners). The local
  // renderer is the legitimate owner of clicks in that mode, and its
  // listeners use stopImmediatePropagation() to block propagation to
  // other canvas listeners. We belt-and-suspenders r on our side
  // with an early-return so we never run global pickAxial / gesture
  // state logic while the user is interacting with the local 2D iso
  // view. Symptom: "ciertas casillas en local view abren ventanas
  // de otras ciudades" (2026-06-12, recurring).
  const bailIfLocal = () => {
    // Two-channel guard: state viewMode is the source of truth, and
    // the canvas's data-local-active attribute is updated in render()
    // as a parallel signal. Either one being set short-circuits the
    // global click handlers. This is the Layer 1 + Layer 3 input
    // isolation (Layer 2 is stopImmediatePropagation in localRenderer).
    if (r.state.viewMode === 'local') return true;
    if (r.canvas.dataset['localActive'] === 'true') return true;
    return false;
  };

  // ── mousedown: decide gesture mode ──────────────────────────────────────
  r.canvas.addEventListener('mousedown', (e) => {
    // Kill the browser's middle-click autoscroll before any other work.
    if (e.button === 1) e.preventDefault();
    if (bailIfLocal()) return;
    if (e.button === 1) {
      r.beginCameraOrbit(e);
      return;
    }
    if (e.button !== 0) return;
    const rect = r.canvas.getBoundingClientRect();
    const wx = e.clientX - rect.left;
    const wy = e.clientY - rect.top;
    const coord = r.pickAxial(wx, wy);
    const tile = r.state.world.tiles.get(tileKey(coord)) ?? null;

    // Map editor: the terrain brush paints on press and keeps painting
    // while the pointer moves. The "move" tool falls through to the city
    // relocate branch below (it reuses the same drag machinery). The other
    // tools act on the hex, so they must claim the gesture before the unit
    // drag branch — otherwise a unit standing on the hex swallows the click.
    if (r._mapEditorMode && r._mapEditorTool !== 'move') {
      if (r._mapEditorTool === 'terrain') {
        // One stroke (mousedown → mouseup) is one undo step.
        beginMapEditGroup('Pintar');
        r._mapEditorPainting = true;
        r.paintTerrainAt(coord);
      }
      r.dragStart = { x: e.clientX, y: e.clientY };
      r.camStart = { x: r.cam.x, y: r.cam.y };
      r.gestureMode = 'camera_pan';
      r.isDragging = false;
      return;
    }

    if (r._cityRelocateMode && tile?.city) {
      r.dragStart = { x: e.clientX, y: e.clientY };
      r.camStart = { x: r.cam.x, y: r.cam.y };
      r.dragStartPos = { x: e.clientX, y: e.clientY };
      r.draggedCity = tile.city;
      r.dragCityRepoPath = r._cityRelocatePanelRepoPath ?? tile.city.repoPath ?? null;
      r._cityRelocatePanelRepoPath = null;
      r.relocateDragActive = false;
      r.cityGhostScreenPos = { x: wx, y: wy };
      r.gestureMode = 'camera_pan';
      r.isDragging = false;
      return;
    }

    r.dragStart = { x: e.clientX, y: e.clientY };
    r.camStart = { x: r.cam.x, y: r.cam.y };

    // Priority 0 (RTS): Ctrl/Cmd + drag = box select agents, even from a unit.
    if ((e.ctrlKey || e.metaKey) && r.onUnitsBoxSelected) {
      r.gestureMode = 'box_select';
      r.areaStart = { x: wx, y: wy };
      r.areaEnd = { x: wx, y: wy };
      r.isDragging = false;
      return;
    }

    // Priority 1: unit drag (unit under cursor — its slot when it shares the
    // hex; the centre of a city hex is the city, see unitAtPoint)
    const unitHere = r.unitAtPoint(coord, wx, wy);
    if (unitHere) {
      r.gestureMode = 'unit_drag';
      r.draggedUnit = unitHere;
      r.isDragging = false; // don't pan while dragging unit
      return;
    }

    // Priority 2: route (Shift + city tile)
    if (e.shiftKey && tile?.city) {
      r.gestureMode = 'route';
      r.routeFromCity = { tile, coord };
      r.isDragging = false;
      return;
    }

    // Priority 3: area select (Shift + empty tile)
    if (e.shiftKey) {
      r.gestureMode = 'area_select';
      r.areaStart = { x: wx, y: wy };
      r.areaEnd = { x: wx, y: wy };
      r.isDragging = false;
      return;
    }

    // Default: camera pan
    r.gestureMode = 'camera_pan';
    r.isDragging = true;
  });

  // ── mousemove ────────────────────────────────────────────────────────────
  r.canvas.addEventListener('mousemove', (e) => {
    if (bailIfLocal()) return;
    const rect = r.canvas.getBoundingClientRect();
    const wx = e.clientX - rect.left;
    const wy = e.clientY - rect.top;
    r.hoveredHex = r.pickAxial(wx, wy);
    r.updateUnitTooltip(e.clientX, e.clientY);

    // Map editor: keep painting while the pointer is down.
    if (r._mapEditorMode && r._mapEditorTool === 'terrain' && r._mapEditorPainting) {
      r.paintTerrainAt(r.hoveredHex);
    }

    if (r._cityRelocateMode && r.draggedCity && r.dragStartPos) {
      const dx = e.clientX - r.dragStartPos.x;
      const dy = e.clientY - r.dragStartPos.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) r.relocateDragActive = true;
      r.cityGhostScreenPos = { x: wx, y: wy };
    }

    if (r.gestureMode === 'camera_orbit') {
      const dx = e.clientX - r.dragStart.x;
      const dy = e.clientY - r.dragStart.y;
      r.cam.yaw = r._orbitStartYaw - dx * ORBIT_MMB_SENSITIVITY;
      r.cam.pitch = clampOrbitPitch(r._orbitStartPitch - dy * ORBIT_MMB_SENSITIVITY);
    }

    if (r.gestureMode === 'camera_pan' && r.isDragging) {
      const dx = (wx - r.dragStart.x) / r.cam.zoom;
      const dy = (wy - r.dragStart.y) / r.cam.zoom;
      r.cam.x = r.camStart.x - dx;
      r.cam.y = r.camStart.y - dy;
    }

    if (r.gestureMode === 'unit_drag' && r.draggedUnit) {
      r.ghostScreenPos = { x: wx, y: wy };
      r.canvas.style.cursor = 'grabbing';
      // Fase 9: notify tooltip of drag position + drop target context
      if (r.onDragUpdate && r.hoveredHex) {
        const dropTile = r.state.world.tiles.get(tileKey(r.hoveredHex));
        const dropCity = dropTile?.city;
        r.onDragUpdate(
          'drag_unit_to_city',
          r.draggedUnit.id,
          { x: e.clientX, y: e.clientY },
          dropCity
            ? {
                cityId: dropCity.id,
                cityName: dropCity.name,
              }
            : undefined,
        );
      }
    }

    if ((r.gestureMode === 'area_select' || r.gestureMode === 'box_select') && r.areaStart) {
      r.areaEnd = { x: wx, y: wy };
    }

    if (r.gestureMode === 'camera_orbit') {
      r.canvas.style.cursor = 'grabbing';
    } else if (
      r.gestureMode === 'camera_pan' &&
      r._cityRelocateMode &&
      r.draggedCity &&
      r.relocateDragActive
    ) {
      r.canvas.style.cursor = 'grabbing';
    } else if (r.gestureMode === 'camera_pan') {
      if (r.isDragging) {
        r.canvas.style.cursor = 'grabbing';
      } else {
        r.applyIdleCursor(wx, wy);
      }
    }
  });

  // ── mouseup: resolve gesture ─────────────────────────────────────────────
  r.canvas.addEventListener('mouseup', (e) => {
    if (bailIfLocal()) return;
    if (e.button === 1) {
      r.endCameraOrbit(e);
      return;
    }
    if (e.button !== 0) return;
    const rect = r.canvas.getBoundingClientRect();
    const wx = e.clientX - rect.left;
    const wy = e.clientY - rect.top;
    const screenPos = { x: e.clientX, y: e.clientY };

    // The terrain brush stops painting when the button comes up.
    r.endMapEditorStroke();

    switch (r.gestureMode) {
      case 'unit_drag': {
        const unit = r.draggedUnit;
        const dragged = unit ? r.wasDrag(e) : false;
        if (unit && dragged) {
          // Dragged to a tile → interpret as spatial directive
          const coord = r.pickAxial(wx, wy);
          const toTile = r.state.world.tiles.get(tileKey(coord));
          if (toTile) {
            const directive = interpretUnitDrag({
              unit,
              fromCoord: unit.coord,
              toTile,
              shiftHeld: e.shiftKey,
            });
            if (directive) {
              r.state.moveUnit(unit.id, coord);
              r.onSpatialGesture?.(directive, screenPos);
            } else {
              // No city target → treat as move order
              r.state.moveUnit(unit.id, coord);
            }
          }
        } else if (unit && e.shiftKey && r.onUnitShiftClick) {
          // Shift+short click on unit → toggle it in the RTS multi-selection
          r.onUnitShiftClick(unit);
        } else if (unit) {
          // Short click on unit → select
          r.selectedUnit = unit;
          r.state.selectUnit(unit);
          r.onUnitSelect?.(unit);
        }
        r.draggedUnit = null;
        r.ghostScreenPos = null;
        break;
      }

      case 'route': {
        if (r.routeFromCity && r.wasDrag(e)) {
          const coord = r.pickAxial(wx, wy);
          const toTile = r.state.world.tiles.get(tileKey(coord));
          if (toTile?.city && toTile.city.id !== r.routeFromCity.tile.city?.id) {
            const directive = interpretCityToCityDrag({
              fromCity: r.routeFromCity.tile.city!,
              toCity: toTile.city,
              fromCoord: r.routeFromCity.coord,
              toCoord: coord,
              selectedUnit: r.selectedUnit,
            });
            if (directive) r.onSpatialGesture?.(directive, screenPos);
          }
        }
        r.routeFromCity = null;
        break;
      }

      case 'area_select': {
        if (r.areaStart && r.areaEnd && r.wasDrag(e)) {
          const minX = Math.min(r.areaStart.x, r.areaEnd.x);
          const maxX = Math.max(r.areaStart.x, r.areaEnd.x);
          const minY = Math.min(r.areaStart.y, r.areaEnd.y);
          const maxY = Math.max(r.areaStart.y, r.areaEnd.y);
          const selected: Tile[] = [];
          for (const tile of r.state.world.tiles.values()) {
            const px = r.tilePixelPos(tile.coord, tile);
            // Convert world→screen
            const sx = (px.x - r.cam.x) * r.cam.zoom + r.cam.cx;
            const sy = (px.y - r.cam.y) * r.cam.zoom + r.cam.cy;
            if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) selected.push(tile);
          }
          const directive = interpretAreaSelect({
            tiles: selected,
            selectedUnit: r.selectedUnit,
          });
          if (directive) r.onSpatialGesture?.(directive, screenPos);
        }
        r.areaStart = null;
        r.areaEnd = null;
        break;
      }

      case 'box_select': {
        if (r.areaStart && r.areaEnd) {
          const box = {
            x0: r.areaStart.x,
            y0: r.areaStart.y,
            x1: r.areaEnd.x,
            y1: r.areaEnd.y,
          };
          if (isBoxDrag(box)) {
            const ids = unitsInBox(
              r.state.world.units,
              (u) => {
                const px = r.tilePixelPos(u.coord);
                return {
                  x: (px.x - r.cam.x) * r.cam.zoom + r.cam.cx,
                  y: (px.y - r.cam.y) * r.cam.zoom + r.cam.cy,
                };
              },
              box,
            );
            r.onUnitsBoxSelected?.(ids, e.shiftKey);
          }
        }
        r.areaStart = null;
        r.areaEnd = null;
        break;
      }

      case 'camera_orbit':
        break;

      case 'camera_pan': {
        if (r._cityRelocateMode && r.draggedCity && r.dragStartPos) {
          const dsp = r.dragStartPos;
          const dragMoved = Math.abs(e.clientX - dsp.x) > 3 || Math.abs(e.clientY - dsp.y) > 3;
          const dropCoord = r.pickAxial(wx, wy);
          const dc = r.draggedCity;
          const path = r.dragCityRepoPath;
          if (dragMoved) {
            // Stack the move in r turn: a Ctrl+Z right after the drop must
            // undo the move, not the edit before it. Reconnecting is async
            // and happens after.
            const moved = moveCitySync(r.state.world, dc.id, dropCoord, path);
            if (moved) {
              let current = moved;
              pushMapEdit({
                label: `Mover ${moved.city.name}`,
                undo: () => {
                  undoMoveCity(r.state.world, current);
                  void reconnectCities(r.state.world);
                },
                redo: () => {
                  // Synchronous so an immediate undo already has the new
                  // result (the copies the previous undo put back must not
                  // be reused).
                  current =
                    moveCitySync(r.state.world, current.city.id, current.to, path) ?? current;
                  void reconnectCities(r.state.world);
                },
              });
              invalidatePathCache();
              r.state.notifyUpdate();
              refreshCityList();
              void reconnectCities(r.state.world).then(() => r.state.notifyUpdate());
              // Inside the map editor the mode stays open: the next city can
              // be dragged right away.
              if (!r._mapEditorMode) r.setCityRelocateMode(false);
            }
          } else {
            const t = r.state.world.tiles.get(tileKey(dropCoord));
            if (t?.city) {
              r.onCitySelect?.(t.city.id);
              r.onTileInspect?.(t.city.name, dropCoord, t.city.id);
            }
          }
          r.clearCityRelocateDrag();
          break;
        }
        if (!r.wasDrag(e)) r.handleClick(e);
        break;
      }
    }

    r.gestureMode = 'camera_pan';
    r.isDragging = false;
    r.applyIdleCursor(wx, wy);
  });

  // ── auxclick: middle-click default is autoscroll; never let it through ──
  r.canvas.addEventListener('auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });

  // ── wheel: zoom ──────────────────────────────────────────────────────────
  r.canvas.addEventListener(
    'wheel',
    (e) => {
      if (bailIfLocal()) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      const newZoom = clampZoom(r.cam.zoom * factor, 0.15, 4);
      const rect = r.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const before = screenToWorld(r.cam, mx, my);
      r.cam.zoom = newZoom;
      const after = screenToWorld(r.cam, mx, my);
      r.cam.x += before.wx - after.wx;
      r.cam.y += before.wy - after.wy;
    },
    { passive: false },
  );

  // ── contextmenu (right-click): unit OR city menu ─────────────────────────
  r.canvas.addEventListener('contextmenu', (e) => {
    if (bailIfLocal()) return;
    e.preventDefault();
    r.actionMode = 'none';
    const rect = r.canvas.getBoundingClientRect();
    const wx = e.clientX - rect.left;
    const wy = e.clientY - rect.top;
    const coord = r.pickAxial(wx, wy);
    const tile = r.state.world.tiles.get(tileKey(coord));
    // Priority 1: a unit is under the cursor → unit action menu
    // (Mover / Construir / Dormir / Información).
    const hitUnit = r.unitAtPoint(coord, wx, wy);
    if (hitUnit) {
      const items = contextMenuForUnit(hitUnit, {
        onMove: () => {
          r.selectedUnit = hitUnit;
          r.state.selectUnit(hitUnit);
          r.setActionMode('move');
        },
        onBuild: () => {
          r.selectedUnit = hitUnit;
          r.state.selectUnit(hitUnit);
          r.setActionMode('build');
        },
        onSleep: () => {
          r.selectedUnit = hitUnit;
          r.state.selectUnit(hitUnit);
          r.state.setUnitState(hitUnit.id, 'sleeping');
        },
        onInfo: () => {
          r.selectedUnit = hitUnit;
          r.state.selectUnit(hitUnit);
          r.onUnitSelect?.(hitUnit);
        },
        onHide: () => {
          // Visual dismiss: removes the unit from the macro map but keeps
          // it alive in state (missions/chat/backend untouched). Restore
          // with U, or by selecting it from the hero bar.
          r.state.hideUnit(hitUnit.id);
          if (r.selectedUnit?.id === hitUnit.id) {
            r.selectedUnit = null;
            r.state.selectUnit(null);
            hideUnitPanel();
          }
        },
      });
      r.onContextMenu?.(items, { x: e.clientX, y: e.clientY });
      return;
    }
    // Priority 2: city tile — the action menu only opens once the
    // selected unit actually stands on the city (the agent "arrived").
    // Right-click on a city the unit hasn't reached is a move order
    // like any other hex, so it falls through to the walkUnitTo below.
    const selectedHere =
      r.selectedUnit !== null && tileKey(r.selectedUnit.coord) === tileKey(coord);
    if (tile?.city && selectedHere) {
      const items = contextMenuForCity(tile.city, r.selectedUnit);
      if (items.length > 0) {
        r.onContextMenu?.(items, { x: e.clientX, y: e.clientY });
        return;
      }
    }
    // Priority 3: any other hex (empty, or a city without an arrived
    // unit) → Civ-style move order for the selected unit (relocation,
    // not a mission leg — walkUnitTo preserves its state on arrival).
    // With nothing selected, right-click only closes overlays.
    hideDirectivePreview();
    hideContextMenu();
    if (!r._mapEditorMode && !r._placingMode && r.selectedUnit) {
      r.state.walkUnitTo(r.selectedUnit.id, coord);
      return;
    }
    r.selectedUnit = null;
  });

  // ── mouseleave: hide unit tooltip ────────────────────────────────────────
  r.canvas.addEventListener('mouseleave', () => {
    if (bailIfLocal()) return;
    if (r.unitTooltipEl) r.unitTooltipEl.style.display = 'none';
  });

  // ── dblclick: enter RimWorld local view ──────────────────────────────────
  r.canvas.addEventListener('dblclick', (e) => {
    if (bailIfLocal()) return;
    const rect = r.canvas.getBoundingClientRect();
    const wx = e.clientX - rect.left;
    const wy = e.clientY - rect.top;
    const coord = r.pickAxial(wx, wy);
    const tile = r.state.world.tiles.get(tileKey(coord));
    const city = tile?.city ?? r.getCityAtScreen(wx, wy);

    // Priority 1: wonder district hex
    if (tile?.district?.type === 'wonder' && tile.district.wonderType) {
      const wonderType = tile.district.wonderType as import('../types').WonderType;
      void import('../ui/wonderVignette.ts').then((m) => m.openWonderVignette(wonderType));
      return;
    }

    // Priority 2: legacy wonder sprite hit test (small circles near capital)
    const wonder = r.hitWonderAt(wx, wy);
    if (wonder) {
      void import('../ui/wonderVignette.ts').then((m) =>
        m.openWonderVignette(wonder as import('../types').WonderType),
      );
      return;
    }

    // Priority 3: capital city → capital panel
    if (city) {
      if (city.isCapital) {
        openCapitalPanel();
        return;
      }
      const cityId = city.id;
      void r.preloadLocalRenderer();
      r.onEnterLocal?.(cityId, cityId);
    }
  });

  // ── Keyboard: arrows/WASD smooth pan (macro + local), Esc returns ───────
  const panKey = (e: KeyboardEvent): 'up' | 'down' | 'left' | 'right' | null => {
    if (e.ctrlKey || e.altKey || e.metaKey) return null;
    switch (e.key) {
      case 'ArrowUp':
      case 'w':
      case 'W':
        return 'up';
      case 'ArrowDown':
      case 's':
      case 'S':
        return 'down';
      case 'ArrowLeft':
      case 'a':
      case 'A':
        return 'left';
      case 'ArrowRight':
      case 'd':
      case 'D':
        return 'right';
      default:
        return null;
    }
  };
  const yawKey = (e: KeyboardEvent): 'ccw' | 'cw' | null => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;
    switch (e.key) {
      case 'q':
      case 'Q':
        return 'ccw';
      case 'e':
      case 'E':
        return 'cw';
      default:
        return null;
    }
  };
  window.addEventListener('keydown', (e) => {
    // Never hijack typing in inputs/textareas
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const dir = panKey(e);
    if (dir) {
      e.preventDefault();
      r.panDirs.add(dir);
      return;
    }
    const yaw = yawKey(e);
    if (yaw) {
      e.preventDefault();
      r.yawDirs.add(yaw);
      return;
    }
    if (e.key === 'Shift') r._panFast = true;
    if (e.key === 'Escape' && r.state.viewMode === 'local') {
      r.state.enterMacroView();
    }
  });
  window.addEventListener('keyup', (e) => {
    const dir = panKey(e);
    if (dir) r.panDirs.delete(dir);
    const yaw = yawKey(e);
    if (yaw) r.yawDirs.delete(yaw);
    if (e.key === 'Shift') r._panFast = false;
  });
  // If the window loses focus while a pan/orbit key is held, release it so
  // the map doesn't keep scrolling/spinning when the user alt-tabs away.
  window.addEventListener('blur', () => {
    r.panDirs.clear();
    r.yawDirs.clear();
    r._panFast = false;
    // Alt-tabbing with the brush button held also ends the stroke.
    r.endMapEditorStroke();
  });
  // MMB released off-canvas: drop the grabbing cursor without a click.
  // LMB released off-canvas: stop the terrain brush (the canvas mouseup
  // never fires when the pointer is over a panel or the toolbar).
  window.addEventListener('mouseup', (e) => {
    if (e.button === 1) r.endCameraOrbit(e);
    if (e.button === 0) r.endMapEditorStroke();
  });
}
