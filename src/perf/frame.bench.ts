// ─── RepoCiv — frame benchmarks (run: npm run perf) ──────────────────────────
// Node, no browser: draws the 2D macro map into a context that does nothing,
// so the numbers are the CPU cost of RepoCiv's own per-frame work (loops,
// lookups, allocations), not the GPU's. The WebGL view's per-frame work is
// covered by the world-signature case. Real paint time needs a browser:
// scripts/perf/browser-frames.mjs measures it in Chromium.

import { bench, describe } from 'vitest';
import { syntheticWorld, type WorldSize } from './syntheticWorld.ts';

import { domWrites, fakeCanvas, paintCalls } from './frameHarness.ts';

const { GameState } = await import('../game.ts');
const { Renderer } = await import('../renderer.ts');
const { computeWorldSignature } = await import('../three/ThreeMapRenderer.ts');
const { renderFrame } = await import('../renderer/frame.ts');

const SIZES: Record<string, WorldSize> = {
  mediano: { radius: 20, cities: 40, agents: 60, subagentsPerAgent: 2, buildingsPerCity: 3 },
  grande: { radius: 30, cities: 120, agents: 200, subagentsPerAgent: 3, buildingsPerCity: 3 },
};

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

  // Paint calls per frame with the camera still (terrain layer reused) and
  // moving (every tile drawn): the work a real GPU does, which Node cannot time.
  // Zoom 1 and zoomed out: the coast pulses slowly enough there for the layer
  // to be reused between its rebakes.
  r.selectedUnit = null;
  const paintsPerFrame = (zoom: number, move: boolean) => {
    const startX = r.cam.x;
    r.cam.zoom = zoom;
    renderFrame(r);
    paintCalls.calls = 0;
    const before = { ...r.terrainCache.counts };
    for (let i = 0; i < 60; i++) {
      if (move) r.cam.x += 3;
      r.animTime += 1 / 60;
      renderFrame(r);
    }
    r.cam.x = startX;
    const reused = r.terrainCache.counts.reused - before.reused;
    return { paints: paintCalls.calls / 60, reused };
  };
  for (const zoom of [1, 0.35]) {
    const moving = paintsPerFrame(zoom, true);
    const still = paintsPerFrame(zoom, false);
    process.stdout.write(
      `[perf] ${name}, zoom ${zoom}: dibujos por cuadro, cámara moviéndose = ${moving.paints.toFixed(0)}, quieta = ${still.paints.toFixed(0)} (capa reusada en ${still.reused} de 60 cuadros)\n`,
    );
  }
  r.cam.zoom = 2;

  describe(label, () => {
    bench('cuadro 2D completo, sin selección', () => {
      r.selectedUnit = null;
      r.cam.zoom = 2;
      r.animTime += 1 / 60;
      renderFrame(r);
    });
    bench('cuadro 2D completo, alejado y quieto (todo el mapa a la vista)', () => {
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
    bench('cuadro 2D completo, cámara quieta (zoom 1)', () => {
      r.selectedUnit = null;
      r.cam.zoom = 1;
      r.animTime += 1 / 60;
      renderFrame(r);
      r.cam.zoom = 2;
    });
    bench('firma del mundo (corre en cada cuadro de la vista 3D)', () => {
      computeWorldSignature(state);
    });
  });
}
