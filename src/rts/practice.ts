// ─── RepoCiv — RTS practice mode ─────────────────────────────────────────────
// Training without real agents: a drill raises fake alerts on the agents that
// are already on the map (approvals, failed missions, exhausted context,
// finished missions), faster as it goes, and the player clears them with L,
// groups, clicks or the alert list. Nothing reaches the bridge or changes the
// game state: drills only write to the RTS alert queue, under keys that start
// with "practice:", so the real attention metric never counts them.
//
// The alerts are built with the same classifier as real ones (alertFromEvent),
// so they look exactly like what a live swarm would show.

import type { Axial } from '../hex.ts';
import type { BridgeEvent } from '../types.ts';
import {
  alertFromEvent,
  type AlertDraft,
  type AlertSeverity,
  type RtsAlert,
} from './alertQueue.ts';

export const PRACTICE_PREFIX = 'practice:';

export interface PracticeAgent {
  id: string;
  coord: Axial;
}

export interface PracticeOptions {
  durationMs?: number;
  /** Gap between alerts at the start of the drill. */
  startGapMs?: number;
  /** Gap between alerts at the end (the drill speeds up). */
  endGapMs?: number;
  seed?: number;
}

export interface PracticeResult {
  raised: number;
  attended: number;
  missed: number;
  critical: { raised: number; attended: number };
  medianMs: number | null;
  p90Ms: number | null;
}

type Kind = 'approval' | 'failed' | 'context' | 'done';

/** Weighted mix: most of a real swarm's interruptions are approvals. */
const KINDS: Array<[Kind, number]> = [
  ['approval', 45],
  ['failed', 20],
  ['context', 20],
  ['done', 15],
];

const COMMANDS = ['git_push', 'deploy', 'db_migrate', 'delete_branch', 'install_package'];

/** Small deterministic PRNG so a seeded drill is repeatable (and testable). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickKind(r: number): Kind {
  const total = KINDS.reduce((s, [, w]) => s + w, 0);
  let x = r * total;
  for (const [k, w] of KINDS) {
    if (x < w) return k;
    x -= w;
  }
  return 'approval';
}

function fakeEvent(kind: Kind, agentId: string, n: number, rand: () => number): BridgeEvent {
  switch (kind) {
    case 'approval':
      return {
        type: 'waiting_approval',
        commandId: `drill-${n}`,
        commandType: COMMANDS[Math.floor(rand() * COMMANDS.length)]!,
        target: agentId,
        risk: rand() < 0.6 ? 'high' : 'medium',
      };
    case 'failed':
      return {
        type: 'mission_complete',
        missionId: `drill-${n}`,
        unit: agentId,
        success: false,
        duration: 0,
      };
    case 'done':
      return {
        type: 'mission_complete',
        missionId: `drill-${n}`,
        unit: agentId,
        success: true,
        duration: 0,
      };
    case 'context':
      return { type: 'context_exhausted', unit: agentId, hex: [0, 0] };
  }
}

/** One practice alert, built like a real one and tagged as practice. */
export function practiceDraft(
  kind: Kind,
  agent: PracticeAgent,
  n: number,
  rand: () => number,
): AlertDraft {
  const evt = fakeEvent(kind, agent.id, n, rand);
  const draft = alertFromEvent(evt, {
    unitCoord: (id) => (id === agent.id ? agent.coord : null),
    cityCoord: () => null,
    autoApproveChat: false,
  });
  // Every kind above classifies; the fallback only guards future edits.
  const base: AlertDraft = draft ?? {
    key: `drill:${n}`,
    severity: 'warn',
    eventType: evt.type,
    title: 'Alerta',
    detail: agent.id,
    coord: agent.coord,
    unitId: agent.id,
  };
  return {
    ...base,
    key: `${PRACTICE_PREFIX}${n}:${base.key}`,
    title: `Práctica · ${base.title}`,
  };
}

export const isPracticeAlert = (a: { key: string }) => a.key.startsWith(PRACTICE_PREFIX);

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

interface Tracked {
  severity: AlertSeverity;
  at: number;
  attendedAt: number | null;
}

/**
 * One drill. The caller ticks it (a few times a second), pushes the drafts it
 * returns into the alert queue, and passes back what the queue holds so the
 * drill can see which of its alerts were attended and when.
 */
