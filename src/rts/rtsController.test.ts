import { describe, expect, it, vi } from 'vitest';
import { ControlGroups } from './controlGroups.ts';
import { MultiSelection } from './selection.ts';
import { AlertQueue } from './alertQueue.ts';
import {
  RtsController,
  centroid,
  slotFromEvent,
  type RtsDeps,
  type RtsKeyEvent,
} from './rtsController.ts';
import type { Unit } from '../types.ts';
import type { CommandDraft, CommandResponse } from '../commandSchema.ts';

function unit(id: string, q = 0, r = 0, over: Partial<Unit> = {}): Unit {
  return {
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
    fatigue: 100,
    maxFatigue: 100,
    isResting: false,
    effectiveSpeed: 1,
    cityId: 'repo',
    ...over,
  };
}

function setup(units: Unit[]) {
  const map = new Map(units.map((u) => [u.id, u]));
  let primary: string | null = null;
  let now = 10_000;
  const deps = {
    getUnit: (id: string) => map.get(id),
    selectedUnitId: () => primary,
    selectPrimary: vi.fn((u: Unit) => {
      primary = u.id;
    }),
    focus: vi.fn(),
    flash: vi.fn(),
    log: vi.fn(),
    isMacroView: () => true,
    cityOf: () => ({ id: 'repo', name: 'Repo', repoPath: '/w/repo' }),
    setUnitState: vi.fn(),
    now: () => now,
  } satisfies RtsDeps;
  const alerts = new AlertQueue(() => now);
  const rts = new RtsController(new ControlGroups(), new MultiSelection(), alerts, deps);
  return {
    rts,
    deps,
    alerts,
    map,
    setPrimary: (id: string | null) => (primary = id),
    tick: (ms: number) => (now += ms),
  };
}

function key(over: Partial<RtsKeyEvent>): RtsKeyEvent {
  return {
    key: '',
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    ...over,
  };
}

describe('key parsing', () => {
  it('reads the slot from the physical key so Shift symbols still map', () => {
    expect(slotFromEvent({ key: '!', code: 'Digit1' })).toBe(1);
    expect(slotFromEvent({ key: '9', code: 'Numpad9' })).toBe(9);
    expect(slotFromEvent({ key: '5' })).toBe(5);
    expect(slotFromEvent({ key: '0', code: 'Digit0' })).toBeNull();
  });

  it('centroid rounds to the nearest hex', () => {
    expect(
      centroid([
        { q: 0, r: 0 },
        { q: 2, r: 0 },
      ]),
    ).toEqual({ q: 1, r: 0 });
    expect(centroid([])).toBeNull();
  });
});

describe('RTS keys', () => {
  it('Alt+Shift+digit assigns the selection; Alt+digit selects it back', () => {
    const { rts, setPrimary, deps } = setup([unit('a'), unit('b'), unit('c')]);
    rts.selection.set(['a', 'b']);
    expect(rts.handleKey(key({ key: '@', code: 'Digit2', altKey: true, shiftKey: true }))).toBe(
      true,
    );
    expect(rts.groups.get(2)).toEqual(['a', 'b']);
    rts.selection.clear();
    setPrimary(null);
    expect(rts.handleKey(key({ key: '2', code: 'Digit2', altKey: true }))).toBe(true);
    expect(rts.selection.get()).toEqual(['a', 'b']);
    expect(deps.selectPrimary).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('assigning with nothing in hand uses the primary, or warns', () => {
    const { rts, setPrimary, deps } = setup([unit('a')]);
    rts.handleKey(key({ code: 'Digit1', key: '!', altKey: true, shiftKey: true }));
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('no hay agentes'), 'warn');
    setPrimary('a');
    rts.assignGroup(1);
    expect(rts.groups.get(1)).toEqual(['a']);
  });

  it('Shift+digit also selects (fallback where the browser owns Alt+digit)', () => {
    const { rts } = setup([unit('a')]);
    rts.groups.assign(4, ['a']);
    expect(rts.handleKey(key({ key: '$', code: 'Digit4', shiftKey: true }))).toBe(true);
    expect(rts.selection.get()).toEqual(['a']);
  });

  it('a double tap centers the camera on the group, a single tap does not', () => {
    const { rts, deps, tick } = setup([unit('a', 0, 0), unit('b', 2, 0)]);
    rts.groups.assign(3, ['a', 'b']);
    expect(rts.selectGroup(3)).toMatchObject({ centered: false, count: 2 });
    tick(200);
    expect(rts.selectGroup(3)).toMatchObject({ centered: true });
    expect(deps.focus).toHaveBeenCalledWith({ q: 1, r: 0 });
    tick(1000);
    expect(rts.selectGroup(3)).toMatchObject({ centered: false });
  });

  it('keeps the current primary when it belongs to the group', () => {
    const { rts, deps, setPrimary } = setup([unit('a'), unit('b')]);
    rts.groups.assign(1, ['a', 'b']);
    setPrimary('b');
    rts.selectGroup(1);
    expect(deps.selectPrimary).not.toHaveBeenCalled();
  });

  it('despawned members are skipped and an empty group says so', () => {
    const { rts, map, deps } = setup([unit('a')]);
    rts.groups.assign(6, ['a', 'ghost']);
    expect(rts.selectGroup(6)).toMatchObject({ count: 1 });
    map.delete('a');
    expect(rts.selectGroup(6)).toMatchObject({ count: 0 });
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('vacío'), 'info');
  });

  it('ignores Ctrl/Meta, bare digits and key repeat', () => {
    const { rts } = setup([unit('a')]);
    expect(rts.handleKey(key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true }))).toBe(
      false,
    );
    expect(rts.handleKey(key({ key: '1', code: 'Digit1' }))).toBe(false);
    rts.selection.set(['a']);
    expect(
      rts.handleKey(key({ key: '1', code: 'Digit1', altKey: true, shiftKey: true, repeat: true })),
    ).toBe(true);
    expect(rts.groups.usedSlots()).toEqual([]);
  });
});

