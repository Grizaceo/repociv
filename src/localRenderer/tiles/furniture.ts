// ─── RepoCiv — Local tiles: office furniture ─────────────────────────────────

import { adjustBrightness as _adjustBrightness } from '../../local2dAssets.ts';

// ─── Office Furniture Tiles ────────────────────────────────────────────────

export function drawStandingDeskTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.roundRect(px + 2, py + 4, s - 4, 10, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 5, py + 2, s - 10, 7, 1);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = 'rgba(140, 170, 190, 0.3)';
  ctx.fillRect(px + 6, py + 3, s - 12, 5);
  ctx.fillStyle = '#608860';
  ctx.beginPath();
  ctx.arc(px + s - 5, py + 12, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.arc(px + s - 5, py + 14, 2, 0, Math.PI);
  ctx.fill();
}

export function drawPhoneBoothTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#B0C0B0';
  ctx.beginPath();
  ctx.roundRect(px + 3, py + 3, s - 6, s - 6, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(168, 213, 162, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(168, 213, 162, 0.25)';
  ctx.lineWidth = 0.5;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(px + 5, py + 5 + i * 7);
    ctx.lineTo(px + s - 5, py + 5 + i * 7);
    ctx.stroke();
  }
  ctx.fillStyle = '#F5E6D3';
  ctx.beginPath();
  ctx.roundRect(px + 6, py + s - 10, s - 12, 4, 1);
  ctx.fill();
  const now = performance.now();
  ctx.fillStyle = now % 2000 < 1000 ? '#608860' : '#D4E8D0';
  ctx.beginPath();
  ctx.arc(px + s / 2, py + 6, 2, 0, Math.PI * 2);
  ctx.fill();
}

export function drawBreakAreaTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#FAF0E6';
  ctx.beginPath();
  ctx.roundRect(px + 2, py + 10, s - 4, s - 12, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 180, 160, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#F5E6D3';
  ctx.fillRect(px + 1, py + 8, s - 2, 4);
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + 4, py + 2, 8, 8, 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.4)';
  ctx.stroke();
  const now = performance.now();
  ctx.fillStyle = `rgba(212, 165, 116, ${0.4 + 0.2 * Math.sin(now / 300)})`;
  ctx.fillRect(px + 6, py + 4, 2, 2);
  ctx.fillStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.roundRect(px + s - 10, py + 3, 7, 6, 1);
  ctx.fill();
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.stroke();
}

export function drawMeetingRoomTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = 'rgba(232, 197, 150, 0.5)';
  ctx.beginPath();
  ctx.ellipse(px + s / 2, py + s / 2, (s - 8) / 2, (s - 12) / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.roundRect(px + 8, py + s - 6, 3, 4, 1);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(px + s - 11, py + s - 6, 3, 4, 1);
  ctx.fill();
  ctx.fillStyle = '#D0C0A0';
  ctx.beginPath();
  ctx.roundRect(px + 2, py + s / 2 - 3, 4, 6, 2);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(px + s - 6, py + s / 2 - 3, 4, 6, 2);
  ctx.fill();
  ctx.fillStyle = '#D0D0D0';
  ctx.beginPath();
  ctx.arc(px + s / 2, py + s / 2 + 2, 2, 0, Math.PI * 2);
  ctx.fill();
}

export function drawWhiteboardTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#D0D0D0';
  ctx.beginPath();
  ctx.roundRect(px + 2, py + 3, s - 4, s - 6, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 190, 180, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  const colors = [
    'rgba(248, 187, 208, 0.4)',
    'rgba(168, 213, 162, 0.4)',
    'rgba(186, 230, 253, 0.4)',
  ];
  ctx.lineWidth = 0.5;
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = colors[i]!;
    ctx.beginPath();
    ctx.moveTo(px + 5, py + 7 + i * 5);
    ctx.lineTo(px + s - 5 - i * 2, py + 7 + i * 5 + (i % 2));
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(248, 187, 208, 0.6)';
  ctx.fillRect(px + s - 8, py + 5, 4, 4);
  ctx.fillStyle = 'rgba(168, 213, 162, 0.6)';
  ctx.fillRect(px + s - 8, py + 11, 4, 4);
  ctx.fillStyle = '#F5E6D3';
  ctx.beginPath();
  ctx.roundRect(px + 3, py + s - 5, s - 6, 3, 1);
  ctx.fill();
}

