import { describe, it, expect, afterEach } from 'vitest';
import { bindWorkingUnitsToGameState, subscribeWorkingUnits, workingUnits } from './state.ts';

function fakeState(units: Array<{ id: string; state: string }>) {
  const subs = new Set<() => void>();
  return {
    world: { units },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    notify() {
      for (const fn of subs) fn();
    },
  };
}

describe('bindWorkingUnitsToGameState', () => {
  afterEach(() => workingUnits.clear());

  it('marca de inmediato las unidades que ya están trabajando', () => {
    const state = fakeState([
      { id: 'main', state: 'working' },
      { id: 'scout', state: 'idle' },
    ]);
    const off = bindWorkingUnitsToGameState(state);
    expect([...workingUnits]).toEqual(['main']);
    off();
  });

  it('sigue los cambios de estado y avisa a los suscriptores', () => {
    const units = [{ id: 'scout', state: 'idle' }];
    const state = fakeState(units);
    const off = bindWorkingUnitsToGameState(state);
    let calls = 0;
    const unsub = subscribeWorkingUnits(() => calls++);

    units[0]!.state = 'working';
    state.notify();
    expect(workingUnits.has('scout')).toBe(true);

    units[0]!.state = 'idle';
    state.notify();
    expect(workingUnits.has('scout')).toBe(false);
    expect(calls).toBe(2);

    state.notify();
    expect(calls).toBe(2);
    unsub();
    off();
  });
});
