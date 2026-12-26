// ─── Tile rendering (floor, walls, iso tiles, canvas drawing) ──────────────
import type { LocalTile, LocalUnit, LocalWorld } from '../types.ts';
import {
  EXT_COLOR,
  adjustBrightness as _adjustBrightness,
  drawSofaTile as drawSofaTileModule,
  drawWatercoolerTile as drawWatercoolerTileModule,
  drawWindowTile as drawWindowTileModule,
} from '../local2dAssets.ts';
import {
  drawFloorBackground,
  drawPathBackground,
  drawWallFacade,
  drawDoorTile,
  drawDebrisTile,
} from './tiles/structure.ts';
import {
  drawKioskTile,
  drawWorkbenchTile,
  drawPowerSourceTile,
  drawPowerConsumerTile,
  drawBedTile,
  drawHeaterTile,
  drawCoolerTile,
  drawVentTile,
} from './tiles/devices.ts';
import {
  drawStandingDeskTile,
  drawPhoneBoothTile,
  drawBreakAreaTile,
  drawMeetingRoomTile,
  drawWhiteboardTile,
  drawServerRackTile,
  drawPlanterTile,
  drawReceptionTile,
  drawStairsTile,
} from './tiles/furniture.ts';

const TILE_SIZE = 32;

// ─── Dynamic Tiles (doors, workbench glow) ──────────────────────────────────

export function drawDynamicDoorTile(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  dt: number,
  localUnits: LocalUnit[],
  world: LocalWorld | null,
  doorOpenStates: Map<string, number>,
): void {
  const px = tile.x * TILE_SIZE;
  const py = tile.y * TILE_SIZE;
  const s = TILE_SIZE;
  const key = `${tile.x},${tile.y}`;
  const room = tile.roomId ? world?.rooms.find((r) => r.id === tile.roomId) : undefined;
  const zone = room?.zoneType;
  const isGlass = zone === 'team_cluster' || zone === 'meeting';
  const dpx = px + s / 2;
  const dpy = py + s / 2;

  let minD = Infinity;
  for (const unit of localUnits) {
    let ux: number, uy: number;
    if (unit.path.length > 0 && unit.pathIndex < unit.path.length) {
      const from = unit.path[unit.pathIndex]!;
      const to = unit.path[Math.min(unit.pathIndex + 1, unit.path.length - 1)]!;
      const t = unit.pathProgress;
      ux = (from.x + (to.x - from.x) * t) * TILE_SIZE + TILE_SIZE / 2;
      uy = (from.y + (to.y - from.y) * t) * TILE_SIZE + TILE_SIZE / 2;
    } else {
      ux = unit.gridX * TILE_SIZE + TILE_SIZE / 2;
      uy = unit.gridY * TILE_SIZE + TILE_SIZE / 2;
    }
    const d = Math.hypot(ux - dpx, uy - dpy) / TILE_SIZE;
    if (d < minD) minD = d;
  }

  const openPct = Math.max(0, Math.min(1, (1.8 - minD) * 1.5));
  let currentOpen = doorOpenStates.get(key) ?? 0;
  currentOpen = currentOpen + (openPct - currentOpen) * (1 - Math.exp(-dt * 12));
  doorOpenStates.set(key, currentOpen);

  const panelW = s / 2;
  const offset = panelW * currentOpen;

  ctx.save();
  if (isGlass) {
    ctx.fillStyle = 'rgba(220, 240, 255, 0.3)';
    ctx.fillRect(px - offset, py + 1, panelW, s - 2);
    ctx.fillRect(px + panelW + offset, py + 1, panelW, s - 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px - offset + 0.5, py + 1.5, panelW - 1, s - 3);
    ctx.strokeRect(px + panelW + offset + 0.5, py + 1.5, panelW - 1, s - 3);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(px - offset, py + s / 2 - 1, panelW, 2);
    ctx.fillRect(px + panelW + offset, py + s / 2 - 1, panelW, 2);
  } else {
    ctx.fillStyle = '#F5E6D3';
    ctx.fillRect(px - offset, py + 1, panelW, s - 2);
    ctx.strokeStyle = 'rgba(212, 165, 116, 0.4)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px - offset + 0.5, py + 1.5, panelW - 1, s - 3);
    ctx.fillRect(px + panelW + offset, py + 1, panelW, s - 2);
    ctx.strokeRect(px + panelW + offset + 0.5, py + 1.5, panelW - 1, s - 3);
  }
  ctx.restore();
}

export function drawDynamicWorkbenchTile(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  localUnits: LocalUnit[],
  spawnSparkFn: (x: number, y: number, color: string) => void,
): void {
  const wb = tile.workbench;
  if (!wb) return;
  const activeUnit = localUnits.find(
    (u) => u.state === 'working_on_file' && u.currentWorkbenchId === wb.id,
  );
  if (!activeUnit) return;

  const px = tile.x * TILE_SIZE;
  const py = tile.y * TILE_SIZE;
  const s = TILE_SIZE;
  const now = performance.now();
  const extColor = EXT_COLOR[wb.extension] ?? '#888';

  ctx.save();
  ctx.shadowColor = extColor;
  ctx.shadowBlur = 10 + 4 * Math.sin(now / 250);
  ctx.fillStyle = '#0f0f12';
  ctx.fillRect(px + 6, py + 5, s - 12, 9);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(px + 6, py + 5, s - 12, 9);
  ctx.clip();
  ctx.fillStyle = extColor;
  ctx.globalAlpha = 0.75;
  const scrollY = (now / 35) % 6;
  for (let i = 0; i < 3; i++) {
    const ly = py + 6 + i * 4 - scrollY;
    if (ly >= py + 5 && ly <= py + 14) ctx.fillRect(px + 7, ly, s - 14, 1.5);
  }
  ctx.restore();

  if (Math.random() < 0.15) spawnSparkFn(px + s / 2, py + 15, extColor);
}

