// ─── RepoCiv — Iso local tiles: floors, walls, doors, windows ─────────────────

import type { LocalTile, LocalWorld } from '../types.ts';
import {
  drawIsoOfficeSprite,
  type IsoOfficeDrawContext,
  ISO_TILE_H,
  ISO_WALL_H,
} from '../isoOfficeSprites.ts';
import {
  drawIsoBreakArea as renderIsoBreakArea,
  drawIsoMeetingTable as renderIsoMeetingTable,
  drawIsoPhoneBooth as renderIsoPhoneBooth,
  drawIsoServerRack as renderIsoServerRack,
  drawIsoSofa as renderIsoSofa,
  drawIsoStairs as renderIsoStairs,
} from '../isoOfficeRenderer.ts';
import { isoTileCorners } from '../isoGeometry.ts';
import { monoFont } from '../isoRenderStyle.ts';
import {
  ISO_DOOR_GLASS,
  ISO_DOOR_WOOD,
  ISO_FLOOR,
  ISO_WALL_FACE,
  ISO_WALL_SIDE,
  ISO_WALL_TOP,
  ISO_WINDOW_SKY,
  IsoTileRenderState,
  isoProject,
} from './shared.ts';

export function drawIsoTile(
  state: IsoTileRenderState,
  tile: LocalTile,
  gridX: number,
  gridY: number,
  world: LocalWorld,
  activeWbIds?: Set<string | null>,
) {
  const { ctx } = state;
  const corners = isoTileCorners(gridX, gridY);
  const room = tile.roomId ? world.rooms.find((r) => r.id === tile.roomId) : undefined;
  const zone = room?.zoneType;

  const floorKey = zone ?? 'team_cluster';
  let floorColor = ISO_FLOOR[floorKey] || ISO_FLOOR.team_cluster || '#B8B8B8';
  if (tile.type === 'path' || tile.type === 'aisle') floorColor = ISO_FLOOR.path || '#B8B8B8';
  if (!tile.roomId && tile.type !== 'path' && tile.type !== 'aisle')
    floorColor = ISO_FLOOR.outside || '#232830';

  ctx.fillStyle = floorColor;
  ctx.beginPath();
  ctx.moveTo(corners[0]!.x, corners[0]!.y);
  ctx.lineTo(corners[1]!.x, corners[1]!.y);
  ctx.lineTo(corners[2]!.x, corners[2]!.y);
  ctx.lineTo(corners[3]!.x, corners[3]!.y);
  ctx.closePath();
  ctx.fill();

  if (zone === 'meeting') {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(corners[0]!.x, corners[0]!.y + ISO_TILE_H * 0.3);
    ctx.lineTo(corners[2]!.x, corners[2]!.y - ISO_TILE_H * 0.3);
    ctx.stroke();
  }
  if (zone === 'focus') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.beginPath();
    ctx.arc(corners[0]!.x, corners[0]!.y + ISO_TILE_H * 0.2, 2, 0, Math.PI * 2);
    ctx.fill();
  }
  if (zone === 'infra') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.beginPath();
    ctx.moveTo(corners[0]!.x, corners[0]!.y + ISO_TILE_H * 0.1);
    ctx.lineTo(corners[2]!.x, corners[2]!.y - ISO_TILE_H * 0.1);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(100, 100, 100, 0.15)';
  ctx.lineWidth = 0.5;
  ctx.stroke();

  if (tile.type === 'path' || tile.type === 'aisle') {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
    ctx.beginPath();
    ctx.moveTo(corners[0]!.x, corners[0]!.y);
    ctx.lineTo(corners[1]!.x, corners[1]!.y);
    ctx.lineTo(corners[2]!.x, corners[2]!.y);
    ctx.lineTo(corners[3]!.x, corners[3]!.y);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.04)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const hatchStep = ISO_TILE_H / 4;
    for (let i = -2; i <= 2; i++) {
      const oy = i * hatchStep;
      ctx.moveTo(corners[0]!.x + oy * 0.3, corners[0]!.y + oy);
      ctx.lineTo(corners[2]!.x + oy * 0.3, corners[2]!.y + oy);
    }
    ctx.stroke();

    const north = world.grid[gridY - 1]?.[gridX];
    const south = world.grid[gridY + 1]?.[gridX];
    const east = world.grid[gridY]?.[gridX + 1];
    const west = world.grid[gridY]?.[gridX - 1];
    const doorNeighbors = [north, south, east, west].filter(
      (n): n is LocalTile => n?.type === 'door',
    );
    if (doorNeighbors.length > 0) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const midX = (corners[0]!.x + corners[2]!.x) / 2;
      const midY = (corners[0]!.y + corners[2]!.y) / 2;
      ctx.moveTo(midX - 3, midY);
      ctx.lineTo(midX + 3, midY);
      ctx.stroke();
    }
  }

  if (gridX === 0 || gridY === 0 || gridX === world.width - 1 || gridY === world.height - 1) {
    ctx.strokeStyle = '#606060';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (gridX === 0) {
      ctx.moveTo(corners[3]!.x, corners[3]!.y);
      ctx.lineTo(corners[0]!.x, corners[0]!.y);
    }
    if (gridY === 0) {
      ctx.moveTo(corners[0]!.x, corners[0]!.y);
      ctx.lineTo(corners[1]!.x, corners[1]!.y);
    }
    if (gridX === world.width - 1) {
      ctx.moveTo(corners[1]!.x, corners[1]!.y);
      ctx.lineTo(corners[2]!.x, corners[2]!.y);
    }
    if (gridY === world.height - 1) {
      ctx.moveTo(corners[2]!.x, corners[2]!.y);
      ctx.lineTo(corners[3]!.x, corners[3]!.y);
    }
    ctx.stroke();
  }

  if (
    tile.type === 'wall' ||
    tile.type === 'door' ||
    tile.type === 'window' ||
    tile.type === 'vent'
  ) {
    // Vents replace wall tiles (placeTemperatureSystem); without the wall
    // prism they punch visible gaps into every shared wall.
    drawIsoWallTile(state, tile, gridX, gridY, world, corners, zone);
  }

  const officeDctx: IsoOfficeDrawContext = {
    ctx,
    fontMono: monoFont(state),
    extColor: state.extColor,
    world,
  };
  if (
    tile.type === 'workbench' ||
    tile.type === 'standing_desk' ||
    tile.type === 'chair' ||
    tile.type === 'cubicle_partition' ||
    tile.type === 'reception' ||
    tile.type === 'watercooler' ||
    tile.type === 'planter' ||
    tile.type === 'whiteboard'
  ) {
    drawIsoOfficeSprite(officeDctx, tile, gridX, gridY, activeWbIds);
  } else if (tile.type === 'sofa') {
    renderIsoSofa(ctx, isoProject, gridX, gridY);
  } else if (tile.type === 'server_rack') {
    renderIsoServerRack(ctx, isoProject, gridX, gridY);
  } else if (tile.type === 'meeting_room') {
    renderIsoMeetingTable(ctx, isoProject, gridX, gridY);
  } else if (tile.type === 'phone_booth') {
    renderIsoPhoneBooth(ctx, isoProject, gridX, gridY);
  } else if (tile.type === 'break_area') {
    renderIsoBreakArea(ctx, isoProject, gridX, gridY);
  } else if (tile.type === 'stairs') {
    renderIsoStairs(ctx, isoProject, gridX, gridY);
  }

  if (tile.decor === 'focus_lamp') {
    const poleX = corners[0]!.x;
    const baseY = corners[0]!.y + 2;
    ctx.strokeStyle = '#8B7355';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(poleX, baseY);
    ctx.lineTo(poleX, baseY - ISO_WALL_H * 0.6);
    ctx.stroke();
    ctx.fillStyle = '#FFE0A0';
    ctx.beginPath();
    ctx.arc(poleX, baseY - ISO_WALL_H * 0.6, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = '#FFE0A0';
    ctx.shadowBlur = 6;
    ctx.fill();
    ctx.shadowBlur = 0;
  }
  if (tile.decor === 'coffee_machine') {
    const mx = corners[3]!.x + 4;
    const my = corners[3]!.y - 2;
    ctx.fillStyle = '#6B5B4F';
    ctx.fillRect(mx, my, 6, 5);
    ctx.fillStyle = '#D4C0A8';
    ctx.fillRect(mx + 1, my + 1, 4, 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.beginPath();
    ctx.arc(mx + 3, my - 2, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawIsoWallTile(
  state: IsoTileRenderState,
  tile: LocalTile,
  gridX: number,
  gridY: number,
  world: LocalWorld,
  corners: Array<{ x: number; y: number }>,
  zone?: string,
) {
  const { ctx } = state;
  const northTile = world.grid[gridY - 1]?.[gridX];
  const westTile = world.grid[gridY]?.[gridX - 1];
  const isOpen = (t: LocalTile | undefined) =>
    t === undefined ||
    t.type === 'floor' ||
    t.type === 'path' ||
    t.type === 'aisle' ||
    t.type === 'chair' ||
    t.type === 'door' ||
    t.type === 'workbench' ||
    t.type === 'kiosk';
  const hasNorthFace = isOpen(northTile);
  const hasWestFace = isOpen(westTile);

  const isGlass = zone === 'team_cluster' || zone === 'meeting';
  const isWood = zone === 'break' || zone === 'biophilic';
  const isConcrete = zone === 'infra';

  const right = corners[1]!;
  const bottom = corners[2]!;
  const left = corners[3]!;
  const topCap = isoTileCorners(gridX, gridY, 1);

  const faceColor = isConcrete
    ? '#A0A8B8'
    : isWood
      ? '#C4A880'
      : isGlass
        ? 'rgba(160, 190, 210, 0.35)'
        : ISO_WALL_FACE;
  const sideColor = isConcrete
    ? '#9098A8'
    : isWood
      ? '#B49870'
      : isGlass
        ? 'rgba(140, 175, 200, 0.3)'
        : ISO_WALL_SIDE;

  if (hasNorthFace) {
    ctx.fillStyle = faceColor;
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(bottom.x, bottom.y);
    ctx.lineTo(bottom.x, bottom.y + ISO_WALL_H);
    ctx.lineTo(left.x, left.y + ISO_WALL_H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(80, 80, 80, 0.15)';
    ctx.lineWidth = 0.5;
    ctx.stroke();
    const aoGrad = ctx.createLinearGradient(0, bottom.y + ISO_WALL_H - 4, 0, bottom.y + ISO_WALL_H);
    aoGrad.addColorStop(0, 'rgba(0,0,0,0)');
    aoGrad.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = aoGrad;
    ctx.fillRect(left.x, bottom.y + ISO_WALL_H - 4, bottom.x - left.x, 4);
  }

  if (hasWestFace) {
    ctx.fillStyle = sideColor;
    ctx.beginPath();
    ctx.moveTo(bottom.x, bottom.y);
    ctx.lineTo(right.x, right.y);
    ctx.lineTo(right.x, right.y + ISO_WALL_H);
    ctx.lineTo(bottom.x, bottom.y + ISO_WALL_H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(80, 80, 80, 0.15)';
    ctx.lineWidth = 0.5;
    ctx.stroke();
    const aoGrad = ctx.createLinearGradient(0, bottom.y + ISO_WALL_H - 4, 0, bottom.y + ISO_WALL_H);
    aoGrad.addColorStop(0, 'rgba(0,0,0,0)');
    aoGrad.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = aoGrad;
    ctx.fillRect(bottom.x, bottom.y + ISO_WALL_H - 4, right.x - bottom.x, 4);
  }

  ctx.fillStyle = isConcrete ? '#B0B8C8' : ISO_WALL_TOP;
  ctx.beginPath();
  ctx.moveTo(topCap[0]!.x, topCap[0]!.y);
  ctx.lineTo(topCap[1]!.x, topCap[1]!.y);
  ctx.lineTo(topCap[2]!.x, topCap[2]!.y);
  ctx.lineTo(topCap[3]!.x, topCap[3]!.y);
  ctx.closePath();
  ctx.fill();

  if (zone === 'infra') {
    ctx.strokeStyle = 'rgba(30, 30, 30, 0.35)';
    ctx.lineWidth = 0.8;
    if (hasNorthFace) {
      ctx.beginPath();
      ctx.moveTo((left.x + bottom.x) / 2 - 2, bottom.y);
      ctx.lineTo((left.x + bottom.x) / 2 - 2, bottom.y + ISO_WALL_H);
      ctx.stroke();
    }
    if (hasWestFace) {
      ctx.beginPath();
      ctx.moveTo((bottom.x + right.x) / 2 + 2, bottom.y);
      ctx.lineTo((bottom.x + right.x) / 2 + 2, bottom.y + ISO_WALL_H);
      ctx.stroke();
    }
  }
  if (zone === 'biophilic') {
    ctx.fillStyle = '#6A9E6A';
    ctx.beginPath();
    ctx.arc(topCap[3]!.x + 3, topCap[3]!.y + 4, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4A7E4A';
    ctx.beginPath();
    ctx.arc(topCap[3]!.x + 1, topCap[3]!.y + 6, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  if (tile.type === 'door') {
    drawIsoDoor(state, tile, corners, isGlass, hasNorthFace, hasWestFace);
  }
  if (tile.type === 'window') {
    drawIsoWindowTile(state, corners);
  }
}

function drawIsoDoor(
  state: IsoTileRenderState,
  tile: LocalTile,
  corners: Array<{ x: number; y: number }>,
  isGlass: boolean,
  hasNorthFace: boolean,
  hasWestFace: boolean,
) {
  const { ctx } = state;
  const openPct = state.doorOpenStates.get(`${tile.x},${tile.y}`) ?? 0;
  const right = corners[1]!;
  const bottom = corners[2]!;
  const left = corners[3]!;

  const frameColor = isGlass ? ISO_DOOR_GLASS : ISO_DOOR_WOOD;
  const panelColor = isGlass ? 'rgba(160, 190, 210, 0.5)' : '#A08850';
  const WH = ISO_WALL_H;

  const drawOnFace = (tl: { x: number; y: number }, tr: { x: number; y: number }) => {
    const dx = tr.x - tl.x;
    const dy = tr.y - tl.y;
    const pt = (t: number, down = 0) => ({ x: tl.x + dx * t, y: tl.y + dy * t + down });

    ctx.fillStyle = frameColor;
    for (const [t0, t1] of [
      [0, 0.06],
      [0.94, 1],
    ] as [number, number][]) {
      const a = pt(t0),
        b = pt(t1);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.y + WH);
      ctx.lineTo(a.x, a.y + WH);
      ctx.closePath();
      ctx.fill();
    }

    const slide = openPct * 0.42;
    ctx.fillStyle = panelColor;
    const lEnd = 0.5 - slide;
    if (lEnd > 0.06) {
      const a = pt(0.06, 2),
        b = pt(lEnd, 2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.y + WH - 4);
      ctx.lineTo(a.x, a.y + WH - 4);
      ctx.closePath();
      ctx.fill();
    }
    const rStart = 0.5 + slide;
    if (rStart < 0.94) {
      const a = pt(rStart, 2),
        b = pt(0.94, 2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.y + WH - 4);
      ctx.lineTo(a.x, a.y + WH - 4);
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = isGlass ? '#90A8B8' : '#806840';
    const h = pt(openPct < 0.5 ? 0.44 : 0.56, WH / 2);
    ctx.beginPath();
    ctx.arc(h.x, h.y, 1.5, 0, Math.PI * 2);
    ctx.fill();
  };

  if (hasNorthFace) drawOnFace(left, bottom);
  if (hasWestFace) drawOnFace(bottom, right);
}

function drawIsoWindowTile(state: IsoTileRenderState, corners: Array<{ x: number; y: number }>) {
  const { ctx } = state;
  const bottom = corners[2]!;
  const left = corners[3]!;
  const baseY = Math.min(bottom.y, left.y);

  const winGrad = ctx.createLinearGradient(bottom.x, baseY, left.x, baseY + ISO_WALL_H);
  winGrad.addColorStop(0, ISO_WINDOW_SKY[0]);
  winGrad.addColorStop(1, ISO_WINDOW_SKY[1]);
  ctx.fillStyle = winGrad;
  ctx.beginPath();
  ctx.moveTo(bottom.x - 2, baseY + 3);
  ctx.lineTo(left.x + 2, baseY + 3);
  ctx.lineTo(left.x + 2, baseY + ISO_WALL_H - 3);
  ctx.lineTo(bottom.x - 2, baseY + ISO_WALL_H - 3);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo((bottom.x + left.x) / 2, baseY + 3);
  ctx.lineTo((bottom.x + left.x) / 2, baseY + ISO_WALL_H - 3);
  ctx.moveTo(bottom.x - 2, baseY + ISO_WALL_H / 2);
  ctx.lineTo(left.x + 2, baseY + ISO_WALL_H / 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(200, 200, 200, 0.5)';
  for (let i = 0; i < 3; i++) {
    const cy = baseY + 5 + i * 6;
    ctx.fillRect(bottom.x - 7, cy, 5, 3);
    ctx.fillRect(left.x + 2, cy, 5, 3);
  }
}
