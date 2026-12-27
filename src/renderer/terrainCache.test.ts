import { describe, expect, it } from 'vitest';
import {
  MAX_CACHED_WAVE_HZ,
  TerrainCache,
  WAVE_STEP_PX,
  copyDrawState,
  mixHash,
  terrainCode,
  waveBakeRate,
  worldTilesId,
  type TerrainLayer,
  type TerrainView,
} from './terrainCache.ts';
import { HEX_SIZE } from '../constants.ts';

type Call = [string, ...unknown[]];

/** A 2D context that records calls (and property writes) in order. */
function recorder(log: Call[]): CanvasRenderingContext2D {
  const store: Record<string, unknown> = { getLineDash: () => [] };
  return new Proxy(store, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return (...args: unknown[]) => {
        log.push([prop, ...args]);
      };
    },
    set(target, prop: string, value) {
      log.push([`=${prop}`, value]);
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function setup() {
  const mainLog: Call[] = [];
  const layerLog: Call[] = [];
  const layer: TerrainLayer = { canvas: { width: 0, height: 0 }, ctx: recorder(layerLog) };
  let made = 0;
  const cache = new TerrainCache(() => {
    made++;
    return layer;
  });
  const view: TerrainView = { x: 10, y: 20, zoom: 1, cx: 800, cy: 450, width: 1600, height: 900 };
  const prepare = (ctx: CanvasRenderingContext2D) => ctx.fillRect(0, 0, 1600, 900);
  const paint = (ctx: CanvasRenderingContext2D) => {
    ctx.drawImage({} as CanvasImageSource, 1, 2);
    ctx.stroke();
  };
  return {
    mainLog,
    layerLog,
    layer,
    cache,
    view,
    main: recorder(mainLog),
    draw: (v: TerrainView, content: number | null) =>
      cache.draw(recorder(mainLog), v, content, prepare, paint),
    made: () => made,
  };
}

describe('TerrainCache', () => {
  it('draws straight to the screen while the view moves, and makes no layer', () => {
    const t = setup();
    expect(t.draw(t.view, 1)).toBe('direct');
    expect(t.draw({ ...t.view, x: 11 }, 1)).toBe('direct');
    expect(t.draw({ ...t.view, x: 11, zoom: 1.1 }, 1)).toBe('direct');
    expect(t.made()).toBe(0);
    expect(t.mainLog.map((c) => c[0])).toEqual([
      'drawImage',
      'stroke',
      'drawImage',
      'stroke',
      'drawImage',
      'stroke',
    ]);
  });

  it('bakes once the view holds still, then reuses the layer', () => {
    const t = setup();
    t.draw(t.view, 7);
    expect(t.draw(t.view, 7)).toBe('baked');
    expect(t.draw(t.view, 7)).toBe('reused');
    expect(t.draw(t.view, 7)).toBe('reused');
    expect(t.made()).toBe(1);
    expect(t.layer.canvas).toEqual({ width: 1600, height: 900 });
    // The layer got the same paint calls the direct path made, after prepare.
    expect(t.layerLog.map((c) => c[0])).toEqual([
      'save',
      'fillRect',
      'drawImage',
      'stroke',
      'restore',
    ]);
    expect(t.layerLog[2]).toEqual(['drawImage', {}, 1, 2]);
    expect(t.cache.counts).toEqual({ direct: 1, baked: 1, reused: 2 });
  });

  it('copies the layer at the origin with no transform, and paints nothing else', () => {
    const t = setup();
    t.draw(t.view, 7);
    t.draw(t.view, 7);
    t.mainLog.length = 0;
    t.draw(t.view, 7);
    expect(t.mainLog).toEqual([
      ['save'],
      ['setTransform', 1, 0, 0, 1, 0, 0],
      ['=globalAlpha', 1],
      ['=globalCompositeOperation', 'source-over'],
      ['drawImage', t.layer.canvas, 0, 0],
      ['restore'],
    ]);
  });

  it('bakes again when the content changes', () => {
    const t = setup();
    t.draw(t.view, 7);
    t.draw(t.view, 7);
    expect(t.draw(t.view, 8)).toBe('baked');
    expect(t.draw(t.view, 8)).toBe('reused');
  });

  it('goes back to direct drawing as soon as the view moves, and rebakes after', () => {
    const t = setup();
    t.draw(t.view, 7);
    t.draw(t.view, 7);
    const moved = { ...t.view, width: 1200 };
    expect(t.draw(moved, 7)).toBe('direct');
    expect(t.draw(moved, 7)).toBe('baked');
    expect(t.layer.canvas.width).toBe(1200);
    // Back to the old view: the layer holds the moved one, so it must rebake.
    expect(t.draw(t.view, 7)).toBe('direct');
    expect(t.draw(t.view, 7)).toBe('baked');
  });

  it('skips the layer when the frame asks for it (content null)', () => {
    const t = setup();
    t.draw(t.view, 7);
    t.draw(t.view, 7);
    expect(t.draw(t.view, null)).toBe('direct');
    expect(t.draw(t.view, 7)).toBe('baked');
  });

  it('rebakes after invalidate', () => {
    const t = setup();
    t.draw(t.view, 7);
    t.draw(t.view, 7);
    t.cache.invalidate();
    expect(t.draw(t.view, 7)).toBe('baked');
  });
});

describe('waveBakeRate', () => {
  it('keeps every shoreline step at or under WAVE_STEP_PX on screen', () => {
    for (const zoom of [0.25, 0.5, 1, 1.5, 1.8]) {
      const hz = waveBakeRate(zoom);
      const maxStep = (0.08 * HEX_SIZE * zoom) / hz;
      expect(maxStep).toBeLessThanOrEqual(WAVE_STEP_PX + 1e-9);
    }
  });

  it('stays between 4 and 60 per second', () => {
    expect(waveBakeRate(0)).toBe(4);
    expect(waveBakeRate(0.01)).toBe(4);
    expect(waveBakeRate(100)).toBe(60);
  });

  it('reaches the skip threshold only when zoomed in', () => {
    expect(waveBakeRate(1)).toBeLessThan(MAX_CACHED_WAVE_HZ);
    expect(waveBakeRate(3)).toBeGreaterThanOrEqual(MAX_CACHED_WAVE_HZ);
  });
});

describe('content key helpers', () => {
  it('mixHash depends on order and on every value', () => {
    const a = mixHash(mixHash(1, 2), 3);
    expect(mixHash(mixHash(1, 3), 2)).not.toBe(a);
    expect(mixHash(mixHash(1, 2), 4)).not.toBe(a);
    expect(mixHash(mixHash(1, 2), 3)).toBe(a);
  });

  it('terrainCode is stable and distinct per terrain', () => {
    const ocean = terrainCode('ocean');
    expect(terrainCode('ocean')).toBe(ocean);
    expect(terrainCode('forest')).not.toBe(ocean);
  });

  it('worldTilesId tells two tile maps apart and remembers each', () => {
    const a = new Map();
    const b = new Map();
    expect(worldTilesId(a)).toBe(worldTilesId(a));
    expect(worldTilesId(a)).not.toBe(worldTilesId(b));
  });

  it('copyDrawState copies the inherited drawing state', () => {
    const from = {
      globalCompositeOperation: 'multiply',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'high',
      lineCap: 'round',
      lineJoin: 'bevel',
      miterLimit: 3,
      lineDashOffset: 2,
      getLineDash: () => [4, 2],
      shadowBlur: 5,
      shadowColor: 'red',
      shadowOffsetX: 1,
      shadowOffsetY: 2,
      filter: 'blur(1px)',
    } as unknown as CanvasRenderingContext2D;
    let dash: number[] = [];
    const to = {
      setLineDash: (d: number[]) => {
        dash = d;
      },
    } as unknown as CanvasRenderingContext2D & Record<string, unknown>;
    copyDrawState(from, to);
    expect(to).toMatchObject({
      globalCompositeOperation: 'multiply',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'high',
      lineCap: 'round',
      lineJoin: 'bevel',
      miterLimit: 3,
      lineDashOffset: 2,
      shadowBlur: 5,
      shadowColor: 'red',
      shadowOffsetX: 1,
      shadowOffsetY: 2,
      filter: 'blur(1px)',
    });
    expect(dash).toEqual([4, 2]);
  });
});
