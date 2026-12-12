import { describe, expect, it } from 'vitest';
import { AlertQueue } from './alertQueue.ts';
import {
  PracticeDrill,
  formatPracticeResult,
  isPracticeAlert,
  mulberry32,
  practiceDraft,
} from './practice.ts';

const agents = [
  { id: 'a', coord: { q: 1, r: 2 } },
  { id: 'b', coord: { q: 4, r: 0 } },
  { id: 'c', coord: { q: -3, r: 5 } },
];

function run(drill: PracticeDrill, queue: AlertQueue, from: number, to: number, step = 250) {
  for (let t = from; t <= to; t += step) {
    for (const d of drill.tick(t)) queue.push(d);
    drill.observe(queue.all());
  }
}

describe('practice drafts', () => {
  it('look like real alerts, tagged as practice, placed on the agent', () => {
    const rand = mulberry32(1);
    const d = practiceDraft('approval', agents[0]!, 7, rand);
    expect(isPracticeAlert(d)).toBe(true);
    expect(d.title).toBe('Práctica · Aprobación pendiente');
    expect(d.severity).toBe('critical');
    expect(d.coord).toEqual({ q: 1, r: 2 });
    expect(d.unitId).toBe('a');
    const c = practiceDraft('context', agents[1]!, 8, rand);
    expect(c.title).toBe('Práctica · Contexto agotado');
    expect(c.coord).toEqual({ q: 4, r: 0 });
  });
});

describe('practice drill', () => {
  it('raises alerts over the drill, faster at the end, and stops on time', () => {
    let now: number;
    const drill = new PracticeDrill(() => agents, { durationMs: 60_000, seed: 42 });
    drill.start(0);
    const times: number[] = [];
    for (now = 0; now <= 70_000; now += 250) {
      if (drill.tick(now).length) times.push(now);
    }
    expect(times.length).toBeGreaterThan(10);
    expect(times.at(-1)!).toBeLessThan(60_000);
    const firstGap = times[1]! - times[0]!;
    const lastGap = times.at(-1)! - times.at(-2)!;
    expect(lastGap).toBeLessThan(firstGap);
  });

  it('never repeats the same agent twice in a row', () => {
    const drill = new PracticeDrill(() => agents, { seed: 3, startGapMs: 1, endGapMs: 1 });
    drill.start(0);
    const ids: string[] = [];
    for (let t = 1500; t < 3000; t += 10) for (const d of drill.tick(t)) ids.push(d.unitId!);
    expect(ids.length).toBeGreaterThan(5);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).not.toBe(ids[i - 1]);
  });

  it('scores attended alerts and keeps them out of the real metric', () => {
    let now = 0;
    const queue = new AlertQueue(() => now);
    const drill = new PracticeDrill(() => agents, { durationMs: 30_000, seed: 9 });
    drill.start(0);
    // Attend everything 2 s after it shows up.
    for (now = 0; now <= 32_000; now += 250) {
      for (const d of drill.tick(now)) queue.push(d);
      for (const a of queue.pending()) if (now - a.at >= 2000) queue.attend(a.id);
      drill.observe(queue.all());
    }
    const r = drill.stop();
    expect(r.raised).toBeGreaterThan(0);
    expect(r.attended).toBe(r.raised);
    expect(r.missed).toBe(0);
    expect(r.medianMs).toBe(2000);
    expect(queue.attentionStats().n).toBe(0);
    expect(drill.running).toBe(false);
    expect(queue.resolveWhere(isPracticeAlert)).toBeGreaterThan(0);
    expect(queue.all()).toHaveLength(0);
  });

  it('counts what was left unattended', () => {
    const queue = new AlertQueue(() => 0);
    const drill = new PracticeDrill(() => agents, { durationMs: 20_000, seed: 5 });
    drill.start(0);
    run(drill, queue, 0, 20_000);
    const r = drill.result();
    expect(r.attended).toBe(0);
    expect(r.missed).toBe(r.raised);
  });

  it('with no agents on the map it raises nothing', () => {
    const drill = new PracticeDrill(() => [], { seed: 1 });
    drill.start(0);
    expect(drill.tick(5000)).toEqual([]);
  });

  it('formats the result in Spanish', () => {
    expect(
      formatPracticeResult({
        raised: 10,
        attended: 8,
        missed: 2,
        critical: { raised: 6, attended: 5 },
        medianMs: 2400,
        p90Ms: 6100,
      }),
    ).toBe('Práctica: Atendiste 8 de 10 · críticas 5/6 · mediana 2,4 s · p90 6,1 s');
    expect(
      formatPracticeResult({
        raised: 0,
        attended: 0,
        missed: 0,
        critical: { raised: 0, attended: 0 },
        medianMs: null,
        p90Ms: null,
      }),
    ).toMatch(/ninguna alerta/);
  });
});
