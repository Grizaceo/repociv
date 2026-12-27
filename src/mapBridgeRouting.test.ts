import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridgeHeaders, bridgeUrl } from './bridgeEnv.ts';
import { fetchAllRootsRepos } from './map.ts';

afterEach(() => vi.unstubAllGlobals());

describe('map inventory transport', () => {
  it('uses the authenticated bridge route, not a nonexistent Vite API', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ repos: [] }) }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchAllRootsRepos()).toEqual([]);
    expect(fetch).toHaveBeenCalledWith(bridgeUrl('/api/repos/all-roots'), {
      headers: bridgeHeaders(),
    });
  });
});
