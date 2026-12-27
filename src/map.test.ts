import { bridgeUrl } from './bridgeEnv.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axialDistance, axialNeighbours, type Axial } from './hex.ts';
import {
  autoCityCoord,
  canRelocateCityTo,
  generateWorld,
  moveCityInWorld,
  relocateCity,
  showMapLoadError,
  type ScannedRepo,
} from './map.ts';
import { placeCity, removeCityFromMap, removeHex, resetMapEditsCache } from './mapEdits.ts';
import { cityKey, resetNationStoreCache } from './nations.ts';
import type { City, District, Terrain, Tile, World } from './types.ts';
import { tileKey } from './types.ts';

describe('showMapLoadError', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders a visible alert instead of failing silently', () => {
    const appended: Array<{ id?: string; textContent?: string; role?: string }> = [];
    const element = {
      id: '',
      textContent: '',
      style: {} as Record<string, string>,
      setAttribute(name: string, value: string) {
        if (name === 'role') this.role = value;
      },
      role: '',
    };
    vi.stubGlobal('document', {
      getElementById: vi.fn(() => null),
      createElement: vi.fn(() => element),
      body: { appendChild: (el: typeof element) => appended.push(el) },
    });

    showMapLoadError('No pude cargar repos reales: boom');

    expect(appended).toHaveLength(1);
    expect(appended[0]!.id).toBe('map-load-error');
    expect(appended[0]!.textContent).toContain('boom');
    expect(appended[0]!.role).toBe('alert');
  });
});

function baseTile(coord: Axial, terrain: Terrain, extra?: Partial<Tile>): Tile {
  return {
    coord,
    terrain,
    resources: { gold: 0, science: 0, production: 0 },
    inFog: false,
    revealed: true,
    ...extra,
  };
}

function minimalWorldWithCity(center: Axial, target: Axial): { world: World; city: City } {
  const city: City = {
    id: 'repo-a',
    name: 'repo-a',
    coord: center,
    repoPath: '/tmp/repo-a',
    population: 1,
    territory: [center],
    districts: [],
    buildings: [],
    isCapital: false,
  };
  const tiles = new Map<string, Tile>();
  tiles.set(tileKey(center), baseTile(center, 'plains', { city }));
  tiles.set(tileKey(target), baseTile(target, 'plains'));

  const world: World = {
    tiles,
    cities: [city],
    units: [],
    buildings: [],
    resources: { gold: 0, science: 0, production: 0 },
    generatedAt: 0,
    restAreas: [],
  };
  return { world, city };
}

describe('canRelocateCityTo', () => {
  it('returns false when target equals current coord', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    expect(canRelocateCityTo(world, city, { q: 0, r: 0 })).toBe(false);
  });

  it('returns false when destination tile is ocean', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    const dest = world.tiles.get(tileKey({ q: 2, r: 0 }))!;
    dest.terrain = 'ocean';
    expect(canRelocateCityTo(world, city, { q: 2, r: 0 })).toBe(false);
  });

  it('returns false when another city occupies the destination', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    const other: City = {
      id: 'repo-b',
      name: 'repo-b',
      coord: { q: 2, r: 0 },
      population: 1,
      territory: [{ q: 2, r: 0 }],
      districts: [],
      buildings: [],
      isCapital: false,
    };
    world.cities.push(other);
    world.tiles.set(tileKey({ q: 2, r: 0 }), baseTile({ q: 2, r: 0 }, 'plains', { city: other }));
    expect(canRelocateCityTo(world, city, { q: 2, r: 0 })).toBe(false);
  });

  it('returns false when destination hex does not exist', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    world.tiles.delete(tileKey({ q: 2, r: 0 }));
    expect(canRelocateCityTo(world, city, { q: 2, r: 0 })).toBe(false);
  });

  it('returns true for a simple plains → plains move', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    expect(canRelocateCityTo(world, city, { q: 2, r: 0 })).toBe(true);
  });

  it('returns false when a foreign unit stands on the destination', () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    world.units.push({
      id: 'u1',
      name: 'u1',
      type: 'scout',
      civ: 'x',
      coord: { q: 2, r: 0 },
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
    });
    expect(canRelocateCityTo(world, city, { q: 2, r: 0 })).toBe(false);
  });
});

