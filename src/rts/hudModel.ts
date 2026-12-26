// ─── RepoCiv — RTS HUD view model ────────────────────────────────────────────
// Plain data for the alert list and the per-agent HUD. The DOM layer
// (ui/rtsHud.ts) only paints what these functions return, so the wording and
// ordering are tested here without a browser.

import type { Unit } from '../types.ts';
import type { AlertSeverity, AttentionStats, RtsAlert } from './alertQueue.ts';

export const STATE_LABEL: Record<Unit['state'], string> = {
  idle: 'En reposo',
  moving: 'En camino',
  working: 'Trabajando',
  building: 'Construyendo',
  sleeping: 'Durmiendo',
};

export const SEVERITY_COLOR: Record<AlertSeverity, string> = {
  critical: '#ff5a3c',
  warn: '#f0b040',
  info: '#5fd4ff',
};

const SEVERITY_RANK: Record<AlertSeverity, number> = { critical: 0, warn: 1, info: 2 };

export function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

export function formatAttention(stats: AttentionStats): string {
  if (stats.n === 0 || stats.medianMs === null) return 'Tiempo de atención: sin datos aún';
  const p90 = stats.p90Ms !== null ? ` · p90 ${seconds(stats.p90Ms)}` : '';
  return `Tiempo de atención: mediana ${seconds(stats.medianMs)}${p90} (n=${stats.n})`;
}

export interface AlertRow {
  id: number;
  severity: AlertSeverity;
  title: string;
  detail: string;
  age: string;
  attended: boolean;
  jumpable: boolean;
}

/** Pending alerts first (newest first), then a few attended ones, dimmed. */
export function alertRows(alerts: readonly RtsAlert[], now: number, limit = 6): AlertRow[] {
  const pending = alerts.filter((a) => a.attendedAt === null);
  const attended = alerts.filter((a) => a.attendedAt !== null);
  return [...pending, ...attended].slice(0, limit).map((a) => ({
    id: a.id,
    severity: a.severity,
    title: a.title,
    detail: a.detail,
    age: formatAge(now - a.at),
    attended: a.attendedAt !== null,
    jumpable: a.coord !== null,
  }));
}

export interface AgentCard {
  id: string;
  name: string;
  state: string;
  city: string;
  fatiguePct: number;
  groups: readonly number[];
  alert: AlertSeverity | null;
  primary: boolean;
  commandable: boolean;
}

export interface AgentCardDeps {
  cityName(unit: Unit): string;
  groupsOf(id: string): readonly number[];
  pendingAlertsFor(id: string): readonly RtsAlert[];
  commandable(unit: Unit): boolean;
  primaryId: string | null;
}

/** One card per selected agent; agents with pending alerts float to the front. */
export function agentCards(units: readonly Unit[], deps: AgentCardDeps): AgentCard[] {
  const cards = units.map((u) => {
    const alerts = deps.pendingAlertsFor(u.id);
    const worst = alerts.reduce<AlertSeverity | null>(
      (acc, a) =>
        acc === null || SEVERITY_RANK[a.severity] < SEVERITY_RANK[acc] ? a.severity : acc,
      null,
    );
    const max = u.maxFatigue > 0 ? u.maxFatigue : 100;
    return {
      id: u.id,
      name: u.name,
      state: STATE_LABEL[u.state] ?? u.state,
      city: deps.cityName(u),
      fatiguePct: Math.round(Math.max(0, Math.min(1, u.fatigue / max)) * 100),
      groups: deps.groupsOf(u.id),
      alert: worst,
      primary: u.id === deps.primaryId,
      commandable: deps.commandable(u),
    };
  });
  const rank = (c: AgentCard) => (c.alert === null ? 3 : SEVERITY_RANK[c.alert]);
  return cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c);
}
