import { describe, it, expect } from 'vitest';
import {
  buildFrameIndex,
  inRect,
  shouldDrawOnMap,
  visibleWorldRect,
  MAX_DRAWN_DETACHMENTS,
} from './frameIndex.ts';
import { syntheticWorld } from '../perf/syntheticWorld.ts';
import type { Unit } from '../types.ts';

// The index replaces lookups the frame used to do inside its loops. Each case
// compares it against the original expression, on a world big enough to have
// cities with and without construction, and parents with many detachments.
const world = syntheticWorld({
  radius: 8,
  cities: 12,
  agents: 10,
  subagentsPerAgent: 8,
  buildingsPerCity: 4,
});
// Put some detachments to sleep, out of order, so the "first five awake" rule matters.
world.units.forEach((u, i) => {
  if (u.ephemeral && i % 3 === 0) u.state = 'sleeping';
});
const idx = buildFrameIndex(world);

describe('buildFrameIndex', () => {
  it('finds the same building under construction as the old per-tile find', () => {
    for (const city of world.cities) {
      const old = world.buildings.find((b) => b.cityId === city.id && b.state === 'building');
      expect(idx.activeBuildingByCity.get(city.id)).toBe(old);
      expect(idx.activeBuildingByCity.has(city.id)).toBe(
        world.buildings.some((b) => b.cityId === city.id && b.state === 'building'),
      );
    }
  });

  it('counts detachments like getChildrenOfUnit(...).filter(ephemeral)', () => {
    for (const u of world.units) {
      const old = world.units.filter((c) => c.parentUnitId === u.id && c.ephemeral).length;
      expect(idx.ephemeralChildCount.get(u.id) ?? 0).toBe(old);
    }
  });

  it('draws the same detachments as Renderer._shouldDrawEphemeralOnMap', () => {
    const oldRule = (unit: Unit): boolean => {
      if (!unit.ephemeral || !unit.parentUnitId) return true;
      const siblings = world.units.filter(
        (c) => c.parentUnitId === unit.parentUnitId && c.ephemeral && c.state !== 'sleeping',
      );
      const i = siblings.findIndex((c) => c.id === unit.id);
      return i >= 0 && i < MAX_DRAWN_DETACHMENTS;
    };
    let hidden = 0;
    for (const u of world.units) {
      expect(shouldDrawOnMap(idx, u)).toBe(oldRule(u));
      if (!oldRule(u)) hidden++;
    }
    expect(hidden).toBeGreaterThan(0); // the case is actually exercised
  });
});

describe('visibleWorldRect', () => {
  const cam = { x: 100, y: -40, cx: 800, cy: 450, zoom: 2 };

  it('maps the screen corners back to world space (same transform as the frame)', () => {
    const r = visibleWorldRect(cam, 1600, 900, 0);
    // screen = (world - cam) * zoom + c  →  world = (screen - c) / zoom + cam
    expect(r.minX).toBeCloseTo((0 - 800) / 2 + 100);
    expect(r.maxX).toBeCloseTo((1600 - 800) / 2 + 100);
    expect(r.minY).toBeCloseTo((0 - 450) / 2 - 40);
    expect(r.maxY).toBeCloseTo((900 - 450) / 2 - 40);
  });

  it('grows by the margin and keeps points just outside the screen', () => {
    const r = visibleWorldRect(cam, 1600, 900, 50);
    expect(inRect(r, (0 - 800) / 2 + 100 - 49, -40)).toBe(true);
    expect(inRect(r, (0 - 800) / 2 + 100 - 51, -40)).toBe(false);
  });

  it('never divides by a zero zoom', () => {
    const r = visibleWorldRect({ ...cam, zoom: 0 }, 1600, 900, 0);
    expect(Number.isFinite(r.minX) && Number.isFinite(r.maxX)).toBe(true);
  });
});
