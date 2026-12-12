// ─── RepoCiv — Per-frame event batcher ───────────────────────────────────────
// Bridge events arrive one WebSocket message at a time; a busy swarm sends
// bursts of progress/fatigue/tool-call updates that are stale the moment the
// next one lands. The batcher collects a frame's worth of events, keeps only
// the newest of each "coalescable" stream (same unit, same building…) and
// dispatches them in arrival order on the next animation frame.
//
// Discrete events (spawns, approvals, mission results) are never merged.
// Without requestAnimationFrame (tests, SSR) it dispatches synchronously, and
// a timer backs up rAF so a hidden tab never holds approvals back for long.

import type { BridgeEvent } from '../types.ts';

/**
 * Key for events where only the newest one matters; null = never merge.
 * Only streams whose handler overwrites state qualify. subagent_progress
 * appends a line to the run's log, so it is never merged.
 */
export function coalesceKey(evt: BridgeEvent): string | null {
  switch (evt.type) {
    case 'unit_fatigue_update':
      return `fatigue:${evt.unit}`;
    case 'building_progress':
      return `bprog:${evt.city}:${evt.building}`;
    case 'unit_tool_call':
      return `tool:${evt.unit}`;
    case 'unit_work':
      // A city change is a fact, not just progress: never drop it.
      return evt.cityId ? null : `work:${evt.unit}`;
    default:
      return null;
  }
}

export interface BatchScheduler {
  /** Ask for flush() soon; return a cancel function. */
  schedule(flush: () => void): () => void;
}

export function defaultScheduler(fallbackMs = 120): BatchScheduler | null {
  if (typeof requestAnimationFrame !== 'function') return null;
  return {
    schedule(flush) {
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        cancelAnimationFrame(raf);
        clearTimeout(timer);
        flush();
      };
      const raf = requestAnimationFrame(run);
      const timer = setTimeout(run, fallbackMs);
      return () => {
        done = true;
        cancelAnimationFrame(raf);
        clearTimeout(timer);
      };
    },
  };
}

export interface BatcherStats {
  received: number;
  dispatched: number;
  merged: number;
  flushes: number;
  maxBatch: number;
}

export class EventBatcher {
  private queue: BridgeEvent[] = [];
  private keyIndex = new Map<string, number>();
  private cancel: (() => void) | null = null;
  private counters: BatcherStats = {
    received: 0,
    dispatched: 0,
    merged: 0,
    flushes: 0,
    maxBatch: 0,
  };

  constructor(
    private dispatch: (evt: BridgeEvent) => void,
    private scheduler: BatchScheduler | null = defaultScheduler(),
  ) {}

  push(evt: BridgeEvent): void {
    this.counters.received++;
    if (!this.scheduler) {
      this.counters.dispatched++;
      this.dispatch(evt);
      return;
    }
    const key = coalesceKey(evt);
    if (key !== null) {
      const prev = this.keyIndex.get(key);
      if (prev !== undefined) {
        // Drop the stale one; the newest goes to the end to keep causal order
        // with anything that arrived in between.
        this.queue[prev] = null as unknown as BridgeEvent;
        this.counters.merged++;
      }
      this.keyIndex.set(key, this.queue.length);
    }
    this.queue.push(evt);
    if (!this.cancel) this.cancel = this.scheduler.schedule(() => this.flush());
  }

  /** Dispatch everything queued now (also used on shutdown). */
  flush(): void {
    this.cancel?.();
    this.cancel = null;
    const batch = this.queue.filter(Boolean);
    this.queue = [];
    this.keyIndex.clear();
    if (batch.length === 0) return;
    this.counters.flushes++;
    this.counters.maxBatch = Math.max(this.counters.maxBatch, batch.length);
    for (const evt of batch) {
      this.counters.dispatched++;
      try {
        this.dispatch(evt);
      } catch (err) {
        // One bad event must not drop the rest of the frame; surface it async.
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  }

  pending(): number {
    return this.queue.filter(Boolean).length;
  }

  stats(): BatcherStats {
    return { ...this.counters };
  }
}