// ─── Main tile dispatcher ───────────────────────────────────────────────────

export interface TileDrawContext {
  ctx: CanvasRenderingContext2D;
  tokens: Record<string, string>;
  world: LocalWorld | null;
  getTileFn: (x: number, y: number) => import('../types.ts').LocalTile | null;
  localUnits: LocalUnit[];
  doorOpenStates: Map<string, number>;
  spawnSparkFn: (x: number, y: number, color: string) => void;
}

export function drawTileModule(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  d: TileDrawContext,
): void {
  const px = tile.x * TILE_SIZE;
  const py = tile.y * TILE_SIZE;
  const s = TILE_SIZE;
  const inRoom = tile.roomId !== null;
  const room = tile.roomId ? d.world?.rooms.find((r) => r.id === tile.roomId) : undefined;
  const zone = room?.zoneType;
  const fontMono = d.tokens.fontMono ?? "'JetBrains Mono', monospace";

  if (tile.type === 'floor') {
    drawFloorBackground(ctx, tile, px, py, s, inRoom, zone);
  } else if (tile.type === 'door') {
    drawFloorBackground(ctx, tile, px, py, s, inRoom, zone);
    drawDoorTile(ctx, px, py, s, zone);
  } else if (tile.type === 'path') {
    drawPathBackground(
      ctx,
      tile,
      px,
      py,
      s,
      (dx, dy) => d.getTileFn(tile.x + dx, tile.y + dy),
      fontMono,
    );
  } else if (tile.type === 'wall') {
    drawWallFacade(ctx, tile, px, py, s, zone, d.getTileFn);
  } else {
    if (inRoom) drawFloorBackground(ctx, tile, px, py, s, true, zone);
    else
      drawPathBackground(
        ctx,
        tile,
        px,
        py,
        s,
        (dx, dy) => d.getTileFn(tile.x + dx, tile.y + dy),
        fontMono,
      );

    switch (tile.type) {
      case 'debris':
        drawDebrisTile(ctx, px, py, s);
        break;
      case 'kiosk':
        drawKioskTile(ctx, px, py, s, fontMono);
        break;
      case 'workbench': {
        const room2 = tile.roomId ? d.world?.rooms.find((r) => r.id === tile.roomId) : undefined;
        if (!room2 || room2.workbenches.length < 3)
          drawWorkbenchTile(ctx, tile.workbench ?? { extension: '' }, px, py, s, fontMono);
        break;
      }
      case 'conduit':
        drawConduitTile(ctx, px, py, s);
        break;
      case 'power_source':
        drawPowerSourceTile(ctx, px, py, s, fontMono);
        break;
      case 'power_consumer':
        drawPowerConsumerTile(ctx, px, py, s);
        break;
      case 'bed':
        drawBedTile(ctx, px, py, s);
        break;
      case 'heater':
        drawHeaterTile(ctx, px, py, s);
        break;
      case 'cooler':
        drawCoolerTile(ctx, px, py, s);
        break;
      case 'vent':
        drawVentTile(ctx, px, py, s, fontMono);
        break;
      case 'standing_desk':
        drawStandingDeskTile(ctx, px, py, s);
        break;
      case 'phone_booth':
        drawPhoneBoothTile(ctx, px, py, s);
        break;
      case 'break_area':
        drawBreakAreaTile(ctx, px, py, s);
        break;
      case 'meeting_room':
        drawMeetingRoomTile(ctx, px, py, s);
        break;
      case 'whiteboard':
        drawWhiteboardTile(ctx, px, py, s);
        break;
      case 'server_rack':
        drawServerRackTile(ctx, px, py, s);
        break;
      case 'planter':
        drawPlanterTile(ctx, px, py, s);
        break;
      case 'reception':
        drawReceptionTile(ctx, px, py, s);
        break;
      case 'stairs':
        drawStairsTile(ctx, px, py, s);
        break;
      case 'window':
        drawWindowTileModule({ ctx, fontMono, tileSize: TILE_SIZE }, px, py, s);
        break;
      case 'sofa':
        drawSofaTileModule({ ctx, fontMono, tileSize: TILE_SIZE }, px, py, s);
        break;
      case 'watercooler':
        drawWatercoolerTileModule({ ctx, fontMono, tileSize: TILE_SIZE }, px, py, s);
        break;
    }
  }
}

// ─── Small utilities ────────────────────────────────────────────────────────

function drawConduitTile(ctx: CanvasRenderingContext2D, px: number, py: number, s: number): void {
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.6)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, py + s / 2);
  ctx.lineTo(px + s, py + s / 2);
  ctx.moveTo(px + s / 2, py);
  ctx.lineTo(px + s / 2, py + s);
  ctx.stroke();
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(px + s / 2 - 2, py + s / 2 - 2, 4, 4);
}
