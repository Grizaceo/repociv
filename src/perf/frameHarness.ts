// ─── RepoCiv — run the real 2D frame in Node (benches and frame tests) ───────
// Stubs the few browser globals the Renderer touches, with canvases whose 2D
// context does nothing (optionally counting paint calls). Import it before
// game.ts / renderer.ts, and only from *.bench.ts and *.test.ts files.

import { nullContext2D } from './syntheticWorld.ts';

const g = globalThis as Record<string, unknown>;
const noop = () => undefined;

/** Counts DOM writes the frame makes to the selection bar (should be ~0 once steady). */
export const domWrites = { count: 0 };
/** Paint calls on every canvas the frame harness hands out (screen and layers). */
export const paintCalls = { calls: 0 };

const fakeEl = (): Record<string, unknown> => {
  const children = new Map<string, Record<string, unknown>>();
  return {
    classList: { add: noop, remove: noop, contains: () => false, toggle: noop },
    querySelector: (sel: string) => {
      if (!children.has(sel)) children.set(sel, fakeEl());
      return children.get(sel);
    },
    style: {},
    dataset: {},
    set innerHTML(_v: string) {
      domWrites.count++;
    },
    textContent: '',
  };
};
const breadcrumb = fakeEl();

g.document ??= {
  addEventListener: noop,
  removeEventListener: noop,
  getElementById: (id: string) => (id === 'selection-breadcrumb' ? breadcrumb : null),
  querySelector: () => null,
  createElement: () => {
    const ctx = nullContext2D(paintCalls);
    return { width: 0, height: 0, getContext: () => ctx, style: {} };
  },
  body: { classList: { add: noop, remove: noop, contains: () => false } },
};
g.window ??= {
  addEventListener: noop,
  innerWidth: 1600,
  innerHeight: 900,
  devicePixelRatio: 1,
  location: { search: '' },
  matchMedia: () => ({ matches: false, addEventListener: noop }),
  localStorage: { getItem: () => null, setItem: noop },
};
g.localStorage ??= (g.window as { localStorage: unknown }).localStorage;
g.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};

/** The screen canvas: 1600×900, its context optionally a given one. */
export function fakeCanvas(ctx: CanvasRenderingContext2D = nullContext2D(paintCalls)) {
  return {
    width: 1600,
    height: 900,
    tabIndex: 0,
    dataset: {} as Record<string, string>,
    style: {},
    getContext: () => ctx,
    addEventListener: noop,
    removeEventListener: noop,
    focus: noop,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 900 }),
  } as unknown as HTMLCanvasElement;
}
