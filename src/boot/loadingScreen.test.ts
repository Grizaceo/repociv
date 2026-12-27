import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishLoadingScreen, LOADING_FADE_MS } from './loadingScreen.ts';

type FakeEl = { textContent: string; style: Record<string, string> };
const el = (): FakeEl => ({ textContent: '', style: {} });

function fakeDoc(ids: string[]) {
  const els = new Map(ids.map((id) => [id, el()]));
  return {
    els,
    doc: { getElementById: (id: string) => (els.get(id) ?? null) as unknown as HTMLElement },
  };
}

describe('finishLoadingScreen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts the fade at once, with no fixed wait before it', () => {
    const { els, doc } = fakeDoc(['loading-screen', 'loading-text', 'loading-fill']);
    finishLoadingScreen(doc);
    const screen = els.get('loading-screen')!;
    expect(screen.style.opacity).toBe('0');
    expect(screen.style.pointerEvents).toBe('none');
    expect(els.get('loading-fill')!.style.width).toBe('100%');
    expect(els.get('loading-text')!.textContent).toBe('Imperio listo.');
    // Still in layout while it fades, so the map does not flash in.
    expect(screen.style.display).toBeUndefined();
  });

  it('takes the screen out of layout once the fade is over', () => {
    const { els, doc } = fakeDoc(['loading-screen']);
    finishLoadingScreen(doc);
    vi.advanceTimersByTime(LOADING_FADE_MS - 1);
    expect(els.get('loading-screen')!.style.display).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(els.get('loading-screen')!.style.display).toBe('none');
  });

  it('does nothing when the page has no loading screen', () => {
    const { doc } = fakeDoc([]);
    expect(() => finishLoadingScreen(doc)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });
});