describe('moveCityInWorld', () => {
  function cityWithDistricts(): { world: World; city: City } {
    const districts: District[] = [
      { id: 'c-a', name: 'a', type: 'campus', coord: { q: 1, r: 0 } },
      { id: 'c-b', name: 'b', type: 'campus', coord: { q: 2, r: 0 } },
    ];
    const city: City = {
      id: 'c',
      name: 'c',
      coord: { q: 0, r: 0 },
      repoPath: '/w/c',
      population: 1,
      territory: [],
      districts,
      buildings: [],
      isCapital: false,
    };
    const tiles = new Map<string, Tile>();
    for (let q = -3; q <= 6; q++) {
      for (let r = -2; r <= 2; r++) tiles.set(tileKey({ q, r }), baseTile({ q, r }, 'plains'));
    }
    tiles.set('0,0', baseTile({ q: 0, r: 0 }, 'plains', { city }));
    for (const d of districts) {
      tiles.set(tileKey(d.coord), baseTile(d.coord, 'plains', { district: d }));
    }
    const world: World = {
      tiles,
      cities: [city],
      units: [],
      buildings: [],
      resources: { gold: 0, science: 0, production: 0 },
      generatedAt: 0,
      restAreas: [],
    };
    return { world, city };
  }

  it('keeps the old district hexes on the map instead of punching holes', () => {
    const { world, city } = cityWithDistricts();

    expect(moveCityInWorld(world, city, { q: 0, r: 2 })).toBe(true);

    expect(world.tiles.has('1,0')).toBe(true);
    expect(world.tiles.has('2,0')).toBe(true);
    expect(world.tiles.get('1,0')?.district).toBeUndefined();
    expect(world.tiles.get('2,0')?.district).toBeUndefined();
    expect(world.tiles.get('1,2')?.district?.id).toBe('c-a');
    expect(world.tiles.get('2,2')?.district?.id).toBe('c-b');
  });

  it('moves a city onto the hex of one of its own districts without corruption', () => {
    const { world, city } = cityWithDistricts();
    expect(canRelocateCityTo(world, city, { q: 1, r: 0 })).toBe(true);

    expect(moveCityInWorld(world, city, { q: 1, r: 0 })).toBe(true);

    expect(city.coord).toEqual({ q: 1, r: 0 });
    expect(city.districts.map((d) => [d.id, d.coord])).toEqual([
      ['c-a', { q: 2, r: 0 }],
      ['c-b', { q: 3, r: 0 }],
    ]);
    expect(world.tiles.get('2,0')?.district?.id).toBe('c-a');
    expect(world.tiles.get('3,0')?.district?.id).toBe('c-b');
    const origin = world.tiles.get('0,0');
    expect(origin).toBeDefined();
    expect(origin?.city).toBeUndefined();
    expect(origin?.district).toBeUndefined();
  });
});

