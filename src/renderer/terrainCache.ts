// ─── RepoCiv — terrain layer cache for the flat 2D map ───────────────────────
// The terrain surfaces (one bevelled sprite, an edge and maybe fog per tile)
// are the bulk of a 2D frame's draw calls, and while the camera stands still
// they come out the same every frame. This keeps the last drawing in a layer
// the size of the screen and copies it in one drawImage while nothing that
// shapes it has changed.
//
// What shapes it:
// - the view: camera position, zoom, screen centre and canvas size. While the
//   view changes (panning, zooming) the frame draws straight to the screen as
//   before; the layer is only baked once the view holds still for a frame, so
//   moving the map never pays for a bake it cannot reuse.
// - the content: which tiles are visible and their terrain, revealed and fog
//   state, the fog toggle, whether the sprites have loaded, and the
//   shoreline animation (below).
//
// The ocean shoreline pulses (two wave rings on coastal tiles). Its radius
// moves at most 0.08·HEX_SIZE world px per second, so the layer is baked
// again often enough that a ring never moves more than WAVE_STEP_PX screen
// pixels between bakes: invisible steps, a fraction of the per-frame work.
// With "reduce motion" on, or no coast on screen, the waves do not move and
// the layer is reused until something else changes. Zoomed in far enough that
// the waves would need a bake about every frame, the frame skips the layer.
//
// Copying an opaque layer of the same size at the origin reproduces it pixel
// for pixel, and the bake draws the same calls in the same order as the
// direct path, so the picture does not change.

import { HEX_SIZE } from '../constants.ts';

/** Largest shoreline movement, in screen pixels, between two bakes. */
export const WAVE_STEP_PX = 0.25;
/** Fastest shoreline radius change: d/dt of 0.04·sin(2t)·HEX_SIZE, world px/s. */
const WAVE_SPEED = 0.08 * HEX_SIZE;
const MIN_WAVE_HZ = 4;
const MAX_WAVE_HZ = 60;
/**
 * At this bake rate or above the layer would be redrawn about every frame,
 * so the frame draws straight to the screen instead (no layer copy on top).
 */
export const MAX_CACHED_WAVE_HZ = 30;

/** How often (Hz) the layer must be rebaked for the shoreline at this zoom. */
export function waveBakeRate(zoom: number): number {
  const hz = Math.ceil((WAVE_SPEED * Math.max(0, zoom)) / WAVE_STEP_PX);
  return Math.min(MAX_WAVE_HZ, Math.max(MIN_WAVE_HZ, hz));
}

export interface TerrainView {
  x: number;
  y: number;
  zoom: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export interface TerrainLayer {
  canvas: { width: number; height: number };
  ctx: CanvasRenderingContext2D;
}

export type TerrainDraw = 'direct' | 'baked' | 'reused';

function defaultLayer(): TerrainLayer {
  const canvas = document.createElement('canvas');
  return { canvas, ctx: canvas.getContext('2d')! };
}

function sameView(a: TerrainView | null, b: TerrainView): boolean {
  return (
    a !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.zoom === b.zoom &&
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.width === b.width &&
    a.height === b.height
  );
}

export class TerrainCache {
  private layer: TerrainLayer | null = null;
  private lastView: TerrainView | null = null;
  private bakedView: TerrainView | null = null;
  private bakedContent = NaN;
  /** Frames drawn each way since start (tests and the perf bench read this). */
  readonly counts: Record<TerrainDraw, number> = { direct: 0, baked: 0, reused: 0 };

  constructor(private readonly makeLayer: () => TerrainLayer = defaultLayer) {}

  /** Drops the layer, e.g. when the 2D map is left for another view. */
  invalidate(): void {
    this.bakedView = null;
    this.bakedContent = NaN;
  }

  /**
   * Draws the terrain for this frame.
   * @param main      the screen context, already in world transform
   * @param view      the camera and canvas size the drawing depends on
   * @param content   a number that changes whenever the drawing would change,
   *                  or null when this frame should not use the layer at all
   * @param prepare   puts a fresh context into the state `main` had before the
   *                  terrain (background fill, world transform)
   * @param paint     draws the terrain into the given context
   */
  draw(
    main: CanvasRenderingContext2D,
    view: TerrainView,
    content: number | null,
    prepare: (ctx: CanvasRenderingContext2D) => void,
    paint: (ctx: CanvasRenderingContext2D) => void,
  ): TerrainDraw {
    const still = sameView(this.lastView, view);
    this.lastView = { ...view };
    if (!still || content === null) {
      // The view is moving: a bake now would be thrown away next frame.
      this.invalidate();
      paint(main);
      this.counts.direct++;
      return 'direct';
    }
    let how: TerrainDraw = 'reused';
    if (!sameView(this.bakedView, view) || this.bakedContent !== content) {
      const layer = (this.layer ??= this.makeLayer());
      if (layer.canvas.width !== view.width) layer.canvas.width = view.width;
      if (layer.canvas.height !== view.height) layer.canvas.height = view.height;
      const { ctx } = layer;
      ctx.save();
      prepare(ctx);
      paint(ctx);
      ctx.restore();
      this.bakedView = { ...view };
      this.bakedContent = content;
      how = 'baked';
    }
    main.save();
    main.setTransform(1, 0, 0, 1, 0, 0);
    main.globalAlpha = 1;
    main.globalCompositeOperation = 'source-over';
    main.drawImage(this.layer!.canvas as unknown as CanvasImageSource, 0, 0);
    main.restore();
    this.counts[how]++;
    return how;
  }
}

// ─── Content key helpers ─────────────────────────────────────────────────────

/** One step of a 32-bit FNV-1a style mix; order-sensitive. */
export function mixHash(h: number, value: number): number {
  let x = (h ^ (value | 0)) >>> 0;
  x = Math.imul(x, 0x01000193) >>> 0;
  return x ^ (x >>> 15);
}

const terrainCodes = new Map<string, number>();
/** A small stable number per terrain name. */
export function terrainCode(terrain: string): number {
  let code = terrainCodes.get(terrain);
  if (code === undefined) {
    code = terrainCodes.size + 1;
    terrainCodes.set(terrain, code);
  }
  return code;
}

const worldIds = new WeakMap<object, number>();
let nextWorldId = 1;
/** A number per tiles map, so a new world never reuses the old layer. */
export function worldTilesId(tiles: object): number {
  let id = worldIds.get(tiles);
  if (id === undefined) {
    id = nextWorldId++;
    worldIds.set(tiles, id);
  }
  return id;
}

/**
 * Copies the drawing state the terrain calls inherit from the screen context,
 * so a bake draws exactly what a direct draw would.
 */
export function copyDrawState(from: CanvasRenderingContext2D, to: CanvasRenderingContext2D): void {
  to.globalCompositeOperation = from.globalCompositeOperation;
  to.imageSmoothingEnabled = from.imageSmoothingEnabled;
  to.imageSmoothingQuality = from.imageSmoothingQuality;
  to.lineCap = from.lineCap;
  to.lineJoin = from.lineJoin;
  to.miterLimit = from.miterLimit;
  to.lineDashOffset = from.lineDashOffset;
  to.setLineDash(from.getLineDash());
  to.shadowBlur = from.shadowBlur;
  to.shadowColor = from.shadowColor;
  to.shadowOffsetX = from.shadowOffsetX;
  to.shadowOffsetY = from.shadowOffsetY;
  to.filter = from.filter;
}