describe('L: jump to the newest alert', () => {
  it('jumps newest first, selects the agent and records attention', () => {
    const { rts, deps, alerts, tick } = setup([unit('MAIN', 3, 3)]);
    const older = alerts.push({
      key: 'k1',
      severity: 'warn',
      eventType: 'building_failed',
      title: 't',
      detail: '',
      coord: { q: 1, r: 1 },
      unitId: null,
    });
    tick(500);
    alerts.push({
      key: 'k2',
      severity: 'critical',
      eventType: 'waiting_approval',
      title: 't',
      detail: '',
      coord: { q: 3, r: 3 },
      unitId: 'MAIN',
    });
    tick(1500);
    expect(rts.handleKey(key({ key: 'l', code: 'KeyL' }))).toBe(true);
    expect(deps.focus).toHaveBeenLastCalledWith({ q: 3, r: 3 });
    expect(deps.selectPrimary).toHaveBeenCalledWith(expect.objectContaining({ id: 'MAIN' }));
    rts.handleKey(key({ key: 'l', code: 'KeyL' }));
    expect(deps.focus).toHaveBeenLastCalledWith(older.coord);
    expect(alerts.attentionStats()).toMatchObject({ n: 2, medianMs: 1500 });
    expect(rts.jumpToLatestAlert()).toEqual({ kind: 'jump-alert', alert: null });
  });

  it('Shift+L and Alt+L are left alone', () => {
    const { rts } = setup([]);
    expect(rts.handleKey(key({ key: 'L', code: 'KeyL', shiftKey: true }))).toBe(false);
    expect(rts.handleKey(key({ key: 'l', code: 'KeyL', altKey: true }))).toBe(false);
  });

  it('does not move the macro camera from the local view', () => {
    const { rts, deps, alerts } = setup([unit('MAIN')]);
    (deps as { isMacroView: () => boolean }).isMacroView = () => false;
    alerts.push({
      key: 'k',
      severity: 'info',
      eventType: 'mission_complete',
      title: '',
      detail: '',
      coord: { q: 1, r: 0 },
      unitId: null,
    });
    rts.jumpToLatestAlert();
    expect(deps.focus).not.toHaveBeenCalled();
    expect(alerts.pending()).toHaveLength(0);
  });
});

describe('selection', () => {
  it('Shift+click seeds with the primary and toggles without moving it', () => {
    const { rts, setPrimary, deps } = setup([unit('a'), unit('b')]);
    setPrimary('a');
    rts.shiftClick(unit('b'));
    expect(rts.selection.get()).toEqual(['a', 'b']);
    expect(deps.selectPrimary).not.toHaveBeenCalled();
    rts.shiftClick(unit('b'));
    expect(rts.selection.get()).toEqual(['a']);
  });

  it('Shift+click with nothing selected makes that agent primary', () => {
    const { rts, deps } = setup([unit('a')]);
    rts.shiftClick(unit('a'));
    expect(deps.selectPrimary).toHaveBeenCalled();
  });

  it('a plain click resets the selection and attends that agent', () => {
    const { rts, alerts } = setup([unit('a'), unit('b')]);
    rts.selection.set(['a', 'b']);
    alerts.push({
      key: 'x',
      severity: 'warn',
      eventType: 'context_exhausted',
      title: '',
      detail: '',
      coord: null,
      unitId: 'b',
    });
    rts.primarySelected(unit('b'));
    expect(rts.selection.get()).toEqual(['b']);
    expect(alerts.pending()).toHaveLength(0);
    rts.primarySelected(null);
    expect(rts.selection.size()).toBe(0);
  });

  it('focusUnit keeps the selection and moves the camera', () => {
    const { rts, deps } = setup([unit('a', 4, 1), unit('b')]);
    rts.selection.set(['a', 'b']);
    rts.focusUnit(unit('a', 4, 1));
    expect(rts.selection.get()).toEqual(['a', 'b']);
    expect(deps.focus).toHaveBeenCalledWith({ q: 4, r: 1 });
  });
});