export function drawServerRackTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1;
  ctx.strokeRect(px + 2, py + 2, s - 4, s - 4);
  const now = performance.now();
  for (let i = 0; i < 4; i++) {
    const ry = py + 4 + i * 7;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(px + 4, ry, s - 8, 5);
    const ledColors = ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444'];
    for (let j = 0; j < 3; j++) {
      const blink = Math.sin(now / 200 + i * 3 + j * 2) > 0;
      ctx.fillStyle = blink ? ledColors[(i + j) % ledColors.length]! : '#1e293b';
      ctx.fillRect(px + 6 + j * 7, ry + 1.5, 3, 2);
    }
  }
  ctx.strokeStyle = 'rgba(180, 190, 200, 0.3)';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.moveTo(px + 4, py + s - 4);
  ctx.lineTo(px + s / 2, py + s - 1);
  ctx.lineTo(px + s - 4, py + s - 4);
  ctx.stroke();
}

export function drawPlanterTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.moveTo(px + 5, py + s - 3);
  ctx.lineTo(px + s - 5, py + s - 3);
  ctx.lineTo(px + s - 4, py + s - 10);
  ctx.lineTo(px + 4, py + s - 10);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#608860';
  ctx.beginPath();
  ctx.ellipse(px + s / 2, py + s / 2 - 2, s * 0.32, s * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#90B090';
  ctx.beginPath();
  ctx.ellipse(px + s / 2 - 2, py + s / 2 - 5, s * 0.2, s * 0.18, -0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#D4E8D0';
  ctx.beginPath();
  ctx.ellipse(px + s / 2 + 3, py + s / 2 - 3, s * 0.12, s * 0.1, 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(180, 150, 130, 0.1)';
  ctx.beginPath();
  ctx.ellipse(px + s / 2, py + s - 2, s * 0.25, 2, 0, 0, Math.PI * 2);
  ctx.fill();
}

export function drawReceptionTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  ctx.fillStyle = '#B09060';
  ctx.beginPath();
  ctx.moveTo(px + 4, py + s - 4);
  ctx.lineTo(px + s - 4, py + s - 4);
  ctx.lineTo(px + s - 5, py + 10);
  ctx.quadraticCurveTo(px + s / 2, py + 4, px + 5, py + 10);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 170, 140, 0.4)';
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = '#FAF0E6';
  ctx.beginPath();
  ctx.moveTo(px + 3, py + s - 4);
  ctx.lineTo(px + s - 3, py + s - 4);
  ctx.lineTo(px + s - 4, py + 10);
  ctx.quadraticCurveTo(px + s / 2, py + 5, px + 4, py + 10);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#D8DCE0';
  ctx.beginPath();
  ctx.roundRect(px + s / 2 - 3, py + 8, 6, 5, 1);
  ctx.fill();
  ctx.fillStyle = 'rgba(186, 230, 253, 0.6)';
  ctx.fillRect(px + s / 2 - 2, py + 9, 4, 3);
}

export function drawStairsTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  s: number,
): void {
  const steps = 4;
  const stepH = (s - 4) / steps;
  for (let i = 0; i < steps; i++) {
    const sy = py + 2 + i * stepH;
    ctx.fillStyle = `rgb(${232 + i * 3},${197 + i * 2},${150 + i * 2})`;
    ctx.fillRect(px + 2, sy, s - 4, stepH - 0.5);
    ctx.strokeStyle = 'rgba(200, 170, 140, 0.3)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(px + 2, sy + stepH - 0.5);
    ctx.lineTo(px + s - 2, sy + stepH - 0.5);
    ctx.stroke();
  }
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px + s - 3, py + 2);
  ctx.lineTo(px + s - 3, py + s - 2);
  ctx.stroke();
}
