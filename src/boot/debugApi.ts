// Debug API on window.__repocivDebug (used by e2e and capture scripts)

import type { Renderer } from '../renderer.ts';
import type { GameState } from '../game.ts';
import { tileKey } from '../types.ts';
import { axialToPixel } from '../hex.ts';
import { HEX_SIZE } from '../constants.ts';
import { logger } from '../logger.ts';

// ─── Lazy 3D debug/capture probes ─────────────────────────────────────────────
// The `are*PropsSettled` and river-stats hooks below live in Three.js-importing
// modules. They are debug/test instrumentation invoked only by the headless
// capture/probe scripts (always in WebGL mode), so we load them lazily to keep
// Three.js out of the eager 2D-canonical bundle.
//
// Contract for callers: these probes are POLL-until-ready. The first call kicks
// off the dynamic import and returns the not-ready sentinel synchronously —
// `false` for the settled-probes and `[]` for getRiverStats (NOTE: an empty
// array here means "probes not loaded yet", not "no rivers"; poll until it goes
// non-empty, like the capture harness does via waitForFunction). Once the import
// resolves, every probe reflects real state. On import failure we log, reset the
// promise, and let the next poll retry (mirrors renderer.ts ensureThreeMap).
type ThreeProbes = {
  areMountainPropsSettled: () => boolean;
  areForestPropsSettled: () => boolean;
  areCityPropsSettled: () => boolean;
  areUnitPropsSettled: () => boolean;
  getUnitRoleSources: () => Record<string, string | undefined>;
  areResourcePropsSettled: () => boolean;
  isTerrainScatterSettled: () => boolean;
  areWonderPropsSettled: () => boolean;
  getWonderProps: (typeof import('../three/WonderProps3D.ts'))['wonderPropsDebug'];
  unitWalkDebug: (typeof import('../three/UnitMesh3D.ts'))['unitWalkDebug'];
  computeRiverPaths: (typeof import('../three/Rivers3D.ts'))['computeRiverPaths'];
};
let threeProbes: ThreeProbes | null = null;
let threeProbesPromise: Promise<void> | null = null;
function ensureThreeProbes(): void {
  if (threeProbes || threeProbesPromise) return;
  threeProbesPromise = Promise.all([
    import('../three/MountainProps3D.ts'),
    import('../three/ForestProps3D.ts'),
    import('../three/CityProps3D.ts'),
    import('../three/UnitProps3D.ts'),
    import('../three/ResourceProps3D.ts'),
    import('../three/TerrainScatter3D.ts'),
    import('../three/WonderProps3D.ts'),
    import('../three/Rivers3D.ts'),
    import('../three/UnitMesh3D.ts'),
  ])
    .then(([mountain, forest, city, unit, resource, scatter, wonder, rivers, unitMesh]) => {
      threeProbes = {
        areMountainPropsSettled: mountain.areMountainPropsSettled,
        areForestPropsSettled: forest.areForestPropsSettled,
        areCityPropsSettled: city.areCityPropsSettled,
        areUnitPropsSettled: unit.areUnitPropsSettled,
        getUnitRoleSources: () =>
          Object.fromEntries(unit.UNIT_ROLE_GLB_IDS.map((id) => [id, unit.getUnitRoleSource(id)])),
        areResourcePropsSettled: resource.areResourcePropsSettled,
        isTerrainScatterSettled: scatter.isTerrainScatterSettled,
        areWonderPropsSettled: wonder.areWonderPropsSettled,
        getWonderProps: wonder.wonderPropsDebug,
        unitWalkDebug: unitMesh.unitWalkDebug,
        computeRiverPaths: rivers.computeRiverPaths,
      };
    })
    .catch((err) => {
      // Reset so a later poll can retry instead of being wedged forever, and
      // swallow the rejection (no unhandled-rejection toast for a debug hook).
      logger.warn('[RepoCiv] 3D probe modules failed to load — will retry on next poll', err);
      threeProbesPromise = null;
    });
}

