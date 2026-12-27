// ─── RepoCiv — RTS alert queue ───────────────────────────────────────────────
// Alerts come from the bridge event bus, one classifier per event type. Nothing
// here is inferred from silence or polling: if the bridge did not emit it, there
// is no alert. That keeps "something needs you" honest (see agentAttention.ts
// for the same rule applied to the attention strip).
//
// L jumps the camera to the newest alert that has not been attended yet; each
// jump marks it attended and records how long it waited (time-to-attend), which
// is the metric that tells whether the RTS layer actually speeds the player up.

import type { Axial } from '../hex.ts';
import type { BridgeEvent } from '../types.ts';

export type AlertSeverity = 'critical' | 'warn' | 'info';

export interface RtsAlert {
  id: number;
  /** Dedupe/resolve key: a later alert with the same key replaces this one. */
  key: string;
  at: number;
  severity: AlertSeverity;
  eventType: BridgeEvent['type'];
  title: string;
  detail: string;
  coord: Axial | null;
  unitId: string | null;
  attendedAt: number | null;
}

export type AlertDraft = Omit<RtsAlert, 'id' | 'at' | 'attendedAt'>;

export interface AlertResolver {
  unitCoord(id: string): Axial | null;
  cityCoord(ref: string): Axial | null;
  /** Mirrors cfg.trust.autoApproveChat: those approvals never reach the user. */
  autoApproveChat: boolean;
}

const hexOf = (h: [number, number] | undefined): Axial | null =>
  h && !(h[0] === 0 && h[1] === 0) ? { q: h[0], r: h[1] } : null;

/** Map one bridge event to an alert, or null when it is not worth a glance. */
export function alertFromEvent(evt: BridgeEvent, res: AlertResolver): AlertDraft | null {
  switch (evt.type) {
    case 'waiting_approval': {
      if (evt.commandType === 'execute_agent' && res.autoApproveChat) return null;
      return {
        key: `approval:${evt.commandId}`,
        severity: 'critical',
        eventType: evt.type,
        title: 'Aprobación pendiente',
        detail: `${evt.commandType} → ${evt.target} [${evt.risk}]`,
        coord: res.unitCoord(evt.target) ?? res.cityCoord(evt.target),
        unitId: res.unitCoord(evt.target) ? evt.target : null,
      };
    }
    case 'subagent_proposed':
      if (!evt.approvalRequired) return null;
      return {
        key: `approval:${evt.commandId}`,
        severity: 'critical',
        eventType: evt.type,
        title: 'Subagente espera aprobación',
        detail: `${evt.parentUnit}: ${evt.label.slice(0, 60)} [${evt.risk}]`,
        coord: res.unitCoord(evt.parentUnit),
        unitId: evt.parentUnit,
      };
    case 'mission_complete':
      return {
        key: `mission:${evt.missionId}`,
        severity: evt.success ? 'info' : 'critical',
        eventType: evt.type,
        title: evt.success ? 'Misión completada' : 'Misión fallida',
        detail: evt.unit,
        coord: res.unitCoord(evt.unit),
        unitId: evt.unit,
      };
    case 'building_failed':
      return {
        key: `building:${evt.city}:${evt.building}`,
        severity: 'warn',
        eventType: evt.type,
        title: 'Proceso fallido',
        detail: `${evt.city} → ${evt.building}`,
        coord: res.cityCoord(evt.city),
        unitId: null,
      };
    case 'building_complete':
      return {
        key: `building:${evt.city}:${evt.building}`,
        severity: 'info',
        eventType: evt.type,
        title: 'Proceso terminado',
        detail: `${evt.city} → ${evt.building}`,
        coord: res.cityCoord(evt.city),
        unitId: null,
      };
    case 'subagent_complete':
      if (evt.success) return null;
      return {
        key: `subagent:${evt.subagentId}`,
        severity: 'warn',
        eventType: evt.type,
        title: 'Subagente falló',
        detail: evt.summary.slice(0, 80),
        coord: evt.ephemeralUnitId ? res.unitCoord(evt.ephemeralUnitId) : null,
        unitId: evt.ephemeralUnitId ?? null,
      };
    case 'context_exhausted':
      return {
        key: `context:${evt.unit}`,
        severity: 'warn',
        eventType: evt.type,
        title: 'Contexto agotado',
        detail: evt.unit,
        coord: res.unitCoord(evt.unit) ?? hexOf(evt.hex),
        unitId: evt.unit,
      };
    case 'unit_sent_to_rest':
      return {
        key: `rest:${evt.unit}`,
        severity: 'info',
        eventType: evt.type,
        title: 'Agente enviado a descansar',
        detail: evt.unit,
        coord: res.unitCoord(evt.unit),
        unitId: evt.unit,
      };
    default:
      return null;
  }
}

