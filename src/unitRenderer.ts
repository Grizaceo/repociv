// ─── RepoCiv — Unit, Building & path drawing ─────────────────────────────────
import { axialToPixel, type Axial } from './hex.ts';
import { type Unit, type Building, tileKey } from './types.ts';
import { type GameState } from './game.ts';
import { HEX_SIZE } from './constants.ts';
import { hexToRgba, nationForUnit } from './nations.ts';
import type { StackOffset } from './unitStack.ts';
import {
  resolveBotIdentity,
  getRosterMap,
  getAvatarImage,
  type AvatarKind,
  type RosterEntry,
} from './avatarClient.ts';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Per-unit resolved identity (lazy async resolve, cached so drawUnit stays sync).
// Uses resolveBotIdentity() — the SAME resolver the "➕ Bot" spawner uses — so a
// bot looks identical on the hex grid and in the spawner menu (consistent identity).
const unitIdentityCache = new Map<string, { url: string; kind: AvatarKind } | null>();
const unitAvatarPending = new Set<string>();

// Hermes pet sheets are a fixed grid of animation frames, 8 across by 9 down.
// The frame SIZE varies per sheet, so derive it instead of hardcoding it.
// Drawing the sheet whole — the previous behaviour — squeezed all 72 frames
// into a ~7px circle: the pet was technically on the board and entirely
// unreadable.
const PET_SHEET_COLS = 8;
const PET_SHEET_ROWS = 9;

/**
 * Draw the Bot Mode identity (pet/face) of a unit as a circular avatar over the
 * unit's body. `unitId` is matched case/separator-insensitively against the roster
 * name (so both "DAVI" and "SHADOW-DAVI" resolve to the "shadow-davi" profile).
 * Falls back silently to the existing initials glyph when no avatar is wired.
 */
function drawUnitAvatar(unit: Unit, ctx: CanvasRenderingContext2D): void {
  const cached = unitIdentityCache.get(unit.id);
  if (cached === undefined && !unitAvatarPending.has(unit.id)) {
    unitAvatarPending.add(unit.id);
    void getRosterMap()
      .then((map) => {
        const entry: RosterEntry | null = map.get(normalizeName(unit.id)) ?? null;
        const identity = resolveBotIdentity(entry);
        return identity.imageUrl ? { url: identity.imageUrl, kind: identity.kind } : null;
      })
      .then((identity) => {
        unitIdentityCache.set(unit.id, identity);
        unitAvatarPending.delete(unit.id);
      })
      .catch(() => {
        unitIdentityCache.set(unit.id, null);
        unitAvatarPending.delete(unit.id);
      });
    return;
  }
  if (!cached) return;

  const img = getAvatarImage(cached.url);
  if (!img) return; // not loaded yet → initials show through

  const r = HEX_SIZE * 0.18;
  // Clip to a circle so non-square pet/face images read as a badge.
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  if (cached.kind === 'pet' && img.naturalWidth > 0) {
    // A pet's avatar_url IS the spritesheet — draw one frame out of it.
    const fw = img.naturalWidth / PET_SHEET_COLS;
    const fh = img.naturalHeight / PET_SHEET_ROWS;
    ctx.drawImage(img, 0, 0, fw, fh, -r, -r, r * 2, r * 2);
  } else {
    ctx.drawImage(img, -r, -r, r * 2, r * 2);
  }
  ctx.restore();
}

