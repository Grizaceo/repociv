import { describe, expect, it } from 'vitest';
import { FramePacer, cameraSignature } from './framePacer.ts';

describe('frame pacer', () => {
  it('renders every frame while hot, then drops to the idle rate', () => {
    const p = new FramePacer({ hotMs: 100, idleIntervalMs: 50 });
    p.markDirty('input', 0);
    const frames = [0, 16, 32, 48, 64, 80, 96];
    expect(frames.map((t) => p.shouldRender(t))).toEqual(frames.map(() => true));
    // Cold now: only every ~50 ms.
    const cold = [112, 128, 144, 160];
    expect(cold.map((t) => p.shouldRender(t))).toEqual([false, false, false, true]);
    expect(p.stats()).toMatchObject({ rendered: 8, skipped: 3 });
  });

  it('a dirty mark renders on the very next frame', () => {
    const p = new FramePacer({ hotMs: 0, idleIntervalMs: 1000 });
    expect(p.shouldRender(0)).toBe(true); // initial frame
    expect(p.shouldRender(16)).toBe(false);
    p.markDirty('state', 20);
    expect(p.shouldRender(32)).toBe(true);
    expect(p.stats().lastReason).toBe('state');
  });

  it('disabled pacer always renders', () => {
    const p = new FramePacer({ hotMs: 0, idleIntervalMs: 1000 });
    p.enabled = false;
    p.shouldRender(0);
    expect(p.shouldRender(1)).toBe(true);
    expect(p.stats().skipRatio).toBe(0);
    // Measure mode: the frame it would have skipped is still counted.
    expect(p.stats().wouldSkip).toBe(1);
  });

  it('camera signature changes with any camera axis', () => {
    const base = { x: 1, y: 2, zoom: 1, yaw: 0, pitch: 0.5 };
    const sig = cameraSignature(base);
    expect(cameraSignature({ ...base })).toBe(sig);
    expect(cameraSignature({ ...base, x: 1.5 })).not.toBe(sig);
    expect(cameraSignature({ ...base, yaw: 0.1 })).not.toBe(sig);
  });
});
