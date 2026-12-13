// ─── RepoCiv — synthetic world for frame benchmarks (no DOM, no bridge) ──────
// Deterministic: same sizes give the same world, so before/after numbers
// compare like with like. Used by *.bench.ts only.

import type { Axial } from '../hex.ts';
import type { Building, City, Terrain, Tile, Unit, World } from '../types.ts';
import { tileKey } from '../types.ts';

const TERRAINS: Terrain[] = ['plains', 'forest', 'mountain', 'desert', 'hills', 'ocean'];
const UNIT_TYPES = ['hero', 'worker', 'scout', 'claude', 'codex'] as const;

export interface WorldSize {
  radius: number;
  cities: number;
  agents: number;
  /** Ephemeral subagent detachments per agent. */
  subagentsPerAgent: number;
  /** Buildings per city; one in three is under construction. */
  buildingsPerCity: number;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return s / 0x100000000;
  };
}

export function syntheticWorld(size: WorldSize, seed = 7): World {
  const rand = rng(seed);
  const tiles = new Map<string, Tile>();
  const coords: Axial[] = [];
  for (let q = -size.radius; q <= size.radius; q++) {
    for (
      let r = Math.max(-size.radius, -q - size.radius);
      r <= Math.min(size.radius, -q + size.radius);
      r++
    ) {
      const coord = { q, r };
      coords.push(coord);
      tiles.set(tileKey(coord), {
        coord,
        terrain: TERRAINS[Math.floor(rand() * TERRAINS.length)]!,
        resources: { gold: 0, science: 0, production: 0 },
        inFog: rand() < 0.2,
        revealed: true,
      });
    }
  }
  const pick = () => coords[Math.floor(rand() * coords.length)]!;
  const cities: City[] = [];
  const buildings: Building[] = [];
  for (let i = 0; i < size.cities; i++) {
    const coord = pick();
    const city: City = {
      id: `city-${i}`,
      name: `repo-${i}`,
      coord,
      population: Math.floor(rand() * 500),
      territory: [coord],
      districts: [],
      buildings: [],
      isCapital: i === 0,
    };
    for (let b = 0; b < size.buildingsPerCity; b++) {
      const building: Building = {
        id: `b-${i}-${b}`,
        name: `proc ${b}`,
        type: 'building',
        cityId: city.id,
        progress: 40,
        durationSeconds: 60,
        elapsedSeconds: 20,
        state: b % 3 === 0 ? 'building' : 'complete',
      };
      buildings.push(building);
      city.buildings.push(building);
    }
    cities.push(city);
    tiles.get(tileKey(coord))!.city = city;
  }
  const units: Unit[] = [];
  const unit = (id: string, coord: Axial, extra: Partial<Unit> = {}): Unit => ({
    id,
    name: id,
    type: UNIT_TYPES[units.length % UNIT_TYPES.length]!,
    civ: 'gris',
    coord,
    path: [],
    pathIndex: 0,
    pathProgress: 0,
    state: 'working',
    speed: 1,
    color: '#c8a84b',
    movesLeft: 2,
    maxMoves: 2,
    fatigue: 80,
    maxFatigue: 100,
    isResting: false,
    effectiveSpeed: 1,
    ...extra,
  });
  for (let a = 0; a < size.agents; a++) {
    const home = cities[a % Math.max(1, cities.length)]?.coord ?? pick();
    const moving = a % 4 === 0;
    const to = pick();
    const parent = unit(
      `agent-${a}`,
      home,
      moving ? { state: 'moving', path: [home, to], targetCoord: to } : {},
    );
    units.push(parent);
    for (let s = 0; s < size.subagentsPerAgent; s++) {
      units.push(unit(`agent-${a}-sub-${s}`, home, { parentUnitId: parent.id, ephemeral: true }));
    }
  }
  return {
    tiles,
    cities,
    units,
    buildings,
    resources: { gold: 0, science: 0, production: 0 },
    generatedAt: 0,
    restAreas: [],
  };
}

/** A 2D context that accepts every call and does no drawing. */
/** Calls that put pixels on a canvas (what a real GPU/raster pays for). */
const PAINT_CALLS = new Set(['drawImage', 'fill', 'stroke', 'fillRect', 'fillText', 'strokeText']);

/**
 * A 2D context that does nothing. With `counter`, every call that would paint
 * adds one to `counter.calls`, so a test can compare draw work without a GPU.
 */
export function nullContext2D(counter?: { calls: number }): CanvasRenderingContext2D {
  const gradient = { addColorStop() {} };
  const store: Record<string | symbol, unknown> = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (counter && typeof prop === 'string' && PAINT_CALLS.has(prop)) {
        return () => {
          counter.calls++;
        };
      }
      if (prop === 'measureText') return (t: string) => ({ width: t.length * 6 });
      if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      if (prop === 'getLineDash') return () => [];
      if (
        typeof prop === 'string' &&
        /^create(Linear|Radial|Conic)Gradient$|^createPattern$/.test(prop)
      )
        return () => gradient;
      return () => undefined;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}
