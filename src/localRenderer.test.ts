// The office view: input, transitions and what the frame paints. Drives the
// real renderer on a stub canvas (this repo has no DOM test environment).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isoProject } from './isoLocalRenderer.ts';
import { LocalRenderer, staticLayerKey } from './localRenderer.ts';
import type { LocalRoom, LocalTile, LocalUnit, LocalWorld } from './types.ts';

vi.mock('./officeAtlas.ts', async (original) => ({
  ...(await original<typeof import('./officeAtlas.ts')>()),
  loadOfficeAtlas: async () => false,
}));

type Call = [string, ...unknown[]];
function stubContext(calls: Call[]): CanvasRenderingContext2D {
  const props: Record<string | symbol, unknown> = {};
  return new Proxy(props, {
    get: (_t, name) => {
      if (name === 'measureText') return () => ({ width: 10 });
      if (String(name).startsWith('create')) return () => ({ addColorStop() {} });
      if (name in props) return props[name];
      return (...args: unknown[]) => void calls.push([String(name), ...args]);
    },
    set: (_t, name, value) => ((props[name] = value), true),
  }) as unknown as CanvasRenderingContext2D;
}

const DESK = { x: 6, y: 5 };
function makeWorld(): LocalWorld {
  const grid = Array.from({ length: 10 }, (_, y) =>
    Array.from({ length: 10 }, (_, x) => ({ type: 'floor', x, y }) as unknown as LocalTile),
  );
  const workbench = {
    id: 'wb',
    fileName: 'localRenderer.ts',
    filePath: 'src/localRenderer.ts',
    extension: 'ts',
  };
  grid[DESK.y]![DESK.x] = { type: 'workbench', ...DESK, workbench } as unknown as LocalTile;
  return {
    repoId: 'demo',
    grid,
    rooms: [],
    width: 10,
    height: 10,
    workbenches: [],
    deskAssignments: new Map(),
  };
}
const unit = (over: Partial<LocalUnit> = {}): LocalUnit =>
  ({
    id: 'MAIN',
    name: 'MAIN',
    unitType: 'hero',
    color: '#4a9bd4',
    gridX: 3,
    gridY: 3,
    path: [],
    pathIndex: 0,
    pathProgress: 0,
    state: 'working_on_file',
    effectiveSpeed: 1,
    fatigue: 100,
    maxFatigue: 100,
    ...over,
  }) as unknown as LocalUnit;

let calls: Call[];
let listeners: Map<string, (e: unknown) => void>;
let renderer: LocalRenderer;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'Date'] });
  calls = [];
  listeners = new Map();
  const canvas = () => ({
    width: 0,
    height: 0,
    getContext: () => stubContext(calls),
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
  });
  class Field {}
  vi.stubGlobal('HTMLInputElement', Field);
  vi.stubGlobal('HTMLTextAreaElement', Field);
  vi.stubGlobal('document', { documentElement: {}, createElement: canvas });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('window', {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
  });
  renderer = new LocalRenderer(canvas() as unknown as HTMLCanvasElement);
  renderer.setWorld(makeWorld());
  renderer.setupInput();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Screen position of a grid tile with the current camera. */
function at(x: number, y: number) {
  const cam = renderer.getCam();
  const p = isoProject(x, y);
  return {
    button: 0,
    clientX: (p.px - cam.x) * cam.zoom + cam.cx,
    clientY: (p.py - cam.y) * cam.zoom + cam.cy,
    stopImmediatePropagation() {},
  };
}
const fire = (type: string, e: unknown) => listeners.get(type)!(e);
const key = (k: string) =>
  fire('keydown', { key: k, target: {}, shiftKey: false, preventDefault() {} });
const drewDragLine = () => {
  calls.length = 0;
  renderer.render([unit()]);
  const from = isoProject(3, 3);
  return calls.some((c) => c[0] === 'moveTo' && c[1] === from.px && c[2] === from.py);
};

