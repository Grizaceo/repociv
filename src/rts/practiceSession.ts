// ─── RepoCiv — Practice session (drill + timer + queue) ──────────────────────
// Glue between a PracticeDrill and the live alert queue, with the clock and the
// timer injected so it runs the same in the browser and in tests.

import type { AlertQueue, RtsAlert } from './alertQueue.ts';
import {
  PracticeDrill,
  formatPracticeResult,
  isPracticeAlert,
  type PracticeAgent,
  type PracticeOptions,
} from './practice.ts';

export interface PracticeSessionDeps {
  alerts: AlertQueue;
  agents(): PracticeAgent[];
  now(): number;
  every(ms: number, fn: () => void): () => void;
  onRaised?(alert: RtsAlert): void;
  log?(msg: string): void;
}

export class PracticeSession {
  private drill: PracticeDrill | null = null;
  private stopTimer: (() => void) | null = null;
  private last: string | null = null;
  private listeners = new Set<() => void>();

  constructor(
    private deps: PracticeSessionDeps,
    private opts: PracticeOptions = {},
  ) {}

  get running(): boolean {
    return this.drill?.running ?? false;
  }

  remainingMs(): number {
    return this.drill?.remainingMs(this.deps.now()) ?? 0;
  }

  lastResult(): string | null {
    return this.last;
  }

  /** Live score while the drill runs. */
  liveScore(): { raised: number; attended: number } {
    const r = this.drill?.result();
    return { raised: r?.raised ?? 0, attended: r?.attended ?? 0 };
  }

  /** Returns false when there are no agents on the map to practise with. */
  start(): boolean {
    if (this.running) return true;
    if (this.deps.agents().length === 0) {
      this.last = 'No hay agentes visibles en el mapa para practicar.';
      this.emit();
      return false;
    }
    this.drill = new PracticeDrill(() => this.deps.agents(), this.opts);
    this.drill.start(this.deps.now());
    this.last = null;
    this.stopTimer = this.deps.every(250, () => this.tick());
    this.deps.log?.('🎯 Práctica iniciada: atiende las alertas con L, grupos o clic');
    this.emit();
    return true;
  }

  stop(): string | null {
    if (!this.drill || !this.running) return this.last;
    this.drill.observe(this.deps.alerts.all());
    this.last = formatPracticeResult(this.drill.stop());
    this.stopTimer?.();
    this.stopTimer = null;
    this.deps.alerts.resolveWhere(isPracticeAlert);
    this.deps.log?.(`🎯 ${this.last}`);
    this.emit();
    return this.last;
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private tick(): void {
    const drill = this.drill;
    if (!drill?.running) return;
    const now = this.deps.now();
    for (const draft of drill.tick(now)) {
      const alert = this.deps.alerts.push(draft);
      this.deps.onRaised?.(alert);
    }
    drill.observe(this.deps.alerts.all());
    if (drill.remainingMs(now) === 0) {
      this.stop();
      return;
    }
    this.emit();
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }
}
