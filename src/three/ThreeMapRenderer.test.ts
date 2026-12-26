import { describe, it, expect } from 'vitest';
import { computeWorldSignature } from './ThreeMapRenderer.ts';
import { type GameState } from '../game.ts';
import { type City, type Unit, type Tile } from '../types.ts';
import { type Axial } from '../hex.ts';

// Minimal GameState factory that satisfies the contract used by
// computeWorldSignature. We only need world.tiles / world.cities /
// world.units; the rest of GameState is irrelevant.
function makeState(
  opts: {
    tiles?: Array<[Axial, Tile]>;
    cities?: City[];
    units?: Unit[];
  } = {},
): GameState {
  const tiles = new Map<Axial, Tile>();
  for (const [k, v] of opts.tiles ?? []) tiles.set(k, v);
  return {
    world: {
      tiles,
      cities: opts.cities ?? [],
      units: opts.units ?? [],
    },
  } as unknown as GameState;
}

const mkCity = (id: string, q: number, r: number): City => ({
  id,
  name: id,
  coord: { q, r },
  population: 0,
  territory: [],
  districts: [],
  buildings: [],
  isCapital: false,
});

const mkUnit = (id: string, q: number, r: number): Unit => ({
  id,
  name: id,
  type: 'worker',
  civ: 'gris',
  coord: { q, r },
  path: [],
  pathIndex: 0,
  pathProgress: 0,
  state: 'idle',
  speed: 1,
  color: '#fff',
  movesLeft: 1,
  maxMoves: 1,
  fatigue: 0,
  maxFatigue: 100,
  isResting: false,
  effectiveSpeed: 1,
});

const mkTile = (q: number, r: number): Tile => ({
  coord: { q, r },
  terrain: 'plains',
  resources: { gold: 0, science: 0, production: 0 },
  inFog: false,
  revealed: true,
});