describe('dragging an agent to a desk', () => {
  let assigned: Array<[string, LocalTile]>;
  beforeEach(() => {
    assigned = [];
    renderer.onDragAssign = (id, tile) => assigned.push([id, tile]);
    renderer.render([unit()]);
  });

  it('assigns on a desk and draws a line from the agent while it lasts', () => {
    fire('mousedown', at(3, 3));
    fire('mousemove', at(5, 5));
    expect(drewDragLine()).toBe(true);
    fire('mouseup', at(DESK.x + 0.5, DESK.y + 0.5));
    expect(assigned.map(([id, tile]) => [id, tile.workbench?.id])).toEqual([['MAIN', 'wb']]);
    expect(drewDragLine()).toBe(false);
  });

  it('does nothing when dropped off a desk', () => {
    fire('mousedown', at(3, 3));
    fire('mouseup', at(1.5, 1.5));
    expect(assigned).toEqual([]);
    expect(drewDragLine()).toBe(false);
  });

  it('is cancelled with Escape, without leaving the office', () => {
    const exit = vi.fn();
    renderer.onRequestExit = exit;
    fire('mousedown', at(3, 3));
    key('Escape');
    expect(drewDragLine()).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    fire('mouseup', at(DESK.x + 0.5, DESK.y + 0.5));
    expect(assigned).toEqual([]);
  });

  it('does not start on an agent that is leaving, nor while painting a zone', () => {
    renderer.render([unit({ despawning: true })]);
    fire('mousedown', at(3, 3));
    expect(drewDragLine()).toBe(false);
    fire('mouseup', at(3, 3));

    renderer.setZonePaintMode('stockpile');
    fire('mousedown', at(3, 3));
    expect(drewDragLine()).toBe(false);
  });
});

describe('entering and leaving the office', () => {
  const alphaAt = (ms: number) => {
    vi.advanceTimersByTime(ms);
    renderer.render([]);
    return renderer.isTransitionComplete();
  };

  it('fades in for 400 ms while the zoom settles at 1', () => {
    renderer.startEnterTransition();
    expect(alphaAt(0)).toBe(false);
    expect(renderer.getCam().zoom).toBeCloseTo(0.8);
    expect(alphaAt(300)).toBe(false);
    expect(renderer.getCam().zoom).toBeCloseTo(0.975);
    expect(alphaAt(100)).toBe(true);
    alphaAt(200);
    expect(renderer.getCam().zoom).toBe(1);
  });

  it('leaves the zoom to the user once the intro ends', () => {
    renderer.startEnterTransition();
    alphaAt(700);
    renderer.getCam().zoom = 2;
    alphaAt(16);
    expect(renderer.getCam().zoom).toBe(2);
  });

  it('fades out for 300 ms and then reports the exit once', () => {
    const exited = vi.fn();
    renderer.onExitLocalView = exited;
    renderer.startExitTransition();
    expect(alphaAt(299)).toBe(false);
    expect(exited).not.toHaveBeenCalled();
    expect(alphaAt(1)).toBe(true);
    alphaAt(16);
    expect(exited).toHaveBeenCalledTimes(1);
  });
});

describe('file labels over the desks', () => {
  const labels = (zoom: number) => {
    renderer.getCam().zoom = zoom;
    calls.length = 0;
    renderer.render([]);
    return calls.filter(([name]) => name === 'fillText').map(([, text]) => text);
  };

  it('appear when zoomed in, shortened to 8 characters', () => {
    expect(labels(0.45)).not.toContain('localRen..');
    expect(labels(1)).toContain('localRen..');
  });

  it('can be pinned from the toggle at any zoom that shows desks', () => {
    renderer.toggleWorkbenchLabels();
    expect(labels(0.45)).toContain('localRen..');
  });
});

describe('cached office drawing', () => {
  const room = (desks: number, highDensity = false) =>
    ({ workbenches: Array(desks).fill({}), highDensity }) as unknown as LocalRoom;
  const keyOf = (rooms: LocalRoom[], repoId = 'a') =>
    staticLayerKey({ ...makeWorld(), repoId, rooms });

  it('is redone when the repo, its desks or its dense rooms change', () => {
    const base = keyOf([room(3)]);
    expect(keyOf([room(3)])).toBe(base);
    expect(keyOf([room(4)])).not.toBe(base);
    expect(keyOf([room(3, true)])).not.toBe(base);
    expect(keyOf([room(3)], 'b')).not.toBe(base);
  });
});
