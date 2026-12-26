import { describe, expect, it, vi } from 'vitest';
import { EventBatcher, coalesceKey, type BatchScheduler } from './eventBatcher.ts';
import type { BridgeEvent } from '../types.ts';

function manualScheduler() {
  let pending: (() => void) | null = null;
  const scheduler: BatchScheduler = {
    schedule(flush) {
      pending = flush;
      return () => {
        pending = null;
      };
    },
  };
  return { scheduler, tick: () => pending?.() };
}

const fatigue = (unit: string, f: number): BridgeEvent => ({
  type: 'unit_fatigue_update',
  unit,
  fatigue: f,
});
const approval = (id: string): BridgeEvent => ({
  type: 'waiting_approval',
  commandId: id,
  commandType: 'git_commit',
  target: 'MAIN',
  risk: 'high',
});

describe('event batcher', () => {
  it('only progress-like streams coalesce', () => {
    expect(coalesceKey(fatigue('a', 1))).toBe('fatigue:a');
    expect(coalesceKey(approval('c'))).toBeNull();
    expect(
      coalesceKey({ type: 'subagent_progress', subagentId: 's1', text: 'paso 2' } as BridgeEvent),
    ).toBeNull();
    expect(coalesceKey({ type: 'unit_work', unit: 'u', progress: 0.4 } as BridgeEvent)).toBe(
      'work:u',
    );
    expect(
      coalesceKey({ type: 'unit_work', unit: 'u', progress: 0.4, cityId: 'c2' } as BridgeEvent),
    ).toBeNull();
    expect(
      coalesceKey({ type: 'mission_start', missionId: 'm', unit: 'a', questName: 'q' }),
    ).toBeNull();
  });

  it('dispatches once per frame, newest of each stream, in arrival order', () => {
    const seen: BridgeEvent[] = [];
    const { scheduler, tick } = manualScheduler();
    const b = new EventBatcher((e) => seen.push(e), scheduler);
    b.push(fatigue('a', 90));
    b.push(approval('c1'));
    b.push(fatigue('b', 50));
    b.push(fatigue('a', 80));
    expect(seen).toHaveLength(0);
    expect(b.pending()).toBe(3);
    tick();
    expect(seen).toEqual([approval('c1'), fatigue('b', 50), fatigue('a', 80)]);
    expect(b.stats()).toMatchObject({
      received: 4,
      dispatched: 3,
      merged: 1,
      flushes: 1,
      maxBatch: 3,
    });
  });

  it('never merges discrete events', () => {
    const seen: BridgeEvent[] = [];
    const { scheduler, tick } = manualScheduler();
    const b = new EventBatcher((e) => seen.push(e), scheduler);
    b.push(approval('c1'));
    b.push(approval('c1'));
    tick();
    expect(seen).toHaveLength(2);
  });

  it('without a scheduler it is synchronous (tests, SSR)', () => {
    const dispatch = vi.fn();
    const b = new EventBatcher(dispatch, null);
    b.push(fatigue('a', 1));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('a throwing handler does not drop the rest of the frame', async () => {
    const seen: string[] = [];
    const { scheduler, tick } = manualScheduler();
    const b = new EventBatcher((e) => {
      if (e.type === 'waiting_approval') throw new Error('boom');
      seen.push(e.type);
    }, scheduler);
    const errors: unknown[] = [];
    const orig = globalThis.queueMicrotask;
    globalThis.queueMicrotask = (fn: () => void) => {
      try {
        fn();
      } catch (err) {
        errors.push(err);
      }
    };
    try {
      b.push(approval('c'));
      b.push(fatigue('a', 1));
      tick();
    } finally {
      globalThis.queueMicrotask = orig;
    }
    expect(seen).toEqual(['unit_fatigue_update']);
    expect(errors).toHaveLength(1);
  });

  it('flush() empties the queue immediately', () => {
    const dispatch = vi.fn();
    const { scheduler } = manualScheduler();
    const b = new EventBatcher(dispatch, scheduler);
    b.push(fatigue('a', 1));
    b.flush();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(b.pending()).toBe(0);
  });
});
