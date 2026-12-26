import { describe, expect, it } from 'vitest';
import { isBoxDrag, unitsInBox } from './boxSelect.ts';
import type { Unit } from '../types.ts';

const u = (id: string, x: number, y: number, hidden = false) =>
  ({ id, hidden, coord: { q: x, r: y } }) as unknown as Unit;
const toScreen = (unit: Unit) => ({ x: unit.coord.q, y: unit.coord.r });

describe('box select', () => {
  it('keeps visible units inside the box, nearest the drag start first', () => {
    const units = [u('far', 90, 90), u('near', 12, 12), u('out', 200, 5), u('ghost', 20, 20, true)];
    expect(unitsInBox(units, toScreen, { x0: 10, y0: 10, x1: 100, y1: 100 })).toEqual([
      'near',
      'far',
    ]);
  });

  it('works when dragged up and to the left', () => {
    const units = [u('a', 50, 50)];
    expect(unitsInBox(units, toScreen, { x0: 100, y0: 100, x1: 0, y1: 0 })).toEqual(['a']);
  });

  it('skips units it cannot project', () => {
    expect(unitsInBox([u('a', 1, 1)], () => null, { x0: 0, y0: 0, x1: 9, y1: 9 })).toEqual([]);
  });

  it('a tiny drag is a click, not a box', () => {
    expect(isBoxDrag({ x0: 0, y0: 0, x1: 3, y1: 4 })).toBe(false);
    expect(isBoxDrag({ x0: 0, y0: 0, x1: 0, y1: 8 })).toBe(true);
  });
});
