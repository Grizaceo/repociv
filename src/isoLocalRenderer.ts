import type { LocalRoom, LocalTile } from './types.ts';
import { ISO_TILE_W, ISO_WALL_H } from './isoOfficeSprites.ts';
import { drawIsoZones, drawIsoZonePaintPreview } from './isoLocalZones.ts';
import { monoFont } from './isoRenderStyle.ts';
import { drawIsoPowerOverlay } from './isoPowerOverlay.ts';
import { drawIsoTemperatureOverlay } from './isoTemperatureOverlay.ts';
import { drawIsoDebugOverlay } from './isoDebugOverlay.ts';
export { isoUnproject } from './isoGeometry.ts';

import {
  drawIsoRoomLabel,
  drawIsoNpc,
  drawIsoHoveredTile,
  drawIsoWindowLightRays,
  drawIsoWorkbenchCluster,
  extColorFor,
  drawIsoWorkbenchTooltip,
} from './isoLocal/overlays.ts';
import { drawIsoUnit } from './isoLocal/units.ts';
import { drawIsoTile } from './isoLocal/tiles.ts';
import { isoProject } from './isoLocal/shared.ts';
import type { IsoRenderState } from './isoLocal/shared.ts';
export { isoProject } from './isoLocal/shared.ts';
export type { IsoRenderState } from './isoLocal/shared.ts';
export { drawIsoTile } from './isoLocal/tiles.ts';
export { isUnitMoving, computeUnitDirAngle, drawIsoUnit } from './isoLocal/units.ts';

