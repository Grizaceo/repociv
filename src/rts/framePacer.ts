// ─── RepoCiv — Frame pacer (incremental render) ──────────────────────────────
// The renderer used to paint every animation frame even when nothing on the
// map changed. The pacer keeps full rate while something is happening (input,
// camera motion, state change, moving units, live pings) and drops to a low
// idle rate otherwise, so ambient effects keep breathing without burning a
// frame every 16 ms. Any dirty mark brings full rate back on the same frame.

export interface FramePacerOptions {
  /** How long full rate lasts after the last dirty mark. */
  hotMs?: number;
  /** Minimum gap between idle frames (100 ms ≈ 10 fps). */
  idleIntervalMs?: number;
}

export interface FramePacerStats {
  rendered: number;
  skipped: number;
  /** Frames a pacer in measure mode (disabled) would have skipped. */
  wouldSkip: number;
  enabled: boolean;
  /** Share of frames skipped since start (0..1). */
  skipRatio: number;
  lastReason: string | null;
}

export class FramePacer {
  private hotUntil = -Infinity;
  private lastRender = -Infinity;
  private dirty = true;
  private rendered = 0;
  private skipped = 0;
  private wouldSkip = 0;
  private lastReason: string | null = 'start';
  private readonly hotMs: number;
  private readonly idleIntervalMs: number;
  enabled = true;

  constructor(opts: FramePacerOptions = {}) {
    this.hotMs = opts.hotMs ?? 1000;
    this.idleIntervalMs = opts.idleIntervalMs ?? 100;
  }

  markDirty(reason: string, now: number): void {
    this.dirty = true;
    this.lastReason = reason;
    this.hotUntil = Math.max(this.hotUntil, now + this.hotMs);
  }

  /** Decide for this frame; counts the decision. */
  shouldRender(now: number): boolean {
    const needed =
      this.dirty || now < this.hotUntil || now - this.lastRender >= this.idleIntervalMs;
    if (!needed && !this.enabled) this.wouldSkip++;
    const render = needed || !this.enabled;
    if (render) {
      this.rendered++;
      this.lastRender = now;
      this.dirty = false;
    } else {
      this.skipped++;
    }
    return render;
  }

  stats(): FramePacerStats {
    const total = this.rendered + this.skipped;
    return {
      rendered: this.rendered,
      skipped: this.skipped,
      wouldSkip: this.wouldSkip,
      enabled: this.enabled,
      skipRatio: total === 0 ? 0 : this.skipped / total,
      lastReason: this.lastReason,
    };
  }
}

/** Cheap signature of the camera; a change means the frame must be drawn. */
export function cameraSignature(cam: {
  x: number;
  y: number;
  zoom: number;
  yaw?: number;
  pitch?: number;
}): string {
  return `${cam.x.toFixed(2)}|${cam.y.toFixed(2)}|${cam.zoom.toFixed(4)}|${(cam.yaw ?? 0).toFixed(4)}|${(cam.pitch ?? 0).toFixed(4)}`;
}