export class PracticeDrill {
  private readonly rand: () => number;
  private readonly durationMs: number;
  private readonly startGapMs: number;
  private readonly endGapMs: number;
  private startedAt: number | null = null;
  private nextAt = 0;
  private n = 0;
  private lastAgent: string | null = null;
  private tracked = new Map<string, Tracked>();

  constructor(
    private readonly agents: () => PracticeAgent[],
    opts: PracticeOptions = {},
  ) {
    this.rand = mulberry32(opts.seed ?? Date.now());
    this.durationMs = opts.durationMs ?? 90_000;
    this.startGapMs = opts.startGapMs ?? 6000;
    this.endGapMs = opts.endGapMs ?? 2000;
  }

  get running(): boolean {
    return this.startedAt !== null;
  }

  start(now: number): void {
    this.startedAt = now;
    this.nextAt = now + 1500; // a beat to get ready
    this.n = 0;
    this.lastAgent = null;
    this.tracked.clear();
  }

  remainingMs(now: number): number {
    if (this.startedAt === null) return 0;
    return Math.max(0, this.startedAt + this.durationMs - now);
  }

  /** Drafts to raise now. Returns [] when it is not time yet or the drill is over. */
  tick(now: number): AlertDraft[] {
    if (this.startedAt === null || now >= this.startedAt + this.durationMs) return [];
    if (now < this.nextAt) return [];
    const pool = this.agents();
    if (pool.length === 0) return [];
    // Avoid hitting the same agent twice in a row when there is a choice.
    const choices = pool.length > 1 ? pool.filter((a) => a.id !== this.lastAgent) : pool;
    const agent = choices[Math.floor(this.rand() * choices.length)]!;
    this.lastAgent = agent.id;
    const draft = practiceDraft(pickKind(this.rand()), agent, ++this.n, this.rand);
    const progress = (now - this.startedAt) / this.durationMs;
    const gap = this.startGapMs + (this.endGapMs - this.startGapMs) * progress;
    this.nextAt = now + gap * (0.75 + this.rand() * 0.5);
    return [draft];
  }

  /** Feed back the queue's alerts: records raise and attend times of ours. */
  observe(alerts: readonly RtsAlert[]): void {
    for (const a of alerts) {
      if (!isPracticeAlert(a)) continue;
      const t = this.tracked.get(a.key);
      if (!t) {
        this.tracked.set(a.key, { severity: a.severity, at: a.at, attendedAt: a.attendedAt });
      } else if (t.attendedAt === null && a.attendedAt !== null) {
        t.attendedAt = a.attendedAt;
      }
    }
  }

  /** Ends the drill and scores it. Info alerts (finished missions) are not scored. */
  stop(): PracticeResult {
    this.startedAt = null;
    return this.result();
  }

  result(): PracticeResult {
    const scored = [...this.tracked.values()].filter((t) => t.severity !== 'info');
    const attended = scored.filter((t) => t.attendedAt !== null);
    const crit = scored.filter((t) => t.severity === 'critical');
    const lat = attended.map((t) => t.attendedAt! - t.at).sort((a, b) => a - b);
    return {
      raised: scored.length,
      attended: attended.length,
      missed: scored.length - attended.length,
      critical: {
        raised: crit.length,
        attended: crit.filter((t) => t.attendedAt !== null).length,
      },
      medianMs: percentile(lat, 50),
      p90Ms: percentile(lat, 90),
    };
  }
}

const secs = (ms: number) => (ms / 1000).toFixed(1).replace('.', ',');

export function formatPracticeResult(r: PracticeResult): string {
  if (r.raised === 0) return 'Práctica terminada: no alcanzó a salir ninguna alerta.';
  const parts = [`Atendiste ${r.attended} de ${r.raised}`];
  if (r.critical.raised) parts.push(`críticas ${r.critical.attended}/${r.critical.raised}`);
  if (r.medianMs !== null) parts.push(`mediana ${secs(r.medianMs)} s`);
  if (r.p90Ms !== null && r.attended >= 3) parts.push(`p90 ${secs(r.p90Ms)} s`);
  return `Práctica: ${parts.join(' · ')}`;
}