describe('batch orders', () => {
  const ok = (status: CommandResponse['status']): CommandResponse => ({
    ok: true,
    status,
    commandId: 'c',
  });

  it('one execute_agent per commandable agent, tagged with the batch', () => {
    const { rts } = setup([
      unit('a'),
      unit('ext-claude-1'),
      unit('b'),
      unit('sub', 0, 0, { ephemeral: true }),
    ]);
    rts.selection.set(['a', 'ext-claude-1', 'b', 'sub']);
    const { drafts, skipped, batchId } = rts.buildBatch('correr tests');
    expect(drafts.map((d) => d.target)).toEqual(['a', 'b']);
    expect(skipped).toEqual(['ext-claude-1', 'sub']);
    expect(drafts[0]).toMatchObject({
      type: 'execute_agent',
      created_by: 'rts_batch',
      payload: {
        unit: 'a',
        mission: 'correr tests',
        repoPath: '/w/repo',
        batchId,
        batchSize: 2,
        batchIndex: 0,
      },
    });
  });

  it('sends each draft through the given sender and tallies the outcome', async () => {
    const { rts, deps } = setup([unit('a'), unit('b'), unit('c')]);
    rts.selection.set(['a', 'b', 'c']);
    const send = vi.fn(async (d: CommandDraft) => {
      if (d.target === 'a') return ok('queued');
      if (d.target === 'b') return ok('waiting_approval');
      throw new Error('offline');
    });
    const r = await rts.dispatchBatch('  revisar PRs ', send);
    expect(send).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ sent: 3, queued: 1, waitingApproval: 1 });
    expect(r.rejected).toEqual([{ unit: 'c', reason: 'Error: offline' }]);
    expect(deps.setUnitState).toHaveBeenCalledTimes(1);
    expect(deps.setUnitState).toHaveBeenCalledWith('a', 'working');
  });

  it('sends nothing for an empty mission', async () => {
    const { rts } = setup([unit('a')]);
    rts.selection.set(['a']);
    const send = vi.fn();
    expect((await rts.dispatchBatch('   ', send)).sent).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('sleepSelected only touches agents this page commands', () => {
    const { rts, deps } = setup([unit('a'), unit('ext-x')]);
    rts.selection.set(['a', 'ext-x']);
    expect(rts.sleepSelected()).toBe(1);
    expect(deps.setUnitState).toHaveBeenCalledWith('a', 'sleeping');
  });
});

describe('RtsController — box select', () => {
  function realistic(units: Unit[]) {
    const s = setup(units);
    // The real app: picking a primary agent resets the multi-selection.
    s.deps.selectPrimary.mockImplementation((u: Unit) => {
      s.setPrimary(u.id);
      s.rts.primarySelected(u);
    });
    return s;
  }

  it('replaces the selection and makes the first boxed agent primary', () => {
    const s = realistic([unit('a'), unit('b'), unit('c')]);
    s.rts.primarySelected(s.map.get('c')!);
    s.setPrimary('c');
    expect(s.rts.boxSelect(['a', 'b'], false)).toBe(2);
    expect(s.deps.selectPrimary).toHaveBeenCalledWith(s.map.get('a'));
    expect([...s.rts.selection.get()].sort()).toEqual(['a', 'b']);
  });

  it('keeps the primary when it is inside the box', () => {
    const s = realistic([unit('a'), unit('b')]);
    s.setPrimary('b');
    s.rts.boxSelect(['a', 'b'], false);
    expect(s.deps.selectPrimary).not.toHaveBeenCalled();
    expect(s.rts.selection.size()).toBe(2);
  });

  it('adds to the selection with Shift, seeding with the primary', () => {
    const s = realistic([unit('a'), unit('b'), unit('c')]);
    s.setPrimary('a');
    s.rts.boxSelect(['b', 'c'], true);
    expect([...s.rts.selection.get()].sort()).toEqual(['a', 'b', 'c']);
    expect(s.deps.selectPrimary).not.toHaveBeenCalled();
  });

  it('an empty box changes nothing', () => {
    const s = realistic([unit('a')]);
    s.setPrimary('a');
    s.rts.primarySelected(s.map.get('a')!);
    expect(s.rts.boxSelect(['ghost'], false)).toBe(0);
    expect(s.rts.selection.get()).toEqual(['a']);
  });
});
