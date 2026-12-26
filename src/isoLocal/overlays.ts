// ─── RepoCiv — Iso local overlays: labels, NPCs, hover, light rays, workbench clusters ─

import type { LocalNpc, LocalRoom, LocalWorld } from '../types.ts';
import {
  ISO_TILE_W,
  ISO_TILE_H,
  ISO_WALL_H,
  isoProject as officeIsoProject,
} from '../isoOfficeSprites.ts';
import { drawIsoPrism as renderIsoPrism } from '../isoOfficeRenderer.ts';
import { isoTileCorners } from '../isoGeometry.ts';
import { monoFont } from '../isoRenderStyle.ts';
import { worldToScreen } from '../hex.ts';
import { ISO_SELECTION, IsoRenderState, isoProject } from './shared.ts';

export function drawIsoRoomLabel(state: IsoRenderState, room: LocalRoom) {
  const { ctx, world } = state;
  const primary = (room.zoneLabel ?? room.folderName).toUpperCase();

  let doorBase: { px: number; py: number } | null = null;
  for (let y = room.y; y < room.y + room.height; y++) {
    for (let x = room.x; x < room.x + room.width; x++) {
      const tile = world.grid[y]?.[x];
      if (tile?.type === 'door' && tile.roomId === room.id) {
        doorBase = isoProject(x, y);
        break;
      }
    }
    if (doorBase) break;
  }

  const base = doorBase ?? isoProject(room.x + room.width / 2, room.y + room.height / 2);
  const plaqueX = base.px;
  const plaqueY = doorBase ? base.py - ISO_WALL_H * 0.6 : base.py - ISO_WALL_H - 4;

  const zoneColors: Record<string, string> = {
    team_cluster: '#F5D0C5',
    meeting: '#B09060',
    focus: '#E8F5D6',
    break: '#D0C0A0',
    infra: '#E2E8F0',
    reception: '#F5F0E8',
    biophilic: '#D4E8D0',
  };
  const plaqueColor = zoneColors[room.zoneType ?? 'team_cluster'] ?? '#F5D0C5';

  ctx.save();
  ctx.fillStyle = plaqueColor;
  ctx.strokeStyle = 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 0.5;

  const plaqueW = Math.min(room.width * ISO_TILE_W, Math.max(40, primary.length * 5 + 8));
  const plaqueH = 10;
  ctx.beginPath();
  ctx.roundRect(plaqueX - plaqueW / 2, plaqueY - plaqueH, plaqueW, plaqueH, 2);
  ctx.fill();
  ctx.stroke();

  ctx.font = `bold 7px ${monoFont(state)}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#5C4033';
  ctx.fillText(primary.slice(0, 14), plaqueX, plaqueY - plaqueH / 2);
  ctx.restore();
}

export function drawIsoNpc(state: IsoRenderState, npc: LocalNpc) {
  const { ctx } = state;
  const base = isoProject(npc.gridX, npc.gridY);
  const scale = ISO_TILE_W / 64;

  ctx.save();
  ctx.translate(base.px, base.py - ISO_WALL_H * 0.3);
  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.arc(0, 0, ISO_TILE_W * 0.18, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
  ctx.beginPath();
  ctx.ellipse(0, 2 * scale, ISO_TILE_W * 0.12, ISO_TILE_H * 0.1, 0, 0, Math.PI * 2);
  ctx.fill();

  renderIsoPrism(ctx, 0, 0, 6, 2, 1.5, '#2d2722', scale);
  renderIsoPrism(ctx, 0, 6, 14, 7, 4, '#3a3a45', scale);
  renderIsoPrism(ctx, 0, 14, 20, 4, 2.5, '#e8d8c8', scale);
  renderIsoPrism(ctx, 6 * scale, 0, 5, 3, 1.5, '#8B7355', scale);

  ctx.restore();
}

export function drawIsoHoveredTile(state: IsoRenderState, hovered: { x: number; y: number }) {
  const { ctx } = state;
  const corners = isoTileCorners(hovered.x, hovered.y);
  ctx.save();
  ctx.strokeStyle = ISO_SELECTION;
  ctx.lineWidth = 2 / state.cam.zoom;
  ctx.beginPath();
  ctx.moveTo(corners[0]!.x, corners[0]!.y);
  ctx.lineTo(corners[1]!.x, corners[1]!.y);
  ctx.lineTo(corners[2]!.x, corners[2]!.y);
  ctx.lineTo(corners[3]!.x, corners[3]!.y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

export function drawIsoWindowLightRays(
  state: IsoRenderState,
  world: LocalWorld,
  view: { x0: number; y0: number; x1: number; y1: number },
) {
  const { ctx } = state;
  const now = performance.now();
  const shimmer = 0.85 + 0.15 * Math.sin(now / 3000); // slow 3s shimmer
  for (let y = view.y0; y <= view.y1; y++) {
    for (let x = view.x0; x <= view.x1; x++) {
      const tile = world.grid[y]?.[x];
      if (!tile || tile.type !== 'window') continue;

      const dirs = [
        { dx: 0, dy: 1 },
        { dx: 0, dy: -1 },
        { dx: 1, dy: 0 },
        { dx: -1, dy: 0 },
      ];
      for (const { dx, dy } of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < view.x0 || nx > view.x1 || ny < view.y0 || ny > view.y1) continue;
        const neighbor = world.grid[ny]?.[nx];
        if (!neighbor) continue;
        if (neighbor.type === 'floor' || neighbor.type === 'path') {
          const base = isoProject(nx, ny);
          // P3: softer, longer rays with shimmer
          const rayGrad = ctx.createRadialGradient(
            base.px - dx * ISO_TILE_W * 0.2,
            base.py - dy * ISO_TILE_H * 0.2,
            0,
            base.px,
            base.py,
            ISO_TILE_W * 0.8, // wider radius for softer falloff
          );
          rayGrad.addColorStop(0, `rgba(255, 250, 235, ${0.22 * shimmer})`);
          rayGrad.addColorStop(0.5, `rgba(255, 245, 230, ${0.08 * shimmer})`);
          rayGrad.addColorStop(1, 'rgba(255, 245, 230, 0)');
          ctx.fillStyle = rayGrad;
          const corners = isoTileCorners(nx, ny);
          ctx.beginPath();
          ctx.moveTo(corners[0]!.x, corners[0]!.y);
          ctx.lineTo(corners[1]!.x, corners[1]!.y);
          ctx.lineTo(corners[2]!.x, corners[2]!.y);
          ctx.lineTo(corners[3]!.x, corners[3]!.y);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  }
}

/** Phase E: compact cluster of file-type pills for high-density rooms (isometric). */
export function drawIsoWorkbenchCluster(
  state: IsoRenderState,
  room: LocalRoom,
  extensions: string[],
): void {
  const { ctx } = state;
  // Anchor at the room's north corner (top in iso) so the summary panel
  // floats over the back walls instead of covering the desk grid.
  const base = officeIsoProject(room.x + 1, room.y + 1);

  // Deduplicate and count extensions, sorted by count desc
  const counts = new Map<string, number>();
  for (const ext of extensions) {
    counts.set(ext, (counts.get(ext) || 0) + 1);
  }
  const unique = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  // Cap at top 8 most common
  const shown = unique.slice(0, 8);

  // Layout: pills in a grid, max 4 per row
  const cols = Math.min(shown.length, 4);
  const rows = Math.ceil(shown.length / cols);
  const pillW = 28;
  const pillH = 11;
  const gap = 2;
  const totalW = cols * (pillW + gap) - gap;
  const totalH = rows * (pillH + gap) - gap;
  const startX = base.px - totalW / 2;
  // Position above the room floor, visible over walls
  const startY = base.py - ISO_WALL_H - 10 - totalH;

  // Total count badge
  const totalFiles = extensions.length;

  // Background panel with total
  ctx.save();
  ctx.fillStyle = 'rgba(18, 20, 26, 0.92)';
  ctx.beginPath();
  ctx.roundRect(startX - 6, startY - 14, totalW + 12, totalH + 28, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 200, 200, 0.25)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Title: total file count
  ctx.fillStyle = '#CCCCCC';
  ctx.font = `bold 7px ${monoFont(state)}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(`${totalFiles} files`, base.px, startY - 10);

  // Draw pills
  ctx.font = `bold 7px ${monoFont(state)}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < shown.length; i++) {
    const [ext, count] = shown[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const px = startX + col * (pillW + gap);
    const py = startY + row * (pillH + gap);
    const color = state.extColor[ext] ?? '#888';

    ctx.fillStyle = color + '22';
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 3);
    ctx.fill();

    ctx.fillStyle = color;
    const label = `${ext.toUpperCase().slice(0, 3)} ×${count}`;
    ctx.fillText(label, px + pillW / 2, py + pillH / 2);
  }
  ctx.restore();
}

// ─── P2: Workbench label helpers ──────────────────────────────────────────────

export function extColorFor(ext: string, state?: IsoRenderState): string {
  if (state?.extColor && state.extColor[ext]) return state.extColor[ext]!;
  // Fallback common colors
  const fallbacks: Record<string, string> = {
    ts: '#4a9bd4',
    tsx: '#4a9bd4',
    js: '#e8c44a',
    py: '#4a9',
    json: '#e8a44a',
    md: '#8ab4f8',
    css: '#a855f7',
    html: '#e87a4a',
    sh: '#22c55e',
  };
  return fallbacks[ext] ?? '#888';
}

export function drawIsoWorkbenchTooltip(
  state: IsoRenderState,
  wb: import('../types.ts').Workbench,
): void {
  const { ctx, cam } = state;
  const ht = state.hoveredTile!;
  const base = isoProject(ht.x, ht.y);

  // Screen position for tooltip (untransformed — drawn after ctx.restore)
  // We're still inside the camera transform, so convert to screen coords
  const { sx, sy } = worldToScreen(cam, base.px, base.py);

  // Tooltip dimensions
  const padX = 8;
  const padY = 6;
  const lineHeight = 11;
  const extCol = extColorFor(wb.extension, state);

  // Build tooltip text
  const fileName = wb.fileName;
  const extLabel = wb.extension.toUpperCase();
  const testBadge = wb.isTest ? ' [TEST]' : '';
  const pathShort = wb.filePath.length > 40 ? '...' + wb.filePath.slice(-37) : wb.filePath;

  const titleLine = `${fileName}${testBadge}`;
  const pathLine = pathShort;
  const extLine = `Type: ${extLabel}`;

  ctx.save();
  // Reset transform to draw in screen space
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `bold 10px ${monoFont(state)}`;
  const titleW = ctx.measureText(titleLine).width;
  ctx.font = `8px ${monoFont(state)}`;
  const pathW = ctx.measureText(pathLine).width;
  const extW = ctx.measureText(extLine).width;
  const maxW = Math.max(titleW, pathW, extW);
  const tooltipW = maxW + padX * 2;
  const tooltipH = lineHeight * 3 + padY * 2;

  // Position: above the hovered tile, clamped to screen
  let tx = sx - tooltipW / 2;
  let ty = sy - tooltipH - 12;
  tx = Math.max(4, Math.min(tx, ctx.canvas.width - tooltipW - 4));
  if (ty < 4) ty = sy + 12; // flip below if no room above

  // Background
  ctx.fillStyle = 'rgba(15, 15, 22, 0.95)';
  ctx.beginPath();
  ctx.roundRect(tx, ty, tooltipW, tooltipH, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 200, 200, 0.2)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Title line (with ext color dot)
  ctx.fillStyle = extCol;
  ctx.beginPath();
  ctx.arc(tx + padX + 2, ty + padY + 6, 3, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `bold 10px ${monoFont(state)}`;
  ctx.fillStyle = '#F0F0F0';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleLine, tx + padX + 10, ty + padY + 6);

  // Path line
  ctx.font = `8px ${monoFont(state)}`;
  ctx.fillStyle = '#A0A0A0';
  ctx.fillText(pathLine, tx + padX, ty + padY + 6 + lineHeight);

  // Ext line
  ctx.fillStyle = extCol;
  ctx.fillText(extLine, tx + padX, ty + padY + 6 + lineHeight * 2);

  ctx.restore();
}
