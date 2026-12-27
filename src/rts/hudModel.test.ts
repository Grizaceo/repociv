import { describe, expect, it } from 'vitest';
import { agentCards, alertRows, formatAge, formatAttention } from './hudModel.ts';
import type { RtsAlert } from './alertQueue.ts';
import type { Unit } from '../types.ts';

const alert = (id: number, over: Partial<RtsAlert> = {}): RtsAlert => ({
  id,
  key: `k${id}`,
  at: 0,
  severity: 'warn',
  eventType: 'building_failed',
  title: `t${id}`,
  detail: '',
  coord: { q: 0, r: 0 },
  unitId: null,
  attendedAt: null,
  ...over,
});

describe('hud model', () => {
  it('formats ages and the attention metric in Spanish', () => {
    expect(formatAge(4_400)).toBe('4 s');
    expect(formatAge(125_000)).toBe('2 min');
    expect(formatAge(7_300_000)).toBe('2 h');
    expect(formatAttention({ n: 0, medianMs: null, p90Ms: null })).toContain('sin datos');
    expect(formatAttention({ n: 3, medianMs: 4200, p90Ms: 9100 })).toBe(
      'Tiempo de atención: mediana 4,2 s · p90 9,1 s (n=3)',
    );
  });

  it('lists pending alerts before attended ones', () => {
    const rows = alertRows(
      [alert(3, { attendedAt: 5 }), alert(2), alert(1, { coord: null })],
      10_000,
    );
    expect(rows.map((r) => r.id)).toEqual([2, 1, 3]);
    expect(rows[1]!.jumpable).toBe(false);
    expect(rows[2]!.attended).toBe(true);
  });

  it('agent cards put the worst alert first and clamp fatigue', () => {
    const u = (id: string, fatigue: number): Unit =>
      ({ id, name: id, state: 'working', fatigue, maxFatigue: 100 }) as Unit;
    const cards = agentCards([u('a', 150), u('b', 40), u('c', -5)], {
      cityName: () => 'Repo',
      groupsOf: (id) => (id === 'a' ? [1, 3] : []),
      pendingAlertsFor: (id) =>
        id === 'c'
          ? [alert(1, { severity: 'info' }), alert(2, { severity: 'critical' })]
          : id === 'b'
            ? [alert(3)]
            : [],
      commandable: (unit) => unit.id !== 'b',
      primaryId: 'a',
    });
    expect(cards.map((c) => c.id)).toEqual(['c', 'b', 'a']);
    expect(cards[0]).toMatchObject({ alert: 'critical', fatiguePct: 0 });
    expect(cards[2]).toMatchObject({
      fatiguePct: 100,
      groups: [1, 3],
      primary: true,
      state: 'Trabajando',
    });
    expect(cards[1]!.commandable).toBe(false);
  });
});
