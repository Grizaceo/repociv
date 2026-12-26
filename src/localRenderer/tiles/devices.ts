// ─── RepoCiv — Local tiles: kiosks, workbenches, power and climate devices ───

import { EXT_COLOR, adjustBrightness as _adjustBrightness } from '../../local2dAssets.ts';

// ─── Kiosk Tile ────────────────────────────────────────────────────────────

export function drawKioskTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
  fontMono: string,
): void {
  ctx.fillStyle = '#F5E6D3';
  ctx.beginPath();
  ctx.roundRect(px + 4, py + 6, s - 8, s - 12, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#B09060';
  ctx.fillRect(px + 8, py + s - 10, s - 16, 2);
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 6, py + 8, s - 12, 10, 1);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(212, 165, 116, 0.8)';
  ctx.font = `bold 6px ${fontMono}`;
  ctx.fillText('SYS', px + 10, py + 14);
}

// ─── Workbench Tile ────────────────────────────────────────────────────────

export function drawWorkbenchTile(
  ctx: CanvasRenderingContext2D,
  wb: { extension: string; isTest?: boolean; fileName?: string },
  px: number,
  py: number,
  s: number,
  fontMono: string,
): void {
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.roundRect(px + 3, py + 4, s - 6, 16, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(px + s / 2 - 2, py + 14, 4, 3);
  ctx.fillStyle = '#D0D0D0';
  ctx.beginPath();
  ctx.roundRect(px + 5, py + 5, s - 10, 10, 1);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = 'rgba(140, 170, 190, 0.3)';
  ctx.fillRect(px + 6, py + 6, s - 12, 8);

  const extColor = EXT_COLOR[wb.extension] ?? '#888';
  ctx.fillStyle = extColor;
  ctx.font = `bold 7px ${fontMono}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(wb.extension.toUpperCase().slice(0, 3), px + s / 2, py + 10);

  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(px + 9, py + 21, s - 18, 3);
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(px + 9.5, py + 21.5, s - 19, 2);

  if (wb.isTest) {
    ctx.fillStyle = '#A07840';
    ctx.beginPath();
    ctx.arc(px + s - 7, py + 7, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  const chairX = px + s / 2;
  const chairY = py + s - 6;
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(chairX, chairY);
  ctx.lineTo(chairX - 3, chairY + 3);
  ctx.moveTo(chairX, chairY);
  ctx.lineTo(chairX + 3, chairY + 3);
  ctx.stroke();
  ctx.fillStyle = '#B08090';
  ctx.beginPath();
  ctx.arc(chairX, chairY, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(248, 187, 208, 0.5)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
}

// ─── Power Source Tile ─────────────────────────────────────────────────────

export function drawPowerSourceTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
  fontMono: string,
): void {
  const centerX = px + s / 2;
  const centerY = py + s / 2;
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 3, py + 3, s - 6, s - 6, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.4)';
  ctx.lineWidth = 0.5;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(px + 6, py + 8 + i * 4);
    ctx.lineTo(px + s - 6, py + 8 + i * 4);
    ctx.stroke();
  }
  const now = performance.now();
  const pulse = 0.5 + 0.5 * Math.sin(now / 400);
  ctx.fillStyle = `rgba(168, 213, 162, ${0.5 + 0.2 * pulse})`;
  ctx.beginPath();
  ctx.arc(centerX, centerY + 4, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(180, 190, 200, 0.6)';
  ctx.font = `bold 6px ${fontMono}`;
  ctx.textAlign = 'center';
  ctx.fillText('PWR', centerX, centerY - 4);
}

// ─── Power Consumer Tile ───────────────────────────────────────────────────

export function drawPowerConsumerTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.roundRect(px + s / 2 - 5, py + s / 2 - 5, 10, 10, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  const now = performance.now();
  ctx.fillStyle = now % 1000 < 500 ? 'rgba(168, 213, 162, 0.6)' : 'rgba(180, 190, 200, 0.3)';
  ctx.beginPath();
  ctx.arc(px + s / 2, py + s / 2, 2, 0, Math.PI * 2);
  ctx.fill();
}

// ─── Bed Tile ──────────────────────────────────────────────────────────────

export function drawBedTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  const frameColor = '#B09060';
  const sheetColor = '#D0D0D0';
  const blanketColor = '#FCE4EC';

  ctx.fillStyle = frameColor;
  ctx.beginPath();
  ctx.roundRect(px + 2, py + 2, s - 4, 3, 1);
  ctx.fill();
  ctx.fillStyle = frameColor;
  ctx.beginPath();
  ctx.arc(px + 2, py + 3, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(px + s - 2, py + 3, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = sheetColor;
  ctx.beginPath();
  ctx.roundRect(px + 3, py + 5, s - 6, s - 8, 2);
  ctx.fill();
  ctx.fillStyle = '#D0D0D0';
  ctx.beginPath();
  ctx.roundRect(px + 5, py + 6, s - 10, 4, 1);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 200, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = blanketColor;
  ctx.beginPath();
  ctx.roundRect(px + 3, py + s - 14, s - 6, 10, 2);
  ctx.fill();
  ctx.fillStyle = '#B08090';
  ctx.fillRect(px + 3, py + s - 14, s - 6, 2);
  ctx.fillStyle = frameColor;
  ctx.beginPath();
  ctx.roundRect(px + 2, py + s - 3, s - 4, 2, 1);
  ctx.fill();
}

// ─── Heater Tile ───────────────────────────────────────────────────────────

export function drawHeaterTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#FAF0E6';
  ctx.beginPath();
  ctx.roundRect(px + 4, py + 4, s - 8, s - 8, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 180, 160, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  const now = performance.now();
  const glowIntensity = 0.3 + 0.15 * Math.sin(now / 200);
  ctx.fillStyle = `rgba(255, 200, 150, ${glowIntensity})`;
  ctx.fillRect(px + 7, py + 7, s - 14, s - 14);
  ctx.strokeStyle = 'rgba(200, 180, 160, 0.4)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 3; i++) {
    const gx = px + 8 + i * 4;
    ctx.beginPath();
    ctx.moveTo(gx, py + 7);
    ctx.lineTo(gx, py + s - 7);
    ctx.stroke();
  }
}

// ─── Cooler Tile ───────────────────────────────────────────────────────────

export function drawCoolerTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  const centerX = px + s / 2;
  const centerY = py + s / 2;
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 4, py + 4, s - 8, s - 8, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.arc(centerX, centerY, 8, 0, Math.PI * 2);
  ctx.fill();
  const now = performance.now();
  const angle = (now / 150) % (Math.PI * 2);
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.6)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    const bladeAngle = angle + (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(centerX, centerY);
    ctx.lineTo(centerX + Math.cos(bladeAngle) * 6, centerY + Math.sin(bladeAngle) * 6);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(186, 230, 253, 0.6)';
  ctx.beginPath();
  ctx.arc(px + 7, py + 7, 1.5, 0, Math.PI * 2);
  ctx.fill();
}

// ─── Vent Tile ─────────────────────────────────────────────────────────────

export function drawVentTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
  fontMono: string,
): void {
  const centerX = px + s / 2;
  const centerY = py + s / 2;
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 2, py + 2, s - 4, s - 4, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = 'rgba(180, 190, 200, 0.4)';
  for (let i = 0; i < 4; i++) ctx.fillRect(px + 5, py + 5 + i * 5, s - 10, 2);
  const now = performance.now();
  ctx.fillStyle = `rgba(168, 213, 162, ${0.4 + 0.2 * Math.sin(now / 200)})`;
  ctx.font = `${s * 0.22}px ${fontMono}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('↔', centerX, centerY);
}