describe('computeWorldSignature', () => {
  it('is stable for the same world state', () => {
    const a = makeState({
      cities: [mkCity('c1', 0, 0)],
      units: [mkUnit('u1', 1, 0)],
    });
    const b = makeState({
      cities: [mkCity('c1', 0, 0)],
      units: [mkUnit('u1', 1, 0)],
    });
    expect(computeWorldSignature(a)).toBe(computeWorldSignature(b));
  });

  it('changes when a city is added', () => {
    const a = makeState({ cities: [] });
    const b = makeState({ cities: [mkCity('c1', 0, 0)] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when a city moves without changing its terrain or territory size', () => {
    const a = makeState({ cities: [mkCity('c1', 0, 0)] });
    const b = makeState({ cities: [mkCity('c1', 3, 0)] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when a unit is added', () => {
    const a = makeState({ units: [] });
    const b = makeState({ units: [mkUnit('u1', 0, 0)] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when a city id changes (different id -> different)', () => {
    const a = makeState({ cities: [mkCity('c1', 0, 0)] });
    const b = makeState({ cities: [mkCity('c2', 0, 0)] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when tile count changes', () => {
    const a = makeState();
    const tile = mkTile(0, 0);
    const b = makeState({ tiles: [[{ q: 0, r: 0 }, tile]] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  // Units move (and change state) without changing id — the signature
  // must catch that, or unit meshes freeze mid-path in WebGL mode.
  it('changes when a unit moves to another hex', () => {
    const a = makeState({ units: [mkUnit('u1', 0, 0)] });
    const b = makeState({ units: [{ ...mkUnit('u1', 0, 0), coord: { q: 1, r: 0 } }] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when a unit changes state (idle → working)', () => {
    const a = makeState({ units: [mkUnit('u1', 0, 0)] });
    const b = makeState({ units: [{ ...mkUnit('u1', 0, 0), state: 'working' as const }] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  // Fog reveals flip tile.revealed/inFog without changing tile count —
  // the terrain mesh tints by fog, so the signature must catch it.
  it('changes when a tile is revealed', () => {
    const hidden = { ...mkTile(0, 0), revealed: false };
    const shown = { ...mkTile(0, 0), revealed: true };
    const a = makeState({ tiles: [[{ q: 0, r: 0 }, hidden]] });
    const b = makeState({ tiles: [[{ q: 0, r: 0 }, shown]] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('changes when a tile terrain changes (the brush paints in place)', () => {
    // Painting keeps the tile count and every other count identical, so the
    // terrain has to participate or the 3D scene never rebuilds.
    const a = makeState({ tiles: [[{ q: 0, r: 0 }, mkTile(0, 0)]] });
    const b = makeState({
      tiles: [
        [
          { q: 0, r: 0 },
          { ...mkTile(0, 0), terrain: 'mountain' as const },
        ],
      ],
    });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });

  it('stays cheap on large maps (runs at 60fps in the render loop)', () => {
    // 1200 tiles + 60 units ≈ a worst-case workspace. The signature runs
    // every frame; at 60fps it has ~16ms of TOTAL budget, so it must cost
    // a small fraction of a millisecond. 2ms bound: the 0.5ms version
    // flaked whenever the dev box ran Blender bakes / Playwright audits
    // alongside the suite (observed 0.88ms under load, ~0.1ms idle).
    // 2ms still catches accidental quadratic work by an order of
    // magnitude while surviving a loaded machine.
    const tiles: Array<[Axial, Tile]> = [];
    for (let q = 0; q < 40; q++) {
      for (let r = 0; r < 30; r++) {
        tiles.push([
          { q, r },
          { ...mkTile(q, r), revealed: (q + r) % 3 !== 0 },
        ]);
      }
    }
    const units = Array.from({ length: 60 }, (_, i) => mkUnit(`u${i}`, i % 40, i % 30));
    const cities = Array.from({ length: 12 }, (_, i) => mkCity(`c${i}`, i, i));
    const s = makeState({ tiles, units, cities });

    computeWorldSignature(s); // warm up
    const N = 200;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) computeWorldSignature(s);
    const avgMs = (performance.now() - t0) / N;
    expect(avgMs).toBeLessThan(2);
  });

  it('changes when city territory grows', () => {
    const small = mkCity('c1', 0, 0);
    const grown = { ...mkCity('c1', 0, 0), territory: [{ q: 1, r: 0 }] };
    const a = makeState({ cities: [small] });
    const b = makeState({ cities: [grown] });
    expect(computeWorldSignature(a)).not.toBe(computeWorldSignature(b));
  });
});

// The signature is a hash now (it used to be one long joined string). Every
// field the scene rebuild depends on must still flip it, one at a time.
describe('computeWorldSignature: every tracked field flips it', () => {
  const baseCity = (): City => ({
    ...mkCity('c1', 0, 0),
    territory: [{ q: 0, r: 0 }],
    districts: [
      {
        id: 'd',
        name: 'w',
        type: 'wonder',
        coord: { q: 1, r: 0 },
        wonderType: 'gaceta',
      } as City['districts'][number],
    ],
    color: [0.5, 0.25, 0.125],
  });
  const baseUnit = (): Unit => ({ ...mkUnit('u1', 2, 0), path: [{ q: 2, r: 0 }], pathIndex: 0 });
  const sig = (city: City, unit: Unit, tile = mkTile(0, 0), selected: string | null = null) => {
    const s = makeState({ cities: [city], units: [unit] });
    (s.world.tiles as Map<string, Tile>).set('0,0', tile);
    (s as unknown as { selectedUnit: { id: string } | null }).selectedUnit = selected
      ? { id: selected }
      : null;
    return computeWorldSignature(s);
  };
  const base = sig(baseCity(), baseUnit());

  const cases: Array<[string, () => string]> = [
    ['city name', () => sig({ ...baseCity(), name: 'other' }, baseUnit())],
    ['city territory size', () => sig({ ...baseCity(), territory: [] }, baseUnit())],
    ['city colour', () => sig({ ...baseCity(), color: [0.5, 0.25, 0.2] }, baseUnit())],
    ['wonder district', () => sig({ ...baseCity(), districts: [] }, baseUnit())],
    [
      'failed process',
      () =>
        sig(
          { ...baseCity(), buildings: [{ state: 'failed' } as City['buildings'][number]] },
          baseUnit(),
        ),
    ],
    [
      'tile skill health',
      () => sig(baseCity(), baseUnit(), { ...mkTile(0, 0), skillHealth: 'broken' }),
    ],
    ['unit type', () => sig(baseCity(), { ...baseUnit(), type: 'scout' })],
    ['unit path length', () => sig(baseCity(), { ...baseUnit(), path: [] })],
    ['unit path index', () => sig(baseCity(), { ...baseUnit(), pathIndex: 1 })],
    ['unit state', () => sig(baseCity(), { ...baseUnit(), state: 'working' })],
    ['selected unit', () => sig(baseCity(), baseUnit(), mkTile(0, 0), 'u1')],
  ];
  it.each(cases)('%s', (_name, changed) => {
    expect(changed()).not.toBe(base);
  });

  it('does not confuse where one id ends and the next field starts', () => {
    const a = sig({ ...baseCity(), id: 'ab', name: 'c' }, baseUnit());
    const b = sig({ ...baseCity(), id: 'a', name: 'bc' }, baseUnit());
    expect(a).not.toBe(b);
  });

  it('is the same for an equal world', () => {
    expect(sig(baseCity(), baseUnit())).toBe(base);
  });
});
