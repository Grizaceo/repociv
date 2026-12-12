import { describe, expect, it, vi } from 'vitest';
import { ControlGroups, type GroupStorage } from './controlGroups.ts';
import { MultiSelection } from './selection.ts';

class MemStorage implements GroupStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('control groups', () => {
  it('assigns, dedupes and reports slots per agent', () => {
    const g = new ControlGroups();
    g.assign(1, ['a', 'b', 'a']);
    g.assign(3, ['b']);
    expect(g.get(1)).toEqual(['a', 'b']);
    expect(g.slotsOf('b')).toEqual([1, 3]);
    expect(g.usedSlots()).toEqual([1, 3]);
  });

  it('an empty assignment clears the slot', () => {
    const g = new ControlGroups();
    g.assign(2, ['a']);
    g.assign(2, []);
    expect(g.usedSlots()).toEqual([]);
  });

  it('live() skips members that are no longer on the map', () => {
    const g = new ControlGroups();
    g.assign(4, ['a', 'gone', 'b']);
    expect(g.live(4, (id) => id !== 'gone')).toEqual(['a', 'b']);
  });

  it('add() appends without dropping members', () => {
    const g = new ControlGroups();
    g.assign(5, ['a']);
    g.add(5, ['b', 'a']);
    expect(g.get(5)).toEqual(['a', 'b']);
  });

  it('persists and restores through storage, ignoring junk', () => {
    const storage = new MemStorage();
    new ControlGroups(storage).assign(7, ['x', 'y']);
    expect(new ControlGroups(storage).get(7)).toEqual(['x', 'y']);
    storage.setItem('repociv.rts.groups.v1', JSON.stringify({ 0: ['a'], 10: ['b'], 2: [1, 'ok'] }));
    const restored = new ControlGroups(storage);
    expect(restored.usedSlots()).toEqual([2]);
    expect(restored.get(2)).toEqual(['ok']);
    storage.setItem('repociv.rts.groups.v1', '{not json');
    expect(new ControlGroups(storage).usedSlots()).toEqual([]);
  });

  it('notifies subscribers on change', () => {
    const g = new ControlGroups();
    const cb = vi.fn();
    const off = g.subscribe(cb);
    g.assign(1, ['a']);
    g.clear(1);
    off();
    g.assign(1, ['b']);
    expect(cb).toHaveBeenCalledTimes(2);
  });
});

describe('multi-selection', () => {
  it('toggles, prunes and only emits on real change', () => {
    const s = new MultiSelection();
    const cb = vi.fn();
    s.subscribe(cb);
    expect(s.toggle('a')).toBe(true);
    expect(s.toggle('b')).toBe(true);
    expect(s.toggle('a')).toBe(false);
    expect(s.get()).toEqual(['b']);
    s.set(['b']);
    expect(cb).toHaveBeenCalledTimes(3);
    s.set(['b', 'c']);
    s.prune((id) => id !== 'c');
    expect(s.get()).toEqual(['b']);
    s.clear();
    expect(s.size()).toBe(0);
  });
});
