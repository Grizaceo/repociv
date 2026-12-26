import { afterEach, describe, it, expect, vi } from 'vitest';
import { updateBreadcrumb } from './hudOverlays.ts';
import type { Renderer } from '../renderer.ts';
import type { City, Unit } from '../types.ts';

// The renderer calls updateBreadcrumb every frame; the bar must only be
// rewritten when what it shows changes.
function fakeBar() {
  const writes = { html: 0, add: 0, remove: 0 };
  const path = {
    set innerHTML(_v: string) {
      writes.html++;
    },
  };
  const icon = { textContent: '' };
  const el = {
    classList: {
      add: () => writes.add++,
      remove: () => writes.remove++,
    },
    querySelector: (sel: string) => (sel === '.bc-path' ? path : icon),
  };
  vi.stubGlobal('document', { getElementById: () => el });
  return { writes, icon };
}

const unit = (over: Partial<Unit> = {}) =>
  ({ id: 'u1', name: 'Ana', type: 'worker', state: 'idle', ...over }) as Unit;
const r = (units: Unit[] = []) => ({ state: { world: { units } } }) as unknown as Renderer;

afterEach(() => vi.unstubAllGlobals());

describe('updateBreadcrumb', () => {
  it('writes once while the same selection stays on screen', () => {
    const { writes, icon } = fakeBar();
    const u = unit();
    for (let i = 0; i < 60; i++) updateBreadcrumb(r([u]), u, null);
    expect(writes.html).toBe(1);
    expect(writes.add).toBe(1);
    expect(icon.textContent).toBe('⚒');
  });

  it('writes again when the selected agent changes state or gains detachments', () => {
    const { writes } = fakeBar();
    const u = unit();
    updateBreadcrumb(r([u]), u, null);
    const working = unit({ state: 'working' });
    updateBreadcrumb(r([working]), working, null);
    const child = unit({ id: 'c', parentUnitId: 'u1', ephemeral: true });
    updateBreadcrumb(r([working, child]), working, null);
    expect(writes.html).toBe(3);
  });

  it('hides once on deselect and shows again on the next selection', () => {
    const { writes } = fakeBar();
    const city = { id: 'c', name: 'repo', isCapital: true, population: 3 } as City;
    updateBreadcrumb(r(), null, city);
    updateBreadcrumb(r(), null, null);
    updateBreadcrumb(r(), null, null);
    expect(writes.remove).toBe(1);
    updateBreadcrumb(r(), null, city);
    expect(writes.html).toBe(2);
  });
});