describe('relocateCity', () => {
  beforeEach(() => {
    const ls: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => ls[k] ?? null,
      setItem: (k: string, v: string) => {
        ls[k] = v;
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false without mutating when target is invalid', async () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    world.tiles.delete(tileKey({ q: 2, r: 0 }));
    const moved = await relocateCity(world, city.id, { q: 2, r: 0 }, city.repoPath ?? null);
    expect(moved).toBeNull();
    expect(city.coord).toEqual({ q: 0, r: 0 });
  });

  it('moves city center, swaps tiles, and updates territory', async () => {
    const center = { q: 0, r: 0 };
    const dest = { q: 2, r: 0 };
    const { world, city } = minimalWorldWithCity(center, dest);

    const moved = await relocateCity(world, city.id, dest, city.repoPath ?? null);
    expect(moved).not.toBeNull();
    expect(city.coord).toEqual(dest);

    expect(world.tiles.get(tileKey(center))?.city).toBeUndefined();
    expect(world.tiles.get(tileKey(dest))?.city?.id).toBe(city.id);
    expect(city.territory.some((t) => t.q === dest.q && t.r === dest.r)).toBe(true);
    // reconnectCities runs inside map.ts; namespace spy does not intercept internal calls.
  });

  it('returns false when source and target are the same', async () => {
    const { world, city } = minimalWorldWithCity({ q: 0, r: 0 }, { q: 2, r: 0 });
    const moved = await relocateCity(world, city.id, { q: 0, r: 0 }, city.repoPath ?? null);
    expect(moved).toBeNull();
  });
});

describe('generateWorld with hexes saved by the editor', () => {
  const NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];

  beforeEach(() => {
    const storage: Record<string, string> = {};
    const localStorageMock = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
    };
    vi.stubGlobal('window', { localStorage: localStorageMock });
    vi.stubGlobal('localStorage', localStorageMock);
    vi.stubGlobal('document', {
      getElementById: vi.fn(() => null),
      createElement: vi.fn(() => ({ id: '', textContent: '', style: {}, setAttribute: vi.fn() })),
      body: { appendChild: vi.fn() },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === bridgeUrl('/api/repos/all-roots')) {
          return {
            ok: true,
            json: async () =>
              NAMES.map((name) => ({
                name,
                path: `/workspace/${name}`,
                population: 20,
                extensions: { ts: 10 },
                gold: 40,
                lastCommitDays: 1,
                isLegacy: false,
                hasGit: true,
              })),
          };
        }
        if (input === '/api/repo-selections') {
          const selectedRepoPaths = NAMES.map((name) => `/workspace/${name}`);
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/workspace',
              roots: [{ path: '/workspace', selectedRepoIds: NAMES, selectedRepoPaths }],
              selectedRepoIds: NAMES,
              selectedRepoPaths,
              hasSelections: true,
            }),
          };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );
    resetMapEditsCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetMapEditsCache();
  });

  const repoCities = (world: World) => world.cities.filter((c) => !c.isCapital);
  const coordOf = (world: World, name: string) => world.cities.find((c) => c.name === name)?.coord;

  it('keeps the other cities on their hex when a removed city gives its hex away', async () => {
    const base = await generateWorld();
    const [first, second, ...rest] = repoCities(base);
    removeCityFromMap(cityKey(first!));
    placeCity({ repoPath: cityKey(second!), repoName: second!.name, coord: first!.coord });

    const world = await generateWorld();

    expect(coordOf(world, first!.name)).toBeUndefined();
    expect(coordOf(world, second!.name)).toEqual(first!.coord);
    for (const city of rest) expect(coordOf(world, city.name)).toEqual(city.coord);
  });

  it('puts two swapped cities back without moving the rest', async () => {
    const base = await generateWorld();
    const [first, second, ...rest] = repoCities(base);
    placeCity({ repoPath: cityKey(first!), repoName: first!.name, coord: second!.coord });
    placeCity({ repoPath: cityKey(second!), repoName: second!.name, coord: first!.coord });

    const world = await generateWorld();

    expect(coordOf(world, first!.name)).toEqual(second!.coord);
    expect(coordOf(world, second!.name)).toEqual(first!.coord);
    for (const city of rest) expect(coordOf(world, city.name)).toEqual(city.coord);
  });
});

