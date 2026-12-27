import { afterEach, describe, it, expect, vi } from 'vitest';
import { prefersReducedMotion, resetReducedMotionCache } from './reducedMotion.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  resetReducedMotionCache();
});

describe('prefersReducedMotion', () => {
  it('asks matchMedia once and then reads the live list', () => {
    const list = { matches: false };
    const matchMedia = vi.fn(() => list);
    vi.stubGlobal('window', { matchMedia });
    expect(prefersReducedMotion()).toBe(false);
    list.matches = true; // the OS setting changes
    expect(prefersReducedMotion()).toBe(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledTimes(1);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });

  it('is false without a window (node, workers)', () => {
    vi.stubGlobal('window', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});