// Local name normalizer mirroring avatarClient.normalize (kept here to avoid an
// extra export churn); matches "DAVI"/"SHADOW-DAVI" → "shadow-davi".
function normalizeName(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export class UnitRenderer {
  private coordProjector: (coord: Axial) => { x: number; y: number } = (coord) =>
    axialToPixel(coord, HEX_SIZE);

  /** RTS layer: agents in the multi-selection get a second ring. */
  rtsSelected: (id: string) => boolean = () => false;
  /** RTS layer: control-group numbers shown as a badge under the agent. */
  rtsGroups: (id: string) => readonly number[] = () => [];

  constructor(
    private ctx: CanvasRenderingContext2D,
    private state: GameState,
  ) {}

  /** Project axial coords to canvas world space (flat or iso extruded). */
  setCoordProjector(fn: (coord: Axial) => { x: number; y: number }): void {
    this.coordProjector = fn;
  }

  resetCoordProjector(): void {
    this.coordProjector = (coord) => axialToPixel(coord, HEX_SIZE);
  }

  private tilePos(coord: Axial): { x: number; y: number } {
    return this.coordProjector(coord);
  }

  private stackOffsets: ReadonlyMap<string, StackOffset> = new Map();

  /** This frame's slots for units sharing a hex (unitStack.ts). */
  setStackOffsets(offsets: ReadonlyMap<string, StackOffset>): void {
    this.stackOffsets = offsets;
  }

  /** Where a standing unit is drawn: its hex, moved to its slot when it shares one. */
  private unitPos(unit: Unit): { x: number; y: number } {
    const p = this.tilePos(unit.coord);
    const off = this.stackOffsets.get(unit.id);
    return off ? { x: p.x + off.x, y: p.y + off.y } : p;
  }

  private traceSmoothSpline(pts: Array<{ x: number; y: number }>) {
    const { ctx } = this;
    if (pts.length === 0) return;
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    if (pts.length === 2) {
      ctx.lineTo(pts[1]!.x, pts[1]!.y);
      return;
    }
    for (let i = 1; i < pts.length - 1; i++) {
      const curr = pts[i]!;
      const next = pts[i + 1]!;
      const mx = (curr.x + next.x) * 0.5;
      const my = (curr.y + next.y) * 0.5;
      ctx.quadraticCurveTo(curr.x, curr.y, mx, my);
    }
    const last = pts[pts.length - 1]!;
    ctx.lineTo(last.x, last.y);
  }

  drawUnitTrail(unit: Unit) {
    if (!unit.trailPositions || unit.trailPositions.length === 0) return;
    const { ctx } = this;
    const pts = unit.trailPositions.map((pos) => this.tilePos(pos));
    ctx.save();
    if (pts.length >= 2) {
      ctx.strokeStyle = unit.color || '#c8a84b';
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([5, 6]);
      this.traceSmoothSpline(pts);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    pts.forEach((p, i) => {
      const alpha = ((i + 1) / pts.length) * 0.45;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = unit.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1.0;
    ctx.restore();
  }

  drawUnitBadge(unit: Unit, animTime: number) {
    const { ctx } = this;
    const p = this.unitPos(unit);
    const bx = p.x + HEX_SIZE * 0.45;
    const by = p.y - HEX_SIZE * 0.45;
    const r = 7;
    ctx.save();
    switch (unit.state) {
      case 'idle': {
        ctx.fillStyle = '#888';
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'moving': {
        const angle = animTime * 4;
        ctx.strokeStyle = '#f09030';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(bx, by, r, angle, angle + Math.PI * 1.3);
        ctx.stroke();
        break;
      }
      case 'working': {
        const alpha = 0.6 + 0.4 * Math.sin(animTime * 2.5);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#4080e0';
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1.0;
        break;
      }
      case 'sleeping': {
        ctx.fillStyle = 'rgba(160,160,160,0.5)';
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ccc';
        ctx.font = `${r + 2}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('z', bx + 1, by - 1);
        break;
      }
      case 'building': {
        const pct = (unit.workProgress ?? 0) / 100;
        ctx.fillStyle = '#2a1e0a';
        ctx.fillRect(bx - r, by - r, r * 2, r * 2);
        ctx.fillStyle = '#c8a84b';
        ctx.fillRect(bx - r, by - r + r * 2 * (1 - pct), r * 2, r * 2 * pct);
        ctx.strokeStyle = '#f0c050';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx - r, by - r, r * 2, r * 2);
        break;
      }
    }
    ctx.restore();
  }

  drawSubagentLink(parent: Unit, child: Unit, animTime: number) {
    const { ctx } = this;
    const pp = this.unitPos(parent);
    const cp = this.unitPos(child);
    const pulse = 0.25 + 0.15 * Math.sin(animTime * 2 + pp.x);
    ctx.save();
    ctx.strokeStyle = `rgba(139, 180, 248, ${pulse})`;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(pp.x, pp.y);
    ctx.lineTo(cp.x, cp.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  drawSubagentCountBadge(parent: Unit, childCount: number, animTime: number) {
    const { ctx } = this;
    const p = this.unitPos(parent);
    const bx = p.x - HEX_SIZE * 0.5;
    const by = p.y - HEX_SIZE * 0.55;
    const label = childCount > 5 ? `+${childCount - 5}` : String(childCount);
    ctx.save();
    ctx.fillStyle = 'rgba(20, 30, 60, 0.85)';
    ctx.strokeStyle = '#8ab4f8';
    ctx.lineWidth = 1.5;
    const w = label.length > 2 ? 22 : 16;
    ctx.beginPath();
    ctx.roundRect(bx - w / 2, by - 8, w, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#cfe2ff';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 0.85 + 0.15 * Math.sin(animTime * 3);
    ctx.fillText(label, bx, by);
    ctx.restore();
  }

  drawUnit(unit: Unit, animTime: number, selectedUnitId: string | null, ephemeral = false) {
    const { ctx } = this;
    const isEphemeral = ephemeral || unit.ephemeral;
    let ux: number, uy: number;
    if (unit.state === 'moving' && unit.path.length > 0 && unit.pathIndex < unit.path.length) {
      const from = this.tilePos(unit.path[unit.pathIndex]!);
      const to = this.tilePos(unit.path[Math.min(unit.pathIndex + 1, unit.path.length - 1)]!);
      ux = lerp(from.x, to.x, unit.pathProgress);
      uy = lerp(from.y, to.y, unit.pathProgress);
    } else {
      const p = this.unitPos(unit);
      ux = p.x;
      uy = p.y;
    }

    const floatY = Math.sin(animTime * 2.5 + ux * 0.01) * 2;
    ctx.save();
    ctx.translate(ux, uy + floatY);
    const scale = isEphemeral ? 0.8 : 1;
    if (scale !== 1) ctx.scale(scale, scale);

    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(2, HEX_SIZE * 0.35, HEX_SIZE * 0.22, HEX_SIZE * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();

    if (selectedUnitId === unit.id) {
      ctx.strokeStyle = '#f0c050';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, HEX_SIZE * 0.45, 0, Math.PI * 2);
      ctx.stroke();
    } else if (this.rtsSelected(unit.id)) {
      ctx.strokeStyle = '#5fd4ff';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(0, 0, HEX_SIZE * 0.45, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const groups = this.rtsGroups(unit.id);
    if (groups.length > 0) {
      const label = groups.join('·');
      ctx.font = `bold ${Math.round(HEX_SIZE * 0.17)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const w = ctx.measureText(label).width + 6;
      const by = HEX_SIZE * 0.5;
      ctx.fillStyle = 'rgba(10,14,20,0.85)';
      ctx.fillRect(-w / 2, by - 7, w, 14);
      ctx.strokeStyle = '#5fd4ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(-w / 2, by - 7, w, 14);
      ctx.fillStyle = '#5fd4ff';
      ctx.fillText(label, 0, by);
    }

    // Nation ring: an agent carries the flag of the nation that owns the city
    // it works in. Drawn under the selection ring so both stay readable.
    const nation = nationForUnit(unit, this.state.world.cities);
    if (nation) {
      ctx.strokeStyle = hexToRgba(nation.color, 0.9);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, HEX_SIZE * 0.52, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (isEphemeral) {
      const run = unit.subagentRunId ? this.state.subagents.get(unit.subagentRunId) : undefined;
      const kind = run?.kind ?? unit.type;
      const glyph =
        kind === 'explore' || unit.type === 'scout' ? '◈' : unit.type === 'caravan' ? '⛟' : '◆';
      const borderColor = unit.type === 'caravan' ? '#e8a040' : '#8ab4f8';
      ctx.beginPath();
      ctx.arc(0, 0, HEX_SIZE * 0.22, 0, Math.PI * 2);
      ctx.fillStyle = '#1a1208';
      ctx.fill();
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = borderColor;
      ctx.font = `bold ${HEX_SIZE * 0.2}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, 0, 0);
      ctx.restore();
      return;
    }

    // Unit Cluster (Diamond formation)
    const offsets = [
      { dx: 0, dy: -8 },
      { dx: -10, dy: 2 },
      { dx: 10, dy: 2 },
      { dx: 0, dy: 12 },
    ];

    const initials = unit.name
      .split(/[\s-_]/)
      .map((w) => w[0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase();

    offsets.forEach((off, _i) => {
      ctx.save();
      ctx.translate(off.dx, off.dy);

      // Shadow
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.beginPath();
      ctx.ellipse(1, 10, 8, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Body
      ctx.beginPath();
      ctx.arc(0, 0, HEX_SIZE * 0.18, 0, Math.PI * 2);
      ctx.fillStyle = '#1a1208';
      ctx.fill();
      ctx.strokeStyle = unit.color;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Bot Mode identity (pet/face) — drawn over the body. Falls back to the
      // initials below when no avatar is wired for this unit.
      drawUnitAvatar(unit, ctx);

      // Initials (only on the front-most unit or all if small)
      ctx.fillStyle = unit.color;
      ctx.font = `bold ${HEX_SIZE * 0.14}px 'Cinzel', serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials, 0, 0);

      ctx.restore();
    });

    if (unit.state === 'working' && unit.workProgress !== undefined) {
      ctx.strokeStyle = '#5b9b5b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(
        0,
        0,
        HEX_SIZE * 0.38,
        -Math.PI / 2,
        -Math.PI / 2 + (Math.PI * 2 * unit.workProgress) / 100,
      );
      ctx.stroke();
    }

    if (unit.state === 'sleeping') {
      ctx.font = `${HEX_SIZE * 0.25}px serif`;
      ctx.fillText('💤', 0, -HEX_SIZE * 0.5);
    }

    ctx.restore();
  }

  drawMoveRange(unit: Unit) {
    const { ctx } = this;
    const range = Math.floor(unit.movesLeft);
    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = '#c8a84b';
    for (let q = -range; q <= range; q++) {
      for (let r = Math.max(-range, -q - range); r <= Math.min(range, -q + range); r++) {
        const coord = { q: unit.coord.q + q, r: unit.coord.r + r };
        const tile = this.state.world.tiles.get(tileKey(coord));
        if (tile && !tile.inFog) {
          const pos = this.tilePos(coord);
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const angle = (Math.PI / 180) * (60 * i - 30);
            const x = pos.x + HEX_SIZE * 0.92 * Math.cos(angle);
            const y = pos.y + HEX_SIZE * 0.92 * Math.sin(angle);
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  drawMovementPath(unit: Unit) {
    if (unit.path.length < 2) return;
    const startIdx = Math.max(0, Math.min(unit.pathIndex ?? 0, unit.path.length - 2));
    const coords = unit.path.slice(startIdx);
    if (coords.length < 2) return;

    const pts = coords.map((c) => this.tilePos(c));
    const { ctx } = this;
    const accent = unit.color || '#f0c050';

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Dark outer casing (tranberry-bysa3-movementpath2 style)
    ctx.strokeStyle = 'rgba(18, 12, 4, 0.85)';
    ctx.lineWidth = 6.5;
    this.traceSmoothSpline(pts);
    ctx.stroke();

    // 2. Inner golden/agent ribbon
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3.5;
    this.traceSmoothSpline(pts);
    ctx.stroke();

    // 3. Directional arrowhead at destination hex
    const prev = pts[pts.length - 2]!;
    const dest = pts[pts.length - 1]!;
    const angle = Math.atan2(dest.y - prev.y, dest.x - prev.x);
    const arrowLen = 11;
    const arrowSpread = Math.PI * 0.78;
    ctx.save();
    ctx.translate(dest.x, dest.y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(4, 0);
    ctx.lineTo(4 - arrowLen, Math.sin(arrowSpread) * arrowLen);
    ctx.lineTo(4 - arrowLen * 0.65, 0);
    ctx.lineTo(4 - arrowLen, -Math.sin(arrowSpread) * arrowLen);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.strokeStyle = 'rgba(18, 12, 4, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fill();
    ctx.restore();

    // 4. Numbered step/turn cost pips along waypoints (1, 2, ...)
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i]!;
      const isLast = i === pts.length - 1;
      const r = isLast ? 9 : 7.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(20, 14, 6, 0.92)';
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = '#f5e6c4';
      ctx.font = `bold ${isLast ? 9.5 : 8.5}px 'Cinzel', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i), p.x, p.y + 0.5);
    }

    ctx.restore();
  }

  drawBuilding(building: Building) {
    if (building.state === 'complete') return;
    const city = this.state.world.cities.find((c) => c.id === building.cityId);
    if (!city) return;
    const pos = this.tilePos(city.coord);
    const barW = HEX_SIZE * 1.6;
    const barH = 8;
    const barX = pos.x - barW / 2;
    const barY = pos.y + HEX_SIZE * 0.5;
    const pct = building.progress / 100;
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = '#2a1e0a';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = building.type === 'wonder' ? '#c8a84b' : '#5b9b5b';
    ctx.fillRect(barX, barY, barW * pct, barH);
    ctx.strokeStyle = building.type === 'wonder' ? '#f0c050' : '#7ab87a';
    ctx.lineWidth = 1;
    ctx.strokeRect(barX, barY, barW, barH);
    ctx.fillStyle = '#e8d5a0';
    ctx.font = `${Math.max(8, HEX_SIZE * 0.18)}px 'Cinzel', serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${building.name} ${Math.round(building.progress)}%`, pos.x, barY - 2);
    ctx.restore();
  }
}
