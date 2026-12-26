// ─── RepoCiv — Minimap rendering ─────────────────────────────────────────────
import { type Camera } from './hex.ts';
import { type GameState } from './game.ts';
import { TERRAIN_COLOR } from './map.ts';
import { HEX_SIZE } from './constants.ts';
import type { Axial } from './hex.ts';

/** A minimap ping: an expanding ring where an alert happened (RTS layer). */
export interface MinimapPing {
  coord: Axial;
  color: string;
  bornAt: number;
}

export const PING_LIFETIME_MS = 3000;
const MAX_PINGS = 12;

/** Pings still alive at `now`, oldest dropped first past the cap. */
export function livePings(pings: readonly MinimapPing[], now: number): MinimapPing[] {
  return pings.filter((p) => now - p.bornAt < PING_LIFETIME_MS).slice(-MAX_PINGS);
}

export class MinimapRenderer {
  private bounds = { minQ: 0, maxQ: 0, minR: 0, maxR: 0, minS: 0, maxS: 0 };
  private cacheCanvas = document.createElement('canvas');
  private isDirty = true;
  private lastFog = true;
  private lastRevealedCount = -1;

  private pings: MinimapPing[] = [];

  constructor(private state: GameState) {}

  /** Flash a ring on the minimap at an axial hex. */
  ping(coord: Axial, color = '#ff5a3c', now = performance.now()): void {
    this.pings = livePings([...this.pings, { coord, color, bornAt: now }], now);
  }

  hasLivePings(now = performance.now()): boolean {
    return this.pings.some((p) => now - p.bornAt < PING_LIFETIME_MS);
  }

  private computeBounds() {
    let minQ = Infinity,
      maxQ = -Infinity,
      minR = Infinity,
      maxR = -Infinity;
    let revealedCount = 0;
    for (const tile of this.state.world.tiles.values()) {
      if (tile.revealed) revealedCount++;
      if (tile.terrain === 'ocean' && !tile.revealed) continue;
      if (tile.coord.q < minQ) minQ = tile.coord.q;
      if (tile.coord.q > maxQ) maxQ = tile.coord.q;
      if (tile.coord.r < minR) minR = tile.coord.r;
      if (tile.coord.r > maxR) maxR = tile.coord.r;
    }
    // The draw projection offsets each row by q/2 (the axial shear). Bounds
    // measured on raw r therefore describe a box the drawing does not fit in:
    // tiles at high q were pushed past the bottom edge and clipped, which is
    // what turned the minimap into a diagonal wedge with a black corner.
    // Measure the projected row instead, so the fit is over what is drawn.
    let minS = Infinity;
    let maxS = -Infinity;
    for (const tile of this.state.world.tiles.values()) {
      if (tile.terrain === 'ocean' && !tile.revealed) continue;
      const sv = tile.coord.r - minR + (tile.coord.q - minQ) * 0.5;
      if (sv < minS) minS = sv;
      if (sv > maxS) maxS = sv;
    }
    this.bounds = { minQ, maxQ, minR, maxR, minS, maxS };
    return revealedCount;
  }

