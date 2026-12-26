import { describe, it, expect } from 'vitest';
import { heroBarRoster } from './heroBarUnits.ts';
import type { GameState } from '../game.ts';
import type { Unit } from '../types.ts';

function unit(id: string, extra: Partial<Unit> = {}): Unit {
  return { id, name: id, ephemeral: false, ...extra } as Unit;
}

/** The selectors only ever read getAllUnits(), so a stub is the whole surface. */
function stateWith(units: Unit[]): GameState {
  return { getAllUnits: () => units } as unknown as GameState;
}

describe('heroBarUnits', () => {
  it('drops ephemeral subagent detachments from the roster', () => {
    const state = stateWith([unit('MAIN'), unit('sub-1', { ephemeral: true }), unit('WORKER-1')]);
    expect(heroBarRoster(state).map((u) => u.id)).toEqual(['MAIN', 'WORKER-1']);
  });
});
