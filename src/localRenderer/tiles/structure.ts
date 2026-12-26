// ─── RepoCiv — Local tiles: floor, paths, walls, doors, debris ──────────────

import type { LocalTile } from '../../types.ts';
import { adjustBrightness as _adjustBrightness } from '../../local2dAssets.ts';

// ─── Floor Background ──────────────────────────────────────────────────────

export function drawFloorBackground(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  px: number,
  py: number,
  s: number,
  inRoom: boolean,
  zone?: string,
): void {
  if (!inRoom) {
    const isAvenue = tile.type === 'path';
    const brightness = ((tile.x * 7 + tile.y * 3) % 5) - 2;
    let baseR = isAvenue ? 253 : 252;
    let baseG = isAvenue ? 246 : 244;
    let baseB = isAvenue ? 236 : 234;
    baseR += brightness * 1.5;
    baseG += brightness * 1.5;
    baseB += brightness * 1.5;
    ctx.fillStyle = `rgb(${Math.round(baseR)},${Math.round(baseG)},${Math.round(baseB)})`;
    ctx.fillRect(px, py, s, s);
    ctx.strokeStyle = 'rgba(220, 200, 190, 0.25)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
    if (isAvenue) {
      ctx.fillStyle = 'rgba(245, 208, 197, 0.2)';
      ctx.fillRect(px + s / 2 - 2, py, 4, s);
    }
    return;
  }

  const baseColors: Record<string, string> = {
    team_cluster: '#F5D0C5',
    meeting: '#B09060',
    focus: '#E8F5D6',
    break: '#D0C0A0',
    infra: '#E2E8F0',
    reception: '#F5F0E8',
    biophilic: '#D4E8D0',
  };
  const baseColor = baseColors[zone ?? 'team_cluster'] ?? '#F5D0C5';
  const delta = ((tile.x * 7 + tile.y * 3) % 5) * 2 - 4;
  ctx.fillStyle = _adjustBrightness(baseColor, delta);
  ctx.fillRect(px, py, s, s);
  ctx.strokeStyle = 'rgba(200, 180, 170, 0.15)';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);

  if (zone === 'team_cluster' && (tile.x + tile.y) % 2 === 0) {
    ctx.fillStyle = 'rgba(252, 232, 224, 0.4)';
    ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
  }
  if (zone === 'meeting') {
    ctx.strokeStyle = 'rgba(180, 150, 120, 0.12)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(px + s / 3, py);
    ctx.lineTo(px + s / 3, py + s);
    ctx.moveTo(px + (2 * s) / 3, py);
    ctx.lineTo(px + (2 * s) / 3, py + s);
    ctx.stroke();
  }
  if (zone === 'focus') {
    ctx.fillStyle = 'rgba(168, 213, 162, 0.15)';
    for (let r = 0; r < 2; r++)
      for (let c = 0; c < 2; c++) ctx.fillRect(px + 6 + c * 14, py + 6 + r * 14, 3, 3);
  }
  if (zone === 'break') {
    ctx.strokeStyle = 'rgba(220, 190, 140, 0.15)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(px + s / 2, py);
    ctx.lineTo(px + s / 2, py + s);
    ctx.moveTo(px, py + s / 2);
    ctx.lineTo(px + s, py + s / 2);
    ctx.stroke();
  }
  if (zone === 'infra') {
    ctx.strokeStyle = 'rgba(160, 170, 185, 0.2)';
    ctx.beginPath();
    ctx.moveTo(px + s / 2, py);
    ctx.lineTo(px + s / 2, py + s);
    ctx.moveTo(px, py + s / 2);
    ctx.lineTo(px + s, py + s / 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(160, 170, 185, 0.25)';
    ctx.fillRect(px + s / 2 - 1, py + s / 2 - 1, 2, 2);
  }
  if (zone === 'reception') {
    ctx.strokeStyle = 'rgba(200, 190, 180, 0.1)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(px + 4, py + s - 4);
    ctx.quadraticCurveTo(px + s / 2, py + s / 2, px + s - 4, py + 4);
    ctx.stroke();
  }
  if (zone === 'biophilic') {
    ctx.fillStyle = 'rgba(168, 213, 162, 0.1)';
    ctx.beginPath();
    ctx.arc(px + s / 2, py + s / 2, s * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
}

// ─── Path Background ──────────────────────────────────────────────────────

export function drawPathBackground(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  px: number,
  py: number,
  s: number,
  getTileFn: (dx: number, dy: number) => import('../../types.ts').LocalTile | null,
  fontMono: string,
): void {
  const brightness = ((tile.x * 7 + tile.y * 3) % 7) - 3;
  let baseR = 253,
    baseG = 245,
    baseB = 235;
  baseR += brightness * 1.5;
  baseG += brightness * 1.5;
  baseB += brightness * 1.5;
  ctx.fillStyle = `rgb(${Math.round(baseR)},${Math.round(baseG)},${Math.round(baseB)})`;
  ctx.fillRect(px, py, s, s);
  ctx.strokeStyle = 'rgba(220, 200, 190, 0.25)';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 0.3;
  ctx.beginPath();
  for (let i = 2; i < s; i += 4) {
    ctx.moveTo(px + i, py + 2);
    ctx.lineTo(px + i, py + s - 2);
  }
  ctx.stroke();

  ctx.fillStyle = 'rgba(245, 208, 197, 0.18)';
  ctx.fillRect(px + s / 2 - 2, py, 4, s);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(px + s / 2 - 1, py, 2, s);

  const lightX = px + s / 2;
  const lightY = py + s / 2;
  const lightGrad = ctx.createRadialGradient(lightX, lightY, 0, lightX, lightY, s * 0.7);
  lightGrad.addColorStop(0, 'rgba(255, 248, 240, 0.1)');
  lightGrad.addColorStop(1, 'rgba(255, 248, 240, 0)');
  ctx.fillStyle = lightGrad;
  ctx.fillRect(px, py, s, s);

  if ((tile.x + tile.y * 3) % 11 === 0) {
    ctx.fillStyle = 'rgba(212, 165, 116, 0.2)';
    ctx.font = `bold ${s * 0.2}px ${fontMono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('▸', px + s / 2, py + s / 2);
  }

  const warmShadow = 'rgba(180, 150, 130, 0.1)';
  const wallNearby = (dx: number, dy: number) => {
    const t = getTileFn(tile.x + dx, tile.y + dy);
    return t?.type === 'wall' || t?.type === 'door';
  };
  if (wallNearby(0, -1)) {
    const shadowGrad = ctx.createLinearGradient(px, py + 5, px, py);
    shadowGrad.addColorStop(0, 'rgba(0,0,0,0)');
    shadowGrad.addColorStop(1, warmShadow);
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px, py, s, 5);
  }
  if (wallNearby(0, 1)) {
    const shadowGrad = ctx.createLinearGradient(px, py + s - 5, px, py + s);
    shadowGrad.addColorStop(0, 'rgba(0,0,0,0)');
    shadowGrad.addColorStop(1, warmShadow);
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px, py + s - 5, s, 5);
  }
  if (wallNearby(-1, 0)) {
    const shadowGrad = ctx.createLinearGradient(px + 5, py, px, py);
    shadowGrad.addColorStop(0, 'rgba(0,0,0,0)');
    shadowGrad.addColorStop(1, warmShadow);
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px, py, 5, s);
  }
  if (wallNearby(1, 0)) {
    const shadowGrad = ctx.createLinearGradient(px + s - 5, py, px + s, py);
    shadowGrad.addColorStop(0, 'rgba(0,0,0,0)');
    shadowGrad.addColorStop(1, warmShadow);
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px + s - 5, py, 5, s);
  }
}

// ─── Wall Facade ───────────────────────────────────────────────────────────

export function drawWallFacade(
  ctx: CanvasRenderingContext2D,
  tile: LocalTile,
  px: number,
  py: number,
  s: number,
  zone: string | undefined,
  getTileFn: (x: number, y: number) => import('../../types.ts').LocalTile | null,
): void {
  const isOpen = (x: number, y: number) => {
    const t = getTileFn(x, y);
    return (
      t !== null &&
      (t.type === 'floor' ||
        t.type === 'door' ||
        t.type === 'path' ||
        t.type === 'workbench' ||
        t.type === 'kiosk')
    );
  };
  const north = isOpen(tile.x, tile.y - 1);
  const south = isOpen(tile.x, tile.y + 1);
  const east = isOpen(tile.x + 1, tile.y);
  const west = isOpen(tile.x - 1, tile.y);
  const isCorner = (east && south) || (east && north) || (west && south) || (west && north);
  const isGlass = zone === 'team_cluster' || zone === 'meeting';
  const isAcoustic = zone === 'focus';
  const isWood = zone === 'break' || zone === 'biophilic';
  const isConcrete = zone === 'infra';

  if (isCorner) {
    ctx.fillStyle = isConcrete ? '#E2E8F0' : isWood ? '#F5E6D3' : '#FDFBF7';
    ctx.fillRect(px, py, s, s);
    ctx.fillStyle = isConcrete ? '#E8EDF2' : isWood ? '#FAF0E6' : '#D0D0D0';
    ctx.fillRect(px + 3, py + 3, s - 6, s - 6);
    ctx.strokeStyle = 'rgba(200, 190, 180, 0.3)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px + 3, py + 3, s - 6, s - 6);
  } else {
    if (isGlass) {
      ctx.fillStyle = 'rgba(200, 230, 255, 0.2)';
      ctx.fillRect(px, py, s, s);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
      ctx.fillStyle = 'rgba(255,255,255,0.15)';
      ctx.fillRect(px + 1, py + s / 2 - 2, s - 2, 4);
    } else if (isAcoustic) {
      ctx.fillStyle = '#B0C0B0';
      ctx.fillRect(px, py, s, s);
      ctx.fillStyle = 'rgba(168, 213, 162, 0.3)';
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) {
          ctx.beginPath();
          ctx.arc(px + 6 + c * 8, py + 6 + r * 8, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      ctx.strokeStyle = 'rgba(200, 220, 200, 0.4)';
      ctx.lineWidth = 0.5;
      ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
    } else if (isWood) {
      ctx.fillStyle = '#F5E6D3';
      ctx.fillRect(px, py, s, s);
      ctx.strokeStyle = 'rgba(200, 170, 140, 0.3)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(px + s / 3, py);
      ctx.lineTo(px + s / 3, py + s);
      ctx.moveTo(px + (2 * s) / 3, py);
      ctx.lineTo(px + (2 * s) / 3, py + s);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(200, 170, 140, 0.5)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
    } else {
      ctx.fillStyle = isConcrete ? '#D8DCE0' : '#FDFBF7';
      ctx.fillRect(px, py, s, s);
      ctx.strokeStyle = 'rgba(220, 210, 200, 0.25)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(px, py + s / 2);
      ctx.lineTo(px + s, py + s / 2);
      ctx.stroke();
    }
  }

  const moldingColor = isWood ? '#B09060' : isGlass ? '#E0E8F0' : '#F5E6D3';
  ctx.fillStyle = moldingColor;
  ctx.fillRect(px, py + s - 3, s, 3);

  if (east) {
    const shadowGrad = ctx.createLinearGradient(px + s - 4, py, px + s, py);
    shadowGrad.addColorStop(0, 'rgba(180, 150, 130, 0)');
    shadowGrad.addColorStop(1, 'rgba(180, 150, 130, 0.12)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px + s - 4, py, 4, s);
  }
  if (south) {
    const shadowGrad = ctx.createLinearGradient(px, py + s - 4, px, py + s);
    shadowGrad.addColorStop(0, 'rgba(180, 150, 130, 0)');
    shadowGrad.addColorStop(1, 'rgba(180, 150, 130, 0.12)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(px, py + s - 4, s, 4);
  }
  ctx.strokeStyle = isGlass ? 'rgba(148,163,184,0.4)' : '#1d1a17';
  ctx.lineWidth = 1;
  ctx.strokeRect(px + 0.5, py + 0.5, s - 1, s - 1);
}

// ─── Door Tile (static) ────────────────────────────────────────────────────

export function drawDoorTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
  zone?: string,
): void {
  const isGlass = zone === 'team_cluster' || zone === 'meeting';
  ctx.fillStyle = isGlass ? 'rgba(200, 230, 255, 0.4)' : '#F5E6D3';
  ctx.fillRect(px, py, 4, s);
  ctx.fillRect(px + s - 4, py, 4, s);
  if (isGlass) {
    ctx.fillStyle = 'rgba(220, 240, 255, 0.35)';
    ctx.fillRect(px + 4, py + s / 2 - 3, s - 8, 6);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px + 4, py + s / 2 - 3, s - 8, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(px + 4, py + s / 2 - 1, s - 8, 2);
  } else {
    ctx.fillStyle = '#B09060';
    ctx.fillRect(px + 4, py + s / 2 - 3, s - 8, 6);
    ctx.strokeStyle = 'rgba(200, 170, 140, 0.5)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(px + 4, py + s / 2 - 3, s - 8, 6);
  }
  ctx.fillStyle = isGlass ? '#E0E8F0' : '#A07840';
  ctx.fillRect(px + s / 2 - 2, py + s / 2 - 1, 4, 2);
}

// ─── Debris Tile ───────────────────────────────────────────────────────────

export function drawDebrisTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  ctx.fillRect(px + 4, py + 4, s - 8, s - 8);
  ctx.fillStyle = '#443d35';
  ctx.fillRect(px + 6, py + 8, 4, 3);
  ctx.fillStyle = '#5e544b';
  ctx.fillRect(px + 14, py + 10, 5, 4);
  ctx.fillStyle = '#3a342f';
  ctx.fillRect(px + 10, py + 18, 6, 3);
  ctx.strokeStyle = '#2d2722';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px + 4, py + 4);
  ctx.lineTo(px + 12, py + 12);
  ctx.lineTo(px + s - 6, py + s - 10);
  ctx.stroke();
}
