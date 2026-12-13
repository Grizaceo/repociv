import { afterEach, describe, it, expect, vi } from 'vitest';

// The three atlas images used to load one after another; now they start
// together as soon as the manifest arrives, and boot can start them early.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function stubBrowser() {
  const started: string[] = [];
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(url: string) {
      started.push(url);
    }
  }
  vi.stubGlobal('Image', FakeImage);
  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      terrainAtlas: '/t.webp',
      hexTilesAtlas: '/h.png',
      hexTileRects: {},
      decorAtlas: '/d.png',
      cellSize: 64,
      terrainRects: {},
      decorRects: {},
    }),
  }));
  vi.stubGlobal('fetch', fetchMock);
  return { started, fetchMock };
}

describe('downloadAtlas', () => {
  it('starts every atlas image before any of them has loaded', async () => {
    const { started } = stubBrowser();
    const { downloadAtlas } = await import('./hexRenderer.ts');
    await downloadAtlas();
    expect(started.sort()).toEqual(['/d.png', '/h.png', '/t.webp']);
  });

  it('is shared: an early call and the renderer reuse one download', async () => {
    const { fetchMock, started } = stubBrowser();
    const { downloadAtlas } = await import('./hexRenderer.ts');
    const a = downloadAtlas();
    const b = downloadAtlas();
    expect(await a).toBe(await b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(started).toHaveLength(3);
  });

  it('lets a later call retry after the manifest failed', async () => {
    const { fetchMock } = stubBrowser();
    fetchMock.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    const { downloadAtlas } = await import('./hexRenderer.ts');
    await expect(downloadAtlas()).rejects.toThrow('offline');
    await Promise.resolve();
    await expect(downloadAtlas()).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
