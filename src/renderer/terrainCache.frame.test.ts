// The terrain layer must hold exactly what a direct frame draws. This runs the
// real 2D frame on a synthetic world with recording contexts and compares the
// calls: the bake's terrain calls against a direct frame's, and the reused
// frame against the direct one with the terrain replaced by one copy.

import { describe, expect, it } from 'vitest';
import { fakeCanvas } from '../perf/frameHarness.ts';
import { syntheticWorld } from '../perf/syntheticWorld.ts';
import { TerrainCache, type TerrainLayer } from './terrainCache.ts';

const { GameState } = await import('../game.ts');
const { Renderer } = await import('../renderer.ts');
const { renderFrame } = await import('./frame.ts');

type Call = string;

function recorder(log: Call[]): CanvasRenderingContext2D {
  const gradient = { addColorStop() {} };
  const store: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getLineDash: () => [],
  };
  const fmt = (v: unknown) =>
    typeof v === 'number' ? v.toFixed(3) : typeof v === 'object' ? 'obj' : String(v);
  return new Proxy(store, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (/^create(Linear|Radial|Conic)Gradient$|^createPattern$/.test(prop)) return () => gradient;
      return (...args: unknown[]) => {
        log.push(`${prop}(${args.map(fmt).join(',')})`);
      };
    },
    set(target, prop: string, value) {
      log.push(`${prop}=${fmt(value)}`);
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function setup() {
  const mainLog: Call[] = [];
  const layerLog: Call[] = [];
  const layerCanvas = { width: 0, height: 0 };
  const layer: TerrainLayer = { canvas: layerCanvas, ctx: recorder(layerLog) };
  const state = new GameState(
    syntheticWorld({ radius: 8, cities: 6, agents: 5, subagentsPerAgent: 1, buildingsPerCity: 1 }),
  );
  const r = new Renderer(fakeCanvas(recorder(mainLog)), state);
  (r as unknown as { terrainCache: TerrainCache }).terrainCache = new TerrainCache(() => layer);
  r.worldRenderMode = 'flat';
  r.cam.zoom = 1;
  r.animTime = 5;
  return { r, state, mainLog, layerLog };
}

/** Frames the given camera position, returning the screen calls it made. */
function frame(t: ReturnType<typeof setup>): Call[] {
  t.mainLog.length = 0;
  t.layerLog.length = 0;
  renderFrame(t.r);
  return [...t.mainLog];
}

function splitAround(a: Call[], b: Call[]) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  // The copy is wrapped in save()/restore(), and so is the first and last
  // terrain call, so the common ends swallow one of each: give them back.
  if (p > 0 && a[p - 1] === 'save()') p--;
  if (s > 0 && a[a.length - s] === 'restore()') s--;
  return { aMid: a.slice(p, a.length - s), bMid: b.slice(p, b.length - s) };
}

describe('terrain layer in the real 2D frame', () => {
  it('bakes the same terrain calls a direct frame draws, and reuses them as one copy', () => {
    const t = setup();
    t.r.cam.x -= 1; // a different view first, so the next frame draws directly
    frame(t);
    t.r.cam.x += 1;
    const direct = frame(t); // view just changed: direct
    expect(t.r.terrainCache.counts.direct).toBe(2);
    frame(t); // still: bake
    const baked = [...t.layerLog];
    expect(t.r.terrainCache.counts.baked).toBe(1);
    const reused = frame(t);
    expect(t.r.terrainCache.counts.reused).toBe(1);

    const { aMid: terrain, bMid: copy } = splitAround(direct, reused);
    expect(terrain.length).toBeGreaterThan(50);
    expect(copy).toEqual([
      'save()',
      'setTransform(1.000,0.000,0.000,1.000,0.000,0.000)',
      'globalAlpha=1.000',
      'globalCompositeOperation=source-over',
      'drawImage(obj,0.000,0.000)',
      'restore()',
    ]);
    // The bake: save, copied state, background, world transform, then the
    // exact terrain calls of the direct frame, then restore.
    expect(baked.slice(-1 - terrain.length, -1)).toEqual(terrain);
    expect(baked).toContain('fillStyle=#0d0f08');
    expect(baked).toContain('translate(800.000,450.000)');
  });

  it('rebakes when a tile is revealed, and when the shoreline has moved enough', () => {
    const t = setup();
    frame(t);
    frame(t);
    const counts = t.r.terrainCache.counts;
    const bakedBefore = counts.baked;
    frame(t);
    expect(counts.baked).toBe(bakedBefore);

    const hidden = [...t.state.world.tiles.values()].find((tile) => !tile.revealed);
    const anyTile = hidden ?? [...t.state.world.tiles.values()][0]!;
    anyTile.revealed = !anyTile.revealed;
    anyTile.inFog = !anyTile.revealed;
    frame(t);
    expect(counts.baked).toBe(bakedBefore + 1);

    // A tiny step in time keeps the layer; a whole second rebakes it.
    t.r.animTime += 0.001;
    frame(t);
    expect(counts.baked).toBe(bakedBefore + 1);
    t.r.animTime += 1;
    frame(t);
    expect(counts.baked).toBe(bakedBefore + 2);
  });

  it('draws directly when zoomed in far enough that the shoreline needs every frame', () => {
    const t = setup();
    t.r.cam.zoom = 3;
    frame(t);
    frame(t);
    frame(t);
    expect(t.r.terrainCache.counts.baked).toBe(0);
    expect(t.r.terrainCache.counts.direct).toBe(3);
  });
});