type RepoCivDebugApi = {
  getMacroCityScreenPositions: () => Array<{ cityId: string; x: number; y: number }>;
  openLocalView: (cityId: string) => boolean;
  isTerrainAtlasReady: () => boolean;
  areMountainPropsSettled: () => boolean;
  areForestPropsSettled: () => boolean;
  areCityPropsSettled: () => boolean;
  areUnitPropsSettled: () => boolean;
  getUnitRoleSources: () => Record<string, string | undefined>;
  areResourcePropsSettled: () => boolean;
  isTerrainScatterSettled: () => boolean;
  areWonderPropsSettled: () => boolean;
  getWonderProps: () => Array<Record<string, unknown>> | null;
  getUnitWalkDebug: () => ReturnType<(typeof import('../three/UnitMesh3D.ts'))['unitWalkDebug']>;
  walkUnit: (id: string, q: number, r: number) => boolean;
  getGlobalUnits: () => Array<{
    id: string;
    type: string;
    state: string;
    coord: { q: number; r: number };
    x: number;
    y: number;
  }>;
  getWebGLMetrics: () => { frameTimeAvg: number; frameCount: number; dirtyRatePct: number } | null;
  getCamera: () => { x: number; y: number; zoom: number; yaw: number; pitch: number };
  setPostFxEnabled: (enabled: boolean) => void;
  isPostFxEnabled: () => boolean;
  getShadowDebug: () => {
    shadowMapEnabled: boolean;
    sunCastShadow: boolean;
    sunShadowMapAllocated: boolean;
    casters: number;
    receivers: number;
  } | null;
  getTileStats: () => {
    total: number;
    revealed: number;
    byTerrain: Record<string, number>;
    samplePos: Record<string, { x: number; y: number }>;
    resourceTiers: {
      gold8: number;
      science4: number;
      production3: number;
      crystal: number;
      freeGold8: number;
      freeSci4: number;
      freeProd3: number;
      freeAny: number;
    };
    crystalPos: { x: number; y: number } | null;
    cleanSamplePos: Record<string, { x: number; y: number }>;
  };
  /** River layout probe: path lengths + world-space midpoints (camera targets). */
  getRiverStats: () => Array<{
    tiles: number;
    hasMouth: boolean;
    mid: { x: number; z: number };
    mouth: { x: number; z: number } | null;
  }>;
  queueLocalMission: (filePath: string, fileName: string, unitId?: string) => boolean;
  getLocalUnits: () => Array<{
    id: string;
    gridX: number;
    gridY: number;
    state: string;
    assignedDesk: { x: number; y: number } | null;
    currentWorkbenchId: string | null;
    pathLen: number;
  }>;
};