export function renderIso(state: IsoRenderState) {
  const { world, localUnits, dt, lodLow, view, ctx } = state;

  for (let y = view.y0; y <= view.y1; y++) {
    for (let x = view.x0; x <= view.x1; x++) {
      const tile = world.grid[y]?.[x];
      if (!tile || tile.type !== 'door') continue;
      const key = `${x},${y}`;
      const dpx = isoProject(x, y).px;
      const dpy = isoProject(x, y).py;

      let minD = Infinity;
      for (const unit of localUnits) {
        let gx: number, gy: number;
        if (unit.path.length > 0 && unit.pathIndex < unit.path.length) {
          const from = unit.path[unit.pathIndex]!;
          const to = unit.path[Math.min(unit.pathIndex + 1, unit.path.length - 1)]!;
          const t = unit.pathProgress;
          gx = from.x + (to.x - from.x) * t;
          gy = from.y + (to.y - from.y) * t;
        } else {
          gx = unit.gridX;
          gy = unit.gridY;
        }
        const up = isoProject(gx, gy);
        const d = Math.hypot(up.px - dpx, up.py - dpy) / ISO_TILE_W;
        if (d < minD) minD = d;
      }

      const targetOpen = Math.max(0, Math.min(1, (1.8 - minD) * 1.5));
      let currentOpen = state.doorOpenStates.get(key) ?? 0;
      currentOpen = currentOpen + (targetOpen - currentOpen) * (1 - Math.exp(-dt * 12));
      state.doorOpenStates.set(key, currentOpen);
    }
  }

  if (state.isoStaticLayer) {
    ctx.drawImage(state.isoStaticLayer, state.isoStaticOffsetX, state.isoStaticOffsetY);
  }

  const tiles: Array<{ x: number; y: number; tile: LocalTile; z: number }> = [];
  for (let y = view.y0; y <= view.y1; y++) {
    for (let x = view.x0; x <= view.x1; x++) {
      const tile = world.grid[y]?.[x];
      if (!tile) continue;
      if (
        tile.type === 'floor' ||
        tile.type === 'path' ||
        tile.type === 'wall' ||
        tile.type === 'vent' // drawn as wall in the static layer
      )
        continue;
      const z =
        tile.type === 'door' || tile.type === 'window' ? 2 : tile.type === 'workbench' ? 1 : 0;
      tiles.push({ x, y, tile, z });
    }
  }
  tiles.sort((a, b) => {
    const d = a.x + a.y - (b.x + b.y);
    return d !== 0 ? d : a.z - b.z;
  });

  const activeWbIds = new Set(
    localUnits
      .filter((u) => u.state === 'working_on_file' && u.currentWorkbenchId)
      .map((u) => u.currentWorkbenchId),
  );

  // Desks always render individually — the area-scaled grid layout
  // guarantees they fit. The cluster pill panel is only an overflow
  // summary for rooms with more files than placed desks.
  const isoClusterMap = new Map<string, { room: LocalRoom; extensions: string[] }>();
  for (const room of world.rooms) {
    const placed = room.layoutPlan?.deskCount ?? 0;
    if (room.workbenches.length <= placed || room.workbenches.length < 3) continue;
    isoClusterMap.set(room.id, { room, extensions: room.workbenches.map((wb) => wb.extension) });
  }

  for (const { x, y, tile } of tiles) {
    drawIsoTile(state, tile, x, y, world, activeWbIds);
  }

  for (const { room, extensions } of isoClusterMap.values()) {
    drawIsoWorkbenchCluster(state, room, extensions);
  }

  const npcEntries = (world.npcs ?? [])
    .filter(
      (n) => n.gridX >= view.x0 && n.gridX <= view.x1 && n.gridY >= view.y0 && n.gridY <= view.y1,
    )
    .map((n) => ({ npc: n, sortKey: n.gridX + n.gridY }));
  npcEntries.sort((a, b) => a.sortKey - b.sortKey);
  for (const { npc } of npcEntries) {
    drawIsoNpc(state, npc);
  }

  const unitEntries = localUnits.map((u) => {
    let gx: number, gy: number;
    if (u.path.length > 0 && u.pathIndex < u.path.length) {
      const from = u.path[u.pathIndex]!;
      const to = u.path[Math.min(u.pathIndex + 1, u.path.length - 1)]!;
      const t = u.pathProgress;
      gx = from.x + (to.x - from.x) * t;
      gy = from.y + (to.y - from.y) * t;
    } else {
      gx = u.gridX;
      gy = u.gridY;
    }
    return { unit: u, gx, gy, sortKey: gx + gy };
  });
  unitEntries.sort((a, b) => a.sortKey - b.sortKey);

  drawIsoWindowLightRays(state, world, view);

  for (const { unit, gx, gy } of unitEntries) {
    drawIsoUnit(state, unit, gx, gy);
  }

  if (!lodLow) {
    for (const room of world.rooms) {
      drawIsoRoomLabel(state, room);
    }
  }

  // P2: Workbench labels — auto-visible when zoomed in, respect manual toggle
  if (!lodLow) {
    const cam = state.cam;
    // Auto-show labels when zoom >= 0.7, or when overlay is manually toggled on
    const labelAlpha = state.workbenchLabelOverlay
      ? 1
      : Math.max(0, Math.min(1, (cam.zoom - 0.5) / 0.3)); // fade 0.5→0.8
    if (labelAlpha > 0.02) {
      for (let y = view.y0; y <= view.y1; y++) {
        for (let x = view.x0; x <= view.x1; x++) {
          const tile = world.grid[y]?.[x];
          if (tile?.type !== 'workbench' || !tile.workbench) continue;
          // Skip high-density rooms (cluster pills handle those)
          const room = tile.roomId ? world.rooms.find((r) => r.id === tile.roomId) : undefined;
          if (room && room.workbenches.length >= 3) continue;

          const base = isoProject(x, y);
          const name = tile.workbench.fileName;
          const short = name.length > 10 ? name.slice(0, 8) + '..' : name;
          ctx.font = `bold 5px ${monoFont(state)}`;
          const textW = ctx.measureText(short).width + 6;
          const labelW = Math.max(24, textW);
          const labelH = 8;
          // Y offset scales with zoom to avoid overlapping agent sprites
          const yOffset = ISO_WALL_H + 6 + (cam.zoom > 1.2 ? 4 : 0);
          const lx = base.px - labelW / 2;
          const ly = base.py - yOffset;

          ctx.save();
          ctx.globalAlpha = labelAlpha;
          ctx.fillStyle = 'rgba(20, 20, 30, 0.8)';
          ctx.beginPath();
          ctx.roundRect(lx, ly, labelW, labelH, 2);
          ctx.fill();
          // Extension color dot
          const extCol = extColorFor(tile.workbench.extension);
          ctx.fillStyle = extCol;
          ctx.beginPath();
          ctx.arc(lx + 4, ly + labelH / 2, 1.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#E2E8F0';
          ctx.font = `bold 5px ${monoFont(state)}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(short, base.px + 2, ly + labelH / 2);
          ctx.restore();
        }
      }
    }
  }

  // P2: Hover tooltip for workbench — full path, ext dot, test badge
  if (state.hoveredTile) {
    const ht = world.grid[state.hoveredTile.y]?.[state.hoveredTile.x];
    if (ht?.type === 'workbench' && ht.workbench) {
      drawIsoWorkbenchTooltip(state, ht.workbench);
    }
  }

  if (state.powerOverlay && world.powerGrid) {
    drawIsoPowerOverlay(state, world, view);
  }
  if (state.temperatureOverlay && world.roomClimates) {
    drawIsoTemperatureOverlay(state, world, view);
  }
  if (world.zones && world.zones.length > 0) {
    drawIsoZones(state, world, view);
  }
  if (state.zonePaintMode && state.zonePaintStart && state.zonePaintCurrent) {
    drawIsoZonePaintPreview(state, view);
  }
  if (state.hoveredTile) {
    drawIsoHoveredTile(state, state.hoveredTile);
  }
  if (state.debugOverlay) {
    drawIsoDebugOverlay(state, world, localUnits);
  }
}
