import { describe, it, expect } from 'vitest';
import { interpretUnitDrag } from './spatialDirectives.ts';
import type { Unit, Tile, City } from './types.ts';
import type { Axial } from './hex.ts';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeAxial(q = 0, r = 0): Axial {
  return { q, r };
}

function makeCity(id: string, name: string): City {
  return {
    id,
    name,
    coord: makeAxial(0, 0),
    population: 0,
    territory: [],
    districts: [],
    buildings: [],
    isCapital: false,
  };
}

function makeTile(city?: City): Tile {
  return {
    coord: makeAxial(0, 0),
    terrain: 'plains',
    resources: { gold: 0, science: 0, production: 0 },
    city,
    inFog: false,
    revealed: true,
  };
}

function makeUnit(id: string, type: Unit['type'] = 'worker'): Unit {
  return {
    id,
    name: id.toUpperCase(),
    type,
    civ: 'gris',
    coord: makeAxial(0, 0),
    path: [],
    pathIndex: 0,
    pathProgress: 0,
    state: 'idle',
    speed: 1,
    color: '#fff',
    movesLeft: 2,
    maxMoves: 2,
    fatigue: 100,
    maxFatigue: 100,
    isResting: false,
    effectiveSpeed: 1,
  };
}

// ─── interpretUnitDrag ────────────────────────────────────────────────────────

describe('interpretUnitDrag', () => {
  const city = makeCity('repociv', 'repociv');
  const cityTile = makeTile(city);
  const unit = makeUnit('main', 'hero');

  it('plain drag onto a city returns null so the renderer performs a local move with no modal', () => {
    const result = interpretUnitDrag({
      unit,
      fromCoord: makeAxial(0, 0),
      toTile: cityTile,
      shiftHeld: false,
    });

    expect(result).toBeNull();
  });

  it('shift+drag onto a city still creates an explicit run_tests directive', () => {
    const result = interpretUnitDrag({
      unit,
      fromCoord: makeAxial(0, 0),
      toTile: cityTile,
      shiftHeld: true,
    });

    expect(result).not.toBeNull();
    expect(result!.draft.type).toBe('run_tests');
    expect(result!.draft.target).toBe('repociv');
    expect(result!.draft.payload).toMatchObject({
      unit: 'main',
      city: 'repociv',
      mission: 'Ejecutar tests en repociv',
      agentType: 'hero',
    });
  });
});
