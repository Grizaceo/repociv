// ─── Bridge dispatch: event taps ────────────────────────────────────────────
// The RTS alert queue reads the bus through a tap. A tap sees the event after
// its handler ran, can be removed, and a throwing tap never breaks dispatch.

import { describe, it, expect, vi } from 'vitest';
import {
  addBridgeEventTap,
  dispatchBridgeEvent,
  type MessageContext,
} from './bridgeMessageHandlers.ts';
import type { BridgeEvent } from './types.ts';

function stubContext(): MessageContext {
  return {
    state: { noteUnitActivity: vi.fn() } as unknown as MessageContext['state'],
    logEvent: vi.fn(),
    showNotification: vi.fn(),
    setOperationTicker: vi.fn(),
    appendChatChunk: vi.fn(),
    appendApprovalCard: vi.fn(),
    terminalPanel: {} as MessageContext['terminalPanel'],
    playSound: vi.fn(),
    approveCommand: vi.fn(),
    cfg: {} as MessageContext['cfg'],
  };
}

const evt = { type: 'unit_tool_call', unit: 'MAIN', toolName: 'read' } as BridgeEvent;

describe('bridge event taps', () => {
  it('runs after the handler and stops once removed', () => {
    const ctx = stubContext();
    const order: string[] = [];
    (ctx.state.noteUnitActivity as ReturnType<typeof vi.fn>).mockImplementation(() =>
      order.push('handler'),
    );
    const off = addBridgeEventTap((e, c) => {
      order.push(`tap:${e.type}`);
      expect(c).toBe(ctx);
    });
    dispatchBridgeEvent(ctx, evt);
    off();
    dispatchBridgeEvent(ctx, evt);
    expect(order).toEqual(['handler', 'tap:unit_tool_call', 'handler']);
  });

  it('a throwing tap does not stop the next one', () => {
    const ctx = stubContext();
    const second = vi.fn();
    const offA = addBridgeEventTap(() => {
      throw new Error('boom');
    });
    const offB = addBridgeEventTap(second);
    expect(() => dispatchBridgeEvent(ctx, evt)).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
    offA();
    offB();
  });
});
