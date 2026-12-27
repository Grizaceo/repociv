import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatHistory, chatBuffers, workingUnits } from './state.ts';
import { hydrateOwnChat } from './ownHistory.ts';
import { bridgeHeaders, bridgeUrl } from '../../bridgeEnv.ts';

beforeEach(() => {
  chatHistory.clear();
  chatBuffers.clear();
  workingUnits.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('own transcript recovery', () => {
  it('reads actual saved messages from the authenticated bridge', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        unit: 'TEST',
        messages: [
          { role: 'user', content: 'hello', ts: 'then' },
          { role: 'assistant', content: 'saved response', ts: 'now' },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetch);
    await hydrateOwnChat('TEST');
    expect(fetch).toHaveBeenCalledWith(bridgeUrl('/api/own-sessions/chat?unit=TEST'), {
      headers: bridgeHeaders(),
    });
    expect(chatHistory.get('TEST')?.map((m) => m.text)).toEqual(['hello', 'saved response']);
    expect(chatHistory.get('TEST')?.[1]?.role).toBe('agent');
  });
  it('never overwrites messages that arrived during the GET', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        chatHistory.set('TEST', [{ role: 'agent', text: 'live', timestamp: 'now' }]);
        return {
          ok: true,
          json: async () => ({ unit: 'TEST', messages: [{ role: 'assistant', content: 'old' }] }),
        };
      }),
    );
    await hydrateOwnChat('TEST');
    expect(chatHistory.get('TEST')?.[0]?.text).toBe('live');
  });
  it('does not fetch if a live turn, buffer or cached chat exists', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    workingUnits.add('TEST');
    await hydrateOwnChat('TEST');
    workingUnits.clear();
    chatBuffers.set('TEST', 'live');
    await hydrateOwnChat('TEST');
    chatBuffers.clear();
    chatHistory.set('TEST', [{ role: 'user', text: 'hi', timestamp: '' }]);
    await hydrateOwnChat('TEST');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('fails open without fabricating content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Error('offline');
      }),
    );
    await hydrateOwnChat('TEST');
    expect(chatHistory.has('TEST')).toBe(false);
  });
});