export function installDebugApi({
  state,
  renderer,
  canvas,
}: {
  state: GameState;
  renderer: Renderer;
  canvas: HTMLCanvasElement;
}): void {
  (
    window as Window & {
      __repocivDebug?: RepoCivDebugApi;
    }
  ).__repocivDebug = {
    getMacroCityScreenPositions: () => {
      const camera = renderer.getCamera();
      const rect = canvas.getBoundingClientRect();
      return state.world.cities
        .filter((city) => !city.isCapital)
        .map((city) => {
          const worldPos = axialToPixel(city.coord, HEX_SIZE);
          return {
            cityId: city.id,
            x: rect.left + (worldPos.x - camera.x) * camera.zoom + rect.width / 2,
            y: rect.top + (worldPos.y - camera.y) * camera.zoom + rect.height / 2,
          };
        });
    },
    isTerrainAtlasReady: () => renderer.isTerrainAtlasReady(),
    // Settled (ready OR failed): capture scripts wait on this so a golden
    // never races the async mountain-glb load.
    areMountainPropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areMountainPropsSettled() ?? false;
    },
    areForestPropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areForestPropsSettled() ?? false;
    },
    areCityPropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areCityPropsSettled() ?? false;
    },
    areUnitPropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areUnitPropsSettled() ?? false;
    },
    getUnitRoleSources: () => {
      ensureThreeProbes();
      return threeProbes?.getUnitRoleSources() ?? {};
    },
    areResourcePropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areResourcePropsSettled() ?? false;
    },
    isTerrainScatterSettled: () => {
      ensureThreeProbes();
      return threeProbes?.isTerrainScatterSettled() ?? false;
    },
    areWonderPropsSettled: () => {
      ensureThreeProbes();
      return threeProbes?.areWonderPropsSettled() ?? false;
    },
    getWonderProps: () => {
      ensureThreeProbes();
      return threeProbes?.getWonderProps() ?? null;
    },
    getUnitWalkDebug: () => {
      ensureThreeProbes();
      return threeProbes?.unitWalkDebug?.() ?? [];
    },
    walkUnit: (id: string, q: number, r: number) => state.walkUnitTo(id, { q, r }),
    getWebGLMetrics: () => renderer.getWebGLMetrics(),
    getCamera: () => renderer.getCamera(),
    setPostFxEnabled: (enabled: boolean) => renderer.setPostFxEnabled(enabled),
    isPostFxEnabled: () => renderer.isPostFxEnabled(),
    getShadowDebug: () => renderer.getShadowDebug(),
    getGlobalUnits: () =>
      state.world.units.map((u) => {
        const p = axialToPixel(u.coord, HEX_SIZE);
        return {
          id: u.id,
          type: u.type,
          state: u.state,
          coord: u.coord,
          x: Math.round(p.x),
          y: Math.round(p.y),
        };
      }),
    getTileStats: () => {
      const byTerrain: Record<string, number> = {};
      const samplePos: Record<string, { x: number; y: number }> = {};
      // "Clean" samples: no city/district plate on the tile, and every
      // neighbor shares the terrain — used by tone-instrumentation probes
      // that need an uncontaminated top-face pixel patch per biome.
      const cleanSamplePos: Record<string, { x: number; y: number }> = {};
      const cleanFallback: Record<string, { x: number; y: number }> = {};
      const dirs: Array<[number, number]> = [
        [1, 0],
        [1, -1],
        [0, -1],
        [-1, 0],
        [-1, 1],
        [0, 1],
      ];
      let revealed = 0;
      const resourceTiers = {
        gold8: 0,
        science4: 0,
        production3: 0,
        crystal: 0,
        freeGold8: 0,
        freeSci4: 0,
        freeProd3: 0,
        freeAny: 0,
      };
      let crystalPos: { x: number; y: number } | null = null;
      for (const t of state.world.tiles.values()) {
        byTerrain[t.terrain] = (byTerrain[t.terrain] ?? 0) + 1;
        if (t.revealed) revealed++;
        if (t.resources.gold >= 8) resourceTiers.gold8++;
        if (t.resources.science >= 4) resourceTiers.science4++;
        if (t.resources.production >= 3) resourceTiers.production3++;
        if (t.resources.gold >= 8 && t.resources.science >= 4) resourceTiers.crystal++;
        if (!t.city && !t.district) {
          if (t.resources.gold >= 8) resourceTiers.freeGold8++;
          if (t.resources.science >= 4) resourceTiers.freeSci4++;
          if (t.resources.production >= 3) resourceTiers.freeProd3++;
          if (t.resources.gold >= 8 || t.resources.science >= 4 || t.resources.production >= 3) {
            resourceTiers.freeAny++;
            if (!crystalPos) {
              const p = axialToPixel(t.coord, HEX_SIZE);
              crystalPos = { x: Math.round(p.x), y: Math.round(p.y) };
            }
          }
        }
        if (!samplePos[t.terrain]) {
          const p = axialToPixel(t.coord, HEX_SIZE);
          samplePos[t.terrain] = { x: Math.round(p.x), y: Math.round(p.y) };
        }
        if (!t.city && !t.district) {
          const p = axialToPixel(t.coord, HEX_SIZE);
          if (!cleanFallback[t.terrain]) {
            cleanFallback[t.terrain] = { x: Math.round(p.x), y: Math.round(p.y) };
          }
          if (!cleanSamplePos[t.terrain]) {
            const allSame = dirs.every((d) => {
              const n = state.world.tiles.get(
                tileKey({ q: t.coord.q + d[0], r: t.coord.r + d[1] }),
              );
              return n !== undefined && n.terrain === t.terrain && !n.city && !n.district;
            });
            if (allSame) {
              cleanSamplePos[t.terrain] = { x: Math.round(p.x), y: Math.round(p.y) };
            }
          }
        }
      }
      for (const terrain of Object.keys(byTerrain)) {
        if (!cleanSamplePos[terrain] && cleanFallback[terrain]) {
          cleanSamplePos[terrain] = cleanFallback[terrain];
        }
      }
      return {
        total: state.world.tiles.size,
        revealed,
        byTerrain,
        samplePos,
        cleanSamplePos,
        resourceTiers,
        crystalPos,
      };
    },
    getRiverStats: () => {
      ensureThreeProbes();
      const paths = threeProbes?.computeRiverPaths(state.world.tiles) ?? [];
      return paths.map((p) => {
        const mid = p.points[Math.floor(p.points.length / 2)]!;
        return {
          tiles: p.points.length,
          hasMouth: p.mouth !== null,
          mid: { x: Math.round(mid.x), z: Math.round(mid.z) },
          mouth: p.mouth ? { x: Math.round(p.mouth.x), z: Math.round(p.mouth.z) } : null,
        };
      });
    },
    openLocalView: (cityId: string) => {
      const city = state.world.cities.find((item) => item.id === cityId && !item.isCapital);
      if (!city) return false;
      window.dispatchEvent(
        new CustomEvent('repociv:open-local-view-request', { detail: { cityId } }),
      );
      return true;
    },
    // Test hook: dispatch a mission to a local-view workbench and report unit
    // state — lets the capture/probe scripts verify units actually walk to
    // their assigned desk without going through the bridge.
    queueLocalMission: (filePath: string, fileName: string, unitId?: string) => {
      const world = state.localWorld;
      if (!world) return false;
      state.queueLocalMission(world.repoId, filePath, fileName, unitId);
      return true;
    },
    getLocalUnits: () =>
      state.getLocalUnits().map((u) => ({
        id: u.id,
        gridX: u.gridX,
        gridY: u.gridY,
        state: u.state,
        assignedDesk: u.assignedDesk ?? null,
        currentWorkbenchId: u.currentWorkbenchId,
        pathLen: u.path.length,
      })),
  };
}