/** Event types that close an alert instead of opening one. */
export function resolvedKeyFromEvent(evt: BridgeEvent): string | null {
  if (evt.type === 'approval_expired') return `approval:${evt.commandId}`;
  return null;
}

export interface AttentionStats {
  n: number;
  medianMs: number | null;
  p90Ms: number | null;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

export class AlertQueue {
  private alerts: RtsAlert[] = []; // newest first
  private nextId = 1;
  private latencies: number[] = [];
  private listeners = new Set<() => void>();

  constructor(
    private now: () => number = () => Date.now(),
    private cap = 40,
    private latencyCap = 100,
  ) {}

  push(draft: AlertDraft): RtsAlert {
    const prev = this.alerts.findIndex((a) => a.key === draft.key);
    if (prev >= 0) this.alerts.splice(prev, 1);
    const alert: RtsAlert = { ...draft, id: this.nextId++, at: this.now(), attendedAt: null };
    this.alerts.unshift(alert);
    if (this.alerts.length > this.cap) this.alerts.length = this.cap;
    this.emit();
    return alert;
  }

  /** Remove an alert whose cause went away (approval expired, etc.). */
  resolve(key: string): boolean {
    const idx = this.alerts.findIndex((a) => a.key === key);
    if (idx < 0) return false;
    this.alerts.splice(idx, 1);
    this.emit();
    return true;
  }

  /** Remove every alert that matches (e.g. a finished practice drill). */
  resolveWhere(pred: (a: RtsAlert) => boolean): number {
    const before = this.alerts.length;
    this.alerts = this.alerts.filter((a) => !pred(a));
    const removed = before - this.alerts.length;
    if (removed) this.emit();
    return removed;
  }

  all(): readonly RtsAlert[] {
    return this.alerts;
  }

  pending(): RtsAlert[] {
    return this.alerts.filter((a) => a.attendedAt === null);
  }

  /** The alert L would jump to: newest unattended one that has a place. */
  nextJumpTarget(): RtsAlert | null {
    return this.alerts.find((a) => a.attendedAt === null && a.coord !== null) ?? null;
  }

  /** Mark attended and record how long it waited. Returns the alert. */
  attend(id: number): RtsAlert | null {
    const alert = this.alerts.find((a) => a.id === id);
    if (!alert || alert.attendedAt !== null) return alert ?? null;
    alert.attendedAt = this.now();
    // Practice drills keep their own score; the real metric only counts real alerts.
    if (!alert.key.startsWith('practice:')) {
      this.latencies.push(alert.attendedAt - alert.at);
      if (this.latencies.length > this.latencyCap) this.latencies.shift();
    }
    this.emit();
    return alert;
  }

  /** Attend every pending alert for one agent (selecting it counts as looking). */
  attendUnit(unitId: string): number {
    let count = 0;
    for (const a of this.alerts) {
      if (a.unitId === unitId && a.attendedAt === null) {
        this.attend(a.id);
        count++;
      }
    }
    return count;
  }

  attentionStats(): AttentionStats {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    return { n: sorted.length, medianMs: percentile(sorted, 50), p90Ms: percentile(sorted, 90) };
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }
}