describe('generateWorld', () => {
  beforeEach(() => {
    const storage: Record<string, string> = {};
    const localStorageMock = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
    };
    vi.stubGlobal('window', { localStorage: localStorageMock });
    vi.stubGlobal('localStorage', localStorageMock);
    vi.stubGlobal('document', {
      getElementById: vi.fn(() => null),
      createElement: vi.fn(() => ({
        id: '',
        textContent: '',
        style: {},
        setAttribute: vi.fn(),
      })),
      body: { appendChild: vi.fn() },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('prefers shared backend selection (state.json) over the client-side cache', async () => {
    // Stale cache: this browser once selected repo-a only.
    window.localStorage.setItem(
      'repociv:selected-repos:v1',
      JSON.stringify({
        version: 1,
        selectedRepoPaths: ['/workspace/repo-a'],
        filters: { owners: [], topics: [], languages: [] },
      }),
    );

    const fetchMock = vi.fn(async (input: string) => {
      if (input === bridgeUrl('/api/repos/all-roots')) {
        return {
          ok: true,
          json: async () => [
            {
              name: 'repo-a',
              path: '/workspace/repo-a',
              population: 20,
              extensions: { ts: 10 },
              gold: 40,
              lastCommitDays: 1,
              isLegacy: false,
              hasGit: true,
            },
            {
              name: 'repo-b',
              path: '/workspace/repo-b',
              population: 12,
              extensions: { py: 6 },
              gold: 30,
              lastCommitDays: 2,
              isLegacy: false,
              hasGit: true,
            },
            {
              name: 'repo-shared',
              path: '/workspace/repo-shared',
              population: 50,
              extensions: { rs: 5 },
              gold: 90,
              lastCommitDays: 1,
              isLegacy: false,
              hasGit: true,
            },
          ],
        };
      }
      if (input === '/api/repo-selections') {
        return {
          ok: true,
          json: async () => ({
            activeRoot: '/workspace',
            roots: [
              {
                path: '/workspace',
                selectedRepoIds: ['repo-b'],
                selectedRepoPaths: ['/workspace/repo-b'],
              },
            ],
            selectedRepoIds: ['repo-b'],
            selectedRepoPaths: ['/workspace/repo-b'],
            hasSelections: true,
          }),
        };
      }
      if (
        input.startsWith('/api/files/') ||
        input.startsWith('/api/skill-health/') ||
        input.startsWith('/api/session-tint/')
      ) {
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const world = await generateWorld();

    // state.json wins: repo-b renders even though the cache said repo-a.
    expect(fetchMock).toHaveBeenCalledWith('/api/repo-selections');
    expect(fetchMock).not.toHaveBeenCalledWith('/api/repos/selected');
    expect(world.cities.some((city) => city.id === 'repo-b')).toBe(true);
    expect(world.cities.some((city) => city.id === 'repo-a')).toBe(false);
    expect(world.cities.some((city) => city.id === 'repo-shared')).toBe(false);
    // The cache is re-mirrored from the shared selection.
    const mirrored = JSON.parse(
      window.localStorage.getItem('repociv:selected-repos:v1') ?? '{}',
    ) as { selectedRepoPaths?: string[] };
    expect(mirrored.selectedRepoPaths).toEqual(['/workspace/repo-b']);
  });

  it('falls back to the client-side cache when the shared selection is empty', async () => {
    window.localStorage.setItem(
      'repociv:selected-repos:v1',
      JSON.stringify({
        version: 1,
        selectedRepoPaths: ['/workspace/repo-a', '/workspace/repo-b'],
        filters: { owners: [], topics: [], languages: [] },
      }),
    );

    const fetchMock = vi.fn(async (input: string) => {
      if (input === bridgeUrl('/api/repos/all-roots')) {
        return {
          ok: true,
          json: async () => [
            {
              name: 'repo-a',
              path: '/workspace/repo-a',
              population: 20,
              extensions: { ts: 10 },
              gold: 40,
              lastCommitDays: 1,
              isLegacy: false,
              hasGit: true,
            },
            {
              name: 'repo-b',
              path: '/workspace/repo-b',
              population: 12,
              extensions: { py: 6 },
              gold: 30,
              lastCommitDays: 2,
              isLegacy: false,
              hasGit: true,
            },
            {
              name: 'repo-shared',
              path: '/workspace/repo-shared',
              population: 50,
              extensions: { rs: 5 },
              gold: 90,
              lastCommitDays: 1,
              isLegacy: false,
              hasGit: true,
            },
          ],
        };
      }
      if (input === '/api/repo-selections') {
        return {
          ok: true,
          json: async () => ({
            activeRoot: '/workspace',
            roots: [],
            selectedRepoIds: [],
            selectedRepoPaths: [],
            hasSelections: false,
          }),
        };
      }
      if (
        input.startsWith('/api/files/') ||
        input.startsWith('/api/skill-health/') ||
        input.startsWith('/api/session-tint/')
      ) {
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const world = await generateWorld();

    expect(fetchMock).toHaveBeenCalledWith('/api/repo-selections');
    expect(fetchMock).not.toHaveBeenCalledWith('/api/repos/selected');
    expect(world.cities.some((city) => city.id === 'repo-a')).toBe(true);
    expect(world.cities.some((city) => city.id === 'repo-b')).toBe(true);
    expect(world.cities.some((city) => city.id === 'repo-shared')).toBe(false);
  });

  it('derives city production from backend tokens (kTokens)', async () => {
    const scanned = [
      {
        name: 'repo-tokens',
        path: '/workspace/repo-tokens',
        population: 20,
        extensions: { ts: 10 },
        gold: 0,
        tokens: 45_000,
        lastCommitDays: 1,
        isLegacy: false,
        hasGit: true,
      },
      {
        name: 'repo-idle',
        path: '/workspace/repo-idle',
        population: 12,
        extensions: { py: 6 },
        gold: 0,
        lastCommitDays: 2,
        isLegacy: false,
        hasGit: true,
      },
    ];
    const fetchMock = vi.fn(async (input: string) => {
      if (input === bridgeUrl('/api/repos/all-roots') || input === '/api/repos/selected') {
        return { ok: true, json: async () => scanned };
      }
      if (input === '/api/repo-selections') {
        return {
          ok: true,
          json: async () => ({
            activeRoot: '/workspace',
            roots: [],
            selectedRepoIds: [],
            selectedRepoPaths: [],
            hasSelections: false,
          }),
        };
      }
      if (
        input.startsWith('/api/files/') ||
        input.startsWith('/api/skill-health/') ||
        input.startsWith('/api/session-tint/')
      ) {
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const world = await generateWorld();

    const tileFor = (id: string) => [...world.tiles.values()].find((t) => t.city?.id === id);
    expect(tileFor('repo-tokens')?.resources.production).toBe(45);
    expect(tileFor('repo-idle')?.resources.production).toBe(0);
  });

  it('modula el bioma del lenguaje segun actividad (lastCommitDays)', async () => {
    const repo = (name: string, days: number) => ({
      name,
      path: `/workspace/${name}`,
      population: 20,
      extensions: { py: 10 }, // forest por lenguaje
      gold: 0,
      lastCommitDays: days,
      isLegacy: false,
      hasGit: true,
    });
    const scanned = [
      repo('repo-fresh', 5),
      repo('repo-cold', 60),
      repo('repo-dead', 400),
      repo('repo-nogit', -1),
    ];
    const fetchMock = vi.fn(async (input: string) => {
      if (input === bridgeUrl('/api/repos/all-roots') || input === '/api/repos/selected') {
        return { ok: true, json: async () => scanned };
      }
      if (input === '/api/repo-selections') {
        return {
          ok: true,
          json: async () => ({
            activeRoot: '/workspace',
            roots: [],
            selectedRepoIds: [],
            selectedRepoPaths: [],
            hasSelections: false,
          }),
        };
      }
      if (
        input.startsWith('/api/files/') ||
        input.startsWith('/api/skill-health/') ||
        input.startsWith('/api/session-tint/')
      ) {
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const world = await generateWorld();

    const terrainOf = (id: string) =>
      [...world.tiles.values()].find((t) => t.city?.id === id)?.terrain;
    expect(terrainOf('repo-fresh')).toBe('forest'); // ≤30: bioma base
    expect(terrainOf('repo-cold')).toBe('plains'); // 31–180: un paso más frío
    expect(terrainOf('repo-dead')).toBe('ice'); // >180: helado
    expect(terrainOf('repo-nogit')).toBe('forest'); // sin git: sin señal, base
  });

  it('matches backend-selected absolute repo paths against encoded repo ids', async () => {
    window.localStorage.setItem(
      'repociv:selected-repos:v1',
      JSON.stringify({
        version: 1,
        selectedRepoPaths: ['/workspace/repo-a'],
        filters: { owners: [], topics: [], languages: [] },
      }),
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === bridgeUrl('/api/repos/all-roots')) {
          return {
            ok: true,
            json: async () => [
              {
                name: 'repo-a',
                path: 'repo:encoded-a',
                repoPath: '/workspace/repo-a',
                population: 20,
                extensions: { ts: 10 },
                gold: 40,
                lastCommitDays: 1,
                isLegacy: false,
                hasGit: true,
              },
              {
                name: 'repo-b',
                path: 'repo:encoded-b',
                repoPath: '/workspace/repo-b',
                population: 12,
                extensions: { py: 6 },
                gold: 30,
                lastCommitDays: 2,
                isLegacy: false,
                hasGit: true,
              },
            ],
          };
        }
        if (input === '/api/repo-selections') {
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/workspace',
              roots: [],
              selectedRepoIds: [],
              selectedRepoPaths: [],
              hasSelections: false,
            }),
          };
        }
        if (
          input.startsWith('/api/files/') ||
          input.startsWith('/api/skill-health/') ||
          input.startsWith('/api/session-tint/')
        ) {
          return { ok: false, json: async () => ({}) };
        }
        throw new Error(`unexpected fetch ${input}`);
      }),
    );

    const world = await generateWorld();

    expect(world.cities.some((city) => city.id === 'repo-a')).toBe(true);
    expect(world.cities.some((city) => city.id === 'repo-b')).toBe(false);
    const cityA = world.cities.find((city) => city.id === 'repo-a');
    // Prefer absolute repoPath over encoded id (repo:...) so chat/execute
    // validate against selected filesystem paths.
    expect(cityA?.repoPath).toBe('/workspace/repo-a');
  });

  it('skips manual-layout repos missing from the workspace scan (no /api/files 404)', async () => {
    window.localStorage.setItem(
      'repociv:manual-layout:v1',
      JSON.stringify({
        version: 1,
        entries: [
          {
            repoPath: 'mcp-servers',
            repoName: 'mcp-servers',
            coord: { q: 4, r: -2 },
            addedAt: 1,
            source: 'manual',
          },
        ],
      }),
    );

    const fetchMock = vi.fn(async (input: string) => {
      if (input === bridgeUrl('/api/repos/all-roots')) {
        return {
          ok: true,
          json: async () => [
            {
              name: 'repociv',
              path: 'repo:encoded-repociv',
              repoPath: '/workspace/repociv',
              population: 20,
              extensions: { ts: 10 },
              gold: 40,
              lastCommitDays: 1,
              isLegacy: false,
              hasGit: true,
            },
          ],
        };
      }
      if (input === '/api/repo-selections') {
        return {
          ok: true,
          json: async () => ({
            activeRoot: '/workspace',
            roots: [],
            selectedRepoIds: [],
            selectedRepoPaths: [],
            hasSelections: false,
          }),
        };
      }
      if (input === '/api/repos/selected') {
        return { ok: true, json: async () => [] };
      }
      if (input.startsWith('/api/files/')) {
        return { ok: true, json: async () => ({ files: [] }) };
      }
      if (input.startsWith('/api/skill-health/') || input.startsWith('/api/session-tint/')) {
        return { ok: false, json: async () => ({}) };
      }
      throw new Error(`unexpected fetch ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const world = await generateWorld();

    expect(world.cities.some((city) => city.id === 'mcp-servers')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalledWith('/api/files/mcp-servers');
  });

  it('keeps the position of an old manual entry stored with an absolute path', async () => {
    resetMapEditsCache();
    // Legacy entry: keyed by the absolute path, not by the stable repo id.
    window.localStorage.setItem(
      'repociv:manual-layout:v1',
      JSON.stringify({
        version: 1,
        entries: [
          {
            repoPath: '/w/repo-a',
            repoName: 'repo-a',
            coord: { q: 4, r: -2 },
            addedAt: 1,
            source: 'manual',
          },
        ],
      }),
    );

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === bridgeUrl('/api/repos/all-roots')) {
          return {
            ok: true,
            json: async () => [
              {
                name: 'repo-a',
                path: 'repo:enc-a',
                repoPath: '/w/repo-a',
                population: 12,
                extensions: { ts: 4 },
                gold: 30,
                lastCommitDays: 1,
                isLegacy: false,
                hasGit: true,
              },
            ],
          };
        }
        if (input === '/api/repo-selections') {
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/w',
              roots: [],
              selectedRepoIds: [],
              selectedRepoPaths: [],
              hasSelections: false,
            }),
          };
        }
        if (input === '/api/repos/selected') {
          return { ok: true, json: async () => [] };
        }
        if (input.startsWith('/api/files/')) {
          return { ok: true, json: async () => ({ files: [] }) };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );

    const world = await generateWorld();

    expect(world.cities.find((city) => city.name === 'repo-a')?.coord).toEqual({ q: 4, r: -2 });
  });

  it('gives the manual coordinate only to the repo with the exact key when two share a name', async () => {
    resetMapEditsCache();
    window.localStorage.setItem(
      'repociv:manual-layout:v1',
      JSON.stringify({
        version: 1,
        entries: [
          {
            repoPath: 'repo:enc-b',
            repoFsPath: '/b/api',
            repoName: 'api',
            coord: { q: 4, r: -2 },
            addedAt: 1,
            source: 'manual',
          },
        ],
      }),
    );

    const api = (path: string, repoPath: string) => ({
      name: 'api',
      path,
      repoPath,
      population: 12,
      extensions: { ts: 4 },
      gold: 30,
      lastCommitDays: 1,
      isLegacy: false,
      hasGit: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        // /api/repos stays down on purpose: findRepoOnDisk matches by name and
        // would collapse both `api` repos onto the first one (out of scope).
        if (input === bridgeUrl('/api/repos/all-roots')) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
        if (input === '/api/repo-selections') {
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/w',
              roots: [],
              selectedRepoIds: [],
              selectedRepoPaths: [],
              hasSelections: false,
            }),
          };
        }
        if (input === '/api/repos/selected') {
          return {
            ok: true,
            json: async () => [api('repo:enc-a', '/a/api'), api('repo:enc-b', '/b/api')],
          };
        }
        if (input.startsWith('/api/files/')) {
          return { ok: true, json: async () => ({ files: [] }) };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );

    const world = await generateWorld();

    expect(world.cities.find((city) => city.repoPath === '/b/api')?.coord).toEqual({ q: 4, r: -2 });
    expect(world.cities.find((city) => city.repoPath === '/a/api')?.coord).not.toEqual({
      q: 4,
      r: -2,
    });
  });

  it('leaves free the hex the user moved a city to', async () => {
    resetMapEditsCache();
    const repo = (name: string, path: string, repoPath: string, population: number) => ({
      name,
      path,
      repoPath,
      population,
      extensions: { ts: 4 },
      gold: 30,
      lastCommitDays: 1,
      isLegacy: false,
      hasGit: true,
    });
    const repoA = repo('repo-a', 'repo:enc-a', '/w/repo-a', 20);
    const repoB = repo('repo-b', 'repo:enc-b', '/w/repo-b', 12);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === bridgeUrl('/api/repos/all-roots')) {
          return { ok: true, json: async () => [repoA, repoB] };
        }
        if (input === '/api/repo-selections') {
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/w',
              roots: [],
              selectedRepoIds: [],
              selectedRepoPaths: [],
              hasSelections: false,
            }),
          };
        }
        if (input === '/api/repos/selected') {
          return { ok: true, json: async () => [repoA, repoB] };
        }
        if (input.startsWith('/api/files/')) {
          return { ok: true, json: async () => ({ files: [] }) };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );

    const first = await generateWorld();
    const bCoord = first.cities.find((city) => city.name === 'repo-b')!.coord;

    // The user drags repo-a onto the hex the automatic layout gives repo-b.
    placeCity({ repoPath: '/w/repo-a', repoName: 'repo-a', coord: bCoord });
    resetMapEditsCache();

    const world = await generateWorld();

    expect(world.cities.find((city) => city.name === 'repo-a')?.coord).toEqual(bCoord);
    expect(world.cities.find((city) => city.name === 'repo-b')?.coord).not.toEqual(bCoord);
  });

  it('a city moved back to its own hex keeps it and does not shift the rest', async () => {
    resetMapEditsCache();
    const names = ['repo-a', 'repo-b', 'repo-c', 'repo-d', 'repo-e', 'repo-f'];
    const repos = names.map((name, i) => ({
      name,
      path: `repo:enc-${name}`,
      repoPath: `/w/${name}`,
      population: 30 - i,
      extensions: { ts: 4 },
      gold: 30,
      lastCommitDays: 1,
      isLegacy: false,
      hasGit: true,
    }));
    // Four subdirectories per city, three files each: every city has districts,
    // so a forced move has to shift them too.
    const files = Array.from({ length: 4 }, (_, d) =>
      Array.from({ length: 3 }, (_, f) => `d${d}/f${f + 1}.ts`),
    ).flat();

    const stubMapFetch = () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          if (input === bridgeUrl('/api/repos/all-roots')) return { ok: true, json: async () => repos };
          if (input === '/api/repo-selections') {
            return {
              ok: true,
              json: async () => ({
                activeRoot: '/w',
                roots: [],
                selectedRepoIds: [],
                selectedRepoPaths: [],
                hasSelections: false,
              }),
            };
          }
          if (input === '/api/repos/selected') return { ok: true, json: async () => repos };
          if (input.startsWith('/api/files/')) return { ok: true, json: async () => ({ files }) };
          return { ok: false, json: async () => ({}) };
        }),
      );
    };

    stubMapFetch();
    const first = await generateWorld();
    const before = new Map(first.cities.map((city) => [city.name, { ...city.coord }]));
    const aCoord = before.get('repo-a')!;

    // The user moved repo-a away and back: the saved entry equals its generated
    // hex, so the automatic layout must not treat it as taken by someone else.
    placeCity({ repoPath: '/w/repo-a', repoName: 'repo-a', coord: aCoord });
    resetMapEditsCache();

    const world = await generateWorld();

    expect(world.cities).toHaveLength(first.cities.length);
    for (const city of world.cities) {
      expect(city.coord).toEqual(before.get(city.name));
    }
  });

  it('does not put an erased hex back into a territory on reload', async () => {
    resetMapEditsCache();
    const repo = {
      name: 'repo-a',
      path: 'repo:enc-a',
      repoPath: '/w/repo-a',
      population: 20,
      extensions: { ts: 4 },
      gold: 30,
      lastCommitDays: 1,
      isLegacy: false,
      hasGit: true,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === bridgeUrl('/api/repos/all-roots')) return { ok: true, json: async () => [repo] };
        if (input === '/api/repo-selections') {
          return {
            ok: true,
            json: async () => ({
              activeRoot: '/w',
              roots: [],
              selectedRepoIds: [],
              selectedRepoPaths: [],
              hasSelections: false,
            }),
          };
        }
        if (input === '/api/repos/selected') return { ok: true, json: async () => [repo] };
        if (input.startsWith('/api/files/')) return { ok: true, json: async () => ({ files: [] }) };
        return { ok: false, json: async () => ({}) };
      }),
    );

    const first = await generateWorld();
    const city = first.cities.find((c) => c.name === 'repo-a')!;
    // A neighbour that is not a city hex (no /api/files, so no districts).
    const target = axialNeighbours(city.coord).find((c) => !first.tiles.get(tileKey(c))?.city)!;
    removeHex(target);
    resetMapEditsCache();

    const world = await generateWorld();

    expect(world.tiles.has(tileKey(target))).toBe(false);
    expect(
      world.cities.some((c) => c.territory.some((t) => t.q === target.q && t.r === target.r)),
    ).toBe(false);
  });
});

describe('autoCityCoord', () => {
  function stubStorage(): void {
    const storage: Record<string, string> = {};
    const localStorageMock = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
    };
    vi.stubGlobal('window', { localStorage: localStorageMock });
    vi.stubGlobal('localStorage', localStorageMock);
  }

  function scannedRepo(name: string): ScannedRepo {
    return {
      name,
      path: `repo:${name}`,
      repoPath: `/workspace/${name}`,
      population: 1,
      extensions: {},
      gold: 0,
      lastCommitDays: 0,
      isLegacy: false,
      hasGit: true,
    };
  }

  function mapCity(id: string, coord: Axial, isCapital = false): City {
    return {
      id,
      name: id,
      coord,
      repoPath: `/workspace/${id}`,
      population: 1,
      territory: [coord],
      districts: [],
      buildings: [],
      isCapital,
    };
  }

  function discTiles(tiles: Map<string, Tile>, center: Axial, radius: number): void {
    for (let q = center.q - radius; q <= center.q + radius; q++) {
      for (let r = center.r - radius; r <= center.r + radius; r++) {
        const coord = { q, r };
        if (axialDistance(coord, center) <= radius) {
          tiles.set(tileKey(coord), baseTile(coord, 'plains'));
        }
      }
    }
  }

  function worldOf(tiles: Map<string, Tile>, cities: City[]): World {
    const world: World = {
      tiles,
      cities,
      units: [],
      buildings: [],
      resources: { gold: 0, science: 0, production: 0 },
      generatedAt: 0,
      restAreas: [],
    };
    for (const city of cities) {
      tiles.set(tileKey(city.coord), baseTile(city.coord, 'plains', { city }));
    }
    return world;
  }

  beforeEach(() => {
    stubStorage();
    resetNationStoreCache();
  });

  afterEach(() => {
    resetNationStoreCache();
    vi.unstubAllGlobals();
  });

  it('without a nation picks the closest free ring around the capital', () => {
    const capital = mapCity('capital', { q: 0, r: 0 }, true);
    const tiles = new Map<string, Tile>();
    discTiles(tiles, capital.coord, 5);
    const world = worldOf(tiles, [capital]);

    const coord = autoCityCoord(world, scannedRepo('offmap'));

    expect(coord).not.toBeNull();
    // The smallest ring: exactly MIN_CITY_DISTANCE from the capital and at
    // least that far from every other city.
    expect(axialDistance(coord!, capital.coord)).toBe(3);
    for (const city of world.cities) {
      expect(axialDistance(coord!, city.coord)).toBeGreaterThanOrEqual(3);
    }
    const tile = world.tiles.get(tileKey(coord!));
    expect(tile).toBeDefined();
    expect(tile!.terrain).not.toBe('ocean');
    expect(tile!.city).toBeUndefined();
  });

  it('prefers the assigned nation cities over the capital', () => {
    const capital = mapCity('capital', { q: 0, r: 0 }, true);
    const far = mapCity('faraway', { q: 20, r: 0 });
    const tiles = new Map<string, Tile>();
    discTiles(tiles, capital.coord, 5);
    discTiles(tiles, far.coord, 5);
    const world = worldOf(tiles, [capital, far]);
    const repo = scannedRepo('offmap');
    window.localStorage.setItem(
      'repociv:nations:v1',
      JSON.stringify({
        version: 1,
        nations: [{ id: 'n1', name: 'Nación X', color: '#4a70b8', createdAt: 0 }],
        assignments: {
          [repo.repoPath!]: 'n1',
          [cityKey(far)]: 'n1',
        },
      }),
    );
    resetNationStoreCache();

    const coord = autoCityCoord(world, repo);

    expect(coord).not.toBeNull();
    expect(axialDistance(coord!, far.coord)).toBeLessThan(axialDistance(coord!, capital.coord));
    for (const city of world.cities) {
      expect(axialDistance(coord!, city.coord)).toBeGreaterThanOrEqual(3);
    }
  });

  it('returns null when no free hex exists', () => {
    const capital = mapCity('capital', { q: 0, r: 0 }, true);
    const tiles = new Map<string, Tile>();
    for (let q = -12; q <= 12; q++) {
      for (let r = -12; r <= 12; r++) {
        const coord = { q, r };
        if (axialDistance(coord, capital.coord) <= 12) {
          tiles.set(tileKey(coord), baseTile(coord, 'ocean'));
        }
      }
    }
    const world = worldOf(tiles, [capital]);

    expect(autoCityCoord(world, scannedRepo('offmap'))).toBeNull();
  });
});