  draw(cam: Camera, mainCanvas: HTMLCanvasElement, fogEnabled: boolean) {
    const mm = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
    if (!mm) return;
    const ctx = mm.getContext('2d');
    if (!ctx) return;

    const revealedCount = this.computeBounds();
    const { minQ, maxQ, minR } = this.bounds;
    if (!isFinite(minQ)) return;

    if (
      this.lastFog !== fogEnabled ||
      this.lastRevealedCount !== revealedCount ||
      mm.width !== this.cacheCanvas.width ||
      mm.height !== this.cacheCanvas.height
    ) {
      this.isDirty = true;
    }

    const padX = 2,
      padY = 2;
    const cellW = (mm.width - padX * 2) / Math.max(1, maxQ - minQ + 1);
    const cellH = (mm.height - padY * 2) / Math.max(1, this.bounds.maxS - this.bounds.minS + 1);
    const rowY = (q: number, r: number) =>
      padY + (r - minR + (q - minQ) * 0.5 - this.bounds.minS) * cellH;

    if (this.isDirty) {
      this.cacheCanvas.width = mm.width;
      this.cacheCanvas.height = mm.height;
      const cctx = this.cacheCanvas.getContext('2d')!;
      cctx.fillStyle = '#050505';
      cctx.fillRect(0, 0, mm.width, mm.height);

      for (const tile of this.state.world.tiles.values()) {
        const c = TERRAIN_COLOR[tile.terrain]!;
        cctx.fillStyle = tile.inFog && fogEnabled ? '#1a1208' : c.fill;
        const x = padX + (tile.coord.q - minQ) * cellW;
        const y = rowY(tile.coord.q, tile.coord.r);
        // Overdraw by a hair: adjacent cells otherwise leave sub-pixel seams
        // that read as a grid the main map does not have.
        cctx.fillRect(x, y, Math.max(1, cellW) + 0.5, Math.max(1, cellH) + 0.5);
        if (tile.city) {
          cctx.fillStyle = tile.city.isCapital ? '#f0c050' : '#c8a84b';
          cctx.fillRect(x - 1, y - 1, Math.max(2, cellW + 2), Math.max(2, cellH + 2));
        }
      }
      this.isDirty = false;
      this.lastFog = fogEnabled;
      this.lastRevealedCount = revealedCount;
    }

    // Draw cached terrain layer
    ctx.drawImage(this.cacheCanvas, 0, 0);

    // Draw dynamic units layer
    for (const u of this.state.world.units) {
      if (u.hidden) continue;
      const x = padX + (u.coord.q - minQ) * cellW;
      const y = rowY(u.coord.q, u.coord.r);
      ctx.fillStyle = u.color;
      ctx.fillRect(x - 1, y - 1, 4, 4);
    }

    // RTS pings: expanding rings, two pulses over the lifetime.
    if (this.pings.length > 0) {
      const now = performance.now();
      this.pings = livePings(this.pings, now);
      for (const p of this.pings) {
        const t = (now - p.bornAt) / PING_LIFETIME_MS; // 0..1
        const pulse = (t * 2) % 1;
        const x = padX + (p.coord.q - minQ) * cellW + cellW / 2;
        const y = rowY(p.coord.q, p.coord.r) + cellH / 2;
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 3 + pulse * 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = p.color;
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
        ctx.restore();
      }
    }

    // Viewport indicator
    const tlWorld = {
      x: cam.x - mainCanvas.width / 2 / cam.zoom,
      y: cam.y - mainCanvas.height / 2 / cam.zoom,
    };
    const brWorld = {
      x: cam.x + mainCanvas.width / 2 / cam.zoom,
      y: cam.y + mainCanvas.height / 2 / cam.zoom,
    };
    const worldQ = (px: number) => px / (HEX_SIZE * 1.5);
    const tlQ = worldQ(tlWorld.x),
      brQ = worldQ(brWorld.x);
    const x1 = padX + (tlQ - minQ) * cellW;
    const x2 = padX + (brQ - minQ) * cellW;
    ctx.strokeStyle = '#c8a84b88';
    ctx.lineWidth = 1;
    ctx.strokeRect(
      Math.max(0, Math.min(mm.width, x1)),
      padY,
      Math.max(2, x2 - x1),
      Math.max(2, mm.height - padY * 2),
    );
  }

  click(mx: number, my: number, cam: Camera) {
    const mm = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
    if (!mm) return;
    const { minQ, maxQ, minR } = this.bounds;
    if (!isFinite(minQ)) return;
    const padX = 2,
      padY = 2;
    const cellW = (mm.width - padX * 2) / Math.max(1, maxQ - minQ + 1);
    const cellH = (mm.height - padY * 2) / Math.max(1, this.bounds.maxS - this.bounds.minS + 1);
    const q = (mx - padX) / cellW + minQ;
    const r = (my - padY) / cellH + this.bounds.minS - (q - minQ) * 0.5 + minR;
    cam.x = HEX_SIZE * 1.5 * q;
    cam.y = HEX_SIZE * ((Math.sqrt(3) / 2) * q + Math.sqrt(3) * r);
  }
}
