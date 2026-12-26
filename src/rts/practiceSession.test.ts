import { describe, expect, it, vi } from 'vitest';
import { AlertQueue } from './alertQueue.ts';
import { PracticeSession } from './practiceSession.ts';

function harness(agentCount = 2) {
  let now = 0;
  let timer: (() => void) | null = null;
  const alerts = new AlertQueue(() => now);
  const onRaised = vi.fn();
  const log = vi.fn();
  const session = new PracticeSession(
    {
      alerts,
      agents: () =>
        Array.from({ length: agentCount }, (_, i) => ({ id: `u${i}`, coord: { q: i, r: 0 } })),
      now: () => now,
      every: (_ms, fn) => {
        timer = fn;
        return () => (timer = null);
      },
      onRaised,
      log,
    },
    { durationMs: 20_000, seed: 11 },
  );
  const advance = (ms: number) => {
    for (let t = 0; t < ms; t += 250) {
      now += 250;
      timer?.();
    }
  };
  return { session, alerts, onRaised, log, advance, hasTimer: () => timer !== null };
}

describe('practice session', () => {
  it('raises alerts on a timer, pings each one and ends by itself', () => {
    const h = harness();
    expect(h.session.start()).toBe(true);
    h.advance(10_000);
    expect(h.onRaised).toHaveBeenCalled();
    expect(h.alerts.all().length).toBeGreaterThan(0);
    h.advance(12_000);
    expect(h.session.running).toBe(false);
    expect(h.hasTimer()).toBe(false);
    expect(h.alerts.all()).toHaveLength(0); // practice alerts are cleaned up
    expect(h.session.lastResult()).toMatch(/^Práctica: Atendiste 0 de \d+/);
  });

  it('real alerts survive a drill', () => {
    const h = harness();
    h.alerts.push({
      key: 'approval:real-1',
      severity: 'critical',
      eventType: 'waiting_approval',
      title: 'Aprobación pendiente',
      detail: 'git_push',
      coord: null,
      unitId: null,
    });
    h.session.start();
    h.advance(5000);
    h.session.stop();
    expect(h.alerts.all().map((a) => a.key)).toEqual(['approval:real-1']);
  });

  it('refuses to start with no agents and says why', () => {
    const h = harness(0);
    expect(h.session.start()).toBe(false);
    expect(h.session.lastResult()).toMatch(/No hay agentes/);
    expect(h.hasTimer()).toBe(false);
  });

  it('stopping early scores what happened so far', () => {
    const h = harness();
    h.session.start();
    h.advance(8000);
    const pending = h.alerts.pending();
    for (const a of pending) h.alerts.attend(a.id);
    const text = h.session.stop();
    expect(text).toMatch(
      new RegExp(`Atendiste ${pending.filter((a) => a.severity !== 'info').length} de`),
    );
    expect(h.log).toHaveBeenLastCalledWith(expect.stringContaining('Práctica:'));
  });
});
