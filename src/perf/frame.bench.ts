// ─── RepoCiv — frame benchmarks (run: npm run perf) ──────────────────────────
// Node, no browser: draws the 2D macro map into a context that does nothing,
// so the numbers are the CPU cost of RepoCiv's own per-frame work (loops,
// lookups, allocations), not the GPU's. The WebGL view's per-frame work is
// covered by the world-signature case. Real paint time needs a browser:
// scripts/perf/browser-frames.mjs measures it in Chromium.

import { bench, describe } from 'vitest';
import { syntheticWorld, nullContext2D, type WorldSize } from './syntheticWorld.ts';

const g = globalThis as Record<string, unknown>;
const noop = () => undefined;
/** Counts DOM writes the frame makes to the selection bar (should be ~0 once steady). */
export const domWrites = { count: 0 };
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
  createElement: () => ({ getContext: () => nullContext2D(), style: {} }),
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

const { GameState } = await import('../game.ts');
const { Renderer } = await import('../renderer.ts');
const { computeWorldSignature } = await import('../three/ThreeMapRenderer.ts');
const { renderFrame } = await import('../renderer/frame.ts');

const SIZES: Record<string, WorldSize> = {
  mediano: { radius: 20, cities: 40, agents: 60, subagentsPerAgent: 2, buildingsPerCity: 3 },
  grande: { radius: 30, cities: 120, agents: 200, subagentsPerAgent: 3, buildingsPerCity: 3 },
};

function fakeCanvas() {
  const ctx = nullContext2D();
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

for (const [name, size] of Object.entries(SIZES)) {
  const state = new GameState(syntheticWorld(size));
  const r = new Renderer(fakeCanvas(), state);
  r.worldRenderMode = 'flat';
  // Zoomed in: the most expensive LOD (every tile's decor is drawn).
  r.cam.zoom = 2;
  const firstAgent = state.world.units.find((u) => !u.ephemeral)!;
  const units = state.world.units.length;
  const label = `${name} (${state.world.tiles.size} casillas, ${state.world.cities.length} ciudades, ${units} agentes)`;

  // Selection bar writes per frame with an agent selected, once steady.
  r.selectedUnit = firstAgent;
  renderFrame(r);
  domWrites.count = 0;
  for (let i = 0; i < 60; i++) renderFrame(r);
  process.stdout.write(
    `[perf] ${name}: escrituras al DOM por cuadro con selección = ${(domWrites.count / 60).toFixed(2)}\n`,
  );

  describe(label, () => {
    bench('cuadro 2D completo, sin selección', () => {
      r.selectedUnit = null;
      r.cam.zoom = 2;
      r.animTime += 1 / 60;
      renderFrame(r);
    });
    bench('cuadro 2D completo, alejado (todo el mapa a la vista)', () => {
      r.selectedUnit = null;
      r.cam.zoom = 0.35;
      r.animTime += 1 / 60;
      renderFrame(r);
      r.cam.zoom = 2;
    });
    bench('cuadro 2D completo, con un agente seleccionado', () => {
      r.selectedUnit = firstAgent;
      r.animTime += 1 / 60;
      renderFrame(r);
    });
    bench('firma del mundo (corre en cada cuadro de la vista 3D)', () => {
      computeWorldSignature(state);
    });
  });
}
