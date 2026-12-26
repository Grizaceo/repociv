import { describe, it, expect } from 'vitest';
import { terrainElevation } from './isoHex.ts';

describe('terrainElevation', () => {
  it('assigns expected steps', () => {
    expect(terrainElevation('mountain')).toBe(3);
    expect(terrainElevation('hills')).toBe(2);
    expect(terrainElevation('forest')).toBe(1);
    expect(terrainElevation('plains')).toBe(0);
    expect(terrainElevation('ocean')).toBe(-1);
  });
});
