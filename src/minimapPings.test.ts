import { describe, expect, it } from 'vitest';
import { livePings, PING_LIFETIME_MS } from './minimapRenderer.ts';

describe('minimap pings', () => {
  it('expire after their lifetime and keep at most twelve', () => {
    const pings = Array.from({ length: 15 }, (_, i) => ({
      coord: { q: i, r: 0 },
      color: '#fff',
      bornAt: i * 10,
    }));
    const live = livePings(pings, 200);
    expect(live).toHaveLength(12);
    expect(live[0]!.coord.q).toBe(3);
    expect(livePings(pings, 140 + PING_LIFETIME_MS)).toHaveLength(0);
  });
});
