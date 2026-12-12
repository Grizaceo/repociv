import { describe, expect, it } from 'vitest';
import {
  AlertQueue,
  alertFromEvent,
  resolvedKeyFromEvent,
  type AlertDraft,
  type AlertResolver,
} from './alertQueue.ts';
import type { BridgeEvent } from '../types.ts';

const res: AlertResolver = {
  unitCoord: (id) => (id === 'MAIN' ? { q: 2, r: 3 } : null),
  cityCoord: (ref) => (ref === 'repociv' ? { q: 5, r: -1 } : null),
  autoApproveChat: false,
};

const draft = (key: string, over: Partial<AlertDraft> = {}): AlertDraft => ({
  key,
  severity: 'warn',
  eventType: 'building_failed',
  title: key,
  detail: '',
  coord: { q: 0, r: 1 },
  unitId: null,
  ...over,
});

describe('alertFromEvent', () => {
  it('turns an approval request into a critical alert at the agent', () => {
    const a = alertFromEvent(
      {
        type: 'waiting_approval',
        commandId: 'c1',
        commandType: 'git_commit',
        target: 'MAIN',
        risk: 'high',
      },
      res,
    );
    expect(a).toMatchObject({
      key: 'approval:c1',
      severity: 'critical',
      coord: { q: 2, r: 3 },
      unitId: 'MAIN',
    });
  });

  it('places an approval on a city when the target is a repo', () => {
    const a = alertFromEvent(
      {
        type: 'waiting_approval',
        commandId: 'c2',
        commandType: 'run_build',
        target: 'repociv',
        risk: 'low',
      },
      res,
    );
    expect(a?.coord).toEqual({ q: 5, r: -1 });
    expect(a?.unitId).toBeNull();
  });

  it('skips chat approvals the user auto-approves', () => {
    const evt: BridgeEvent = {
      type: 'waiting_approval',
      commandId: 'c3',
      commandType: 'execute_agent',
      target: 'MAIN',
      risk: 'low',
    };
    expect(alertFromEvent(evt, { ...res, autoApproveChat: true })).toBeNull();
    expect(alertFromEvent(evt, res)).not.toBeNull();
  });

  it('grades missions by outcome and ignores noisy events', () => {
    const ok = alertFromEvent(
      { type: 'mission_complete', missionId: 'm', unit: 'MAIN', success: true, duration: 3 },
      res,
    );
    const bad = alertFromEvent(
      { type: 'mission_complete', missionId: 'm', unit: 'MAIN', success: false, duration: 3 },
      res,
    );
    expect(ok?.severity).toBe('info');
    expect(bad?.severity).toBe('critical');
    expect(
      alertFromEvent({ type: 'unit_tool_call', unit: 'MAIN', toolName: 'Read' }, res),
    ).toBeNull();
    expect(alertFromEvent({ type: 'chat_chunk', unit: 'MAIN', text: 'hi' }, res)).toBeNull();
    expect(
      alertFromEvent(
        { type: 'subagent_complete', subagentId: 's', success: true, summary: '', duration: 1 },
        res,
      ),
    ).toBeNull();
  });

  it('only proposed subagents that need approval alert', () => {
    const base = {
      type: 'subagent_proposed' as const,
      subagentId: 's',
      parentMissionId: 'm',
      parentUnit: 'MAIN',
      kind: 'explore',
      label: 'scan',
      risk: 'medium',
      commandId: 'c9',
    };
    expect(alertFromEvent({ ...base, approvalRequired: false }, res)).toBeNull();
    expect(alertFromEvent({ ...base, approvalRequired: true }, res)?.key).toBe('approval:c9');
  });

  it('falls back to the event hex for context exhaustion, never to (0,0)', () => {
    expect(
      alertFromEvent({ type: 'context_exhausted', unit: 'X', hex: [4, 4] }, res)?.coord,
    ).toEqual({ q: 4, r: 4 });
    expect(
      alertFromEvent({ type: 'context_exhausted', unit: 'X', hex: [0, 0] }, res)?.coord,
    ).toBeNull();
  });

  it('an expired approval resolves its alert', () => {
    expect(resolvedKeyFromEvent({ type: 'approval_expired', commandId: 'c1', reason: 'ttl' })).toBe(
      'approval:c1',
    );
    expect(resolvedKeyFromEvent({ type: 'log', msg: 'x' })).toBeNull();
  });
});

describe('AlertQueue', () => {
  it('keeps newest first, replaces same key and caps the list', () => {
    let t = 0;
    const q = new AlertQueue(() => t++, 3);
    q.push(draft('a'));
    q.push(draft('b'));
    q.push(draft('a', { title: 'again' }));
    expect(q.all().map((a) => a.key)).toEqual(['a', 'b']);
    expect(q.all()[0]!.title).toBe('again');
    q.push(draft('c'));
    q.push(draft('d'));
    expect(q.all().map((a) => a.key)).toEqual(['d', 'c', 'a']);
  });

  it('jump target is the newest unattended alert with a place', () => {
    const q = new AlertQueue(() => 0);
    const first = q.push(draft('a'));
    q.push(draft('nowhere', { coord: null }));
    expect(q.nextJumpTarget()?.id).toBe(first.id);
    q.attend(first.id);
    expect(q.nextJumpTarget()).toBeNull();
    expect(q.pending().map((a) => a.key)).toEqual(['nowhere']);
  });

  it('records time-to-attend once per alert', () => {
    let t = 1000;
    const q = new AlertQueue(() => t);
    const a = q.push(draft('a'));
    const b = q.push(draft('b'));
    t = 3000;
    q.attend(a.id);
    q.attend(a.id);
    t = 11000;
    q.attend(b.id);
    expect(q.attentionStats()).toEqual({ n: 2, medianMs: 2000, p90Ms: 10000 });
  });

  it('attendUnit closes every pending alert of that agent', () => {
    const q = new AlertQueue(() => 0);
    q.push(draft('a', { unitId: 'MAIN' }));
    q.push(draft('b', { unitId: 'MAIN' }));
    q.push(draft('c', { unitId: 'OTHER' }));
    expect(q.attendUnit('MAIN')).toBe(2);
    expect(q.pending().map((a) => a.key)).toEqual(['c']);
  });

  it('resolve removes by key', () => {
    const q = new AlertQueue(() => 0);
    q.push(draft('approval:c1'));
    expect(q.resolve('approval:c1')).toBe(true);
    expect(q.resolve('approval:c1')).toBe(false);
    expect(q.attentionStats().medianMs).toBeNull();
  });
});
