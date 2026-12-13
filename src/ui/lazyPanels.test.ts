import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../boot/toast.ts', () => ({ showToast: (m: string) => toast.calls.push(m) }));

const log = vi.hoisted(() => ({ open: false, toggles: 0, refreshes: 0 }));
vi.mock('./logPanel.ts', () => ({
  toggleLogPanel: () => {
    log.toggles++;
    log.open = !log.open;
  },
  closeLogPanel: () => {
    log.open = false;
  },
  isLogPanelOpen: () => log.open,
  openLogPanel: () => {
    log.open = true;
  },
  refreshActivityHistory: async () => {
    log.refreshes++;
  },
}));

const classes = new Set<string>();
(globalThis as Record<string, unknown>).document = {
  body: {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
    },
  },
};

const {
  lazyModule,
  PANEL_LOADING_CLASS,
  PANEL_LOADING_HINT_MS,
  toggleLogPanel,
  isLogPanelOpen,
  closeLogPanel,
} = await import('./lazyPanels.ts');
const { activityPanels } = await import('./activityCorrelation.ts');

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('lazyModule', () => {
  beforeEach(() => {
    classes.clear();
    toast.calls.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('loads once, and runs queued calls in order after it arrives', async () => {
    const d = deferred<{ n: number }>();
    const load = vi.fn(() => d.promise);
    const mod = lazyModule(load, 'x');
    const seen: string[] = [];
    mod.use(() => seen.push('a'));
    mod.use(() => seen.push('b'));
    expect(mod.loaded).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    d.resolve({ n: 1 });
    await flush();
    expect(seen).toEqual(['a', 'b']);
    expect(mod.loaded).toEqual({ n: 1 });
    mod.use(() => seen.push('c'));
    expect(seen).toEqual(['a', 'b', 'c']); // synchronous once loaded
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows the progress cursor only when loading is slow', async () => {
    vi.useFakeTimers();
    const fast = deferred<object>();
    lazyModule(() => fast.promise, 'fast').use(() => undefined);
    fast.resolve({});
    await vi.advanceTimersByTimeAsync(PANEL_LOADING_HINT_MS + 10);
    expect(classes.has(PANEL_LOADING_CLASS)).toBe(false);

    const slow = deferred<object>();
    lazyModule(() => slow.promise, 'slow').use(() => undefined);
    await vi.advanceTimersByTimeAsync(PANEL_LOADING_HINT_MS);
    expect(classes.has(PANEL_LOADING_CLASS)).toBe(true);
    slow.resolve({});
    await vi.advanceTimersByTimeAsync(0);
    expect(classes.has(PANEL_LOADING_CLASS)).toBe(false);
  });

  it('keeps the cursor while any of two slow loads is pending', async () => {
    vi.useFakeTimers();
    const a = deferred<object>();
    const b = deferred<object>();
    lazyModule(() => a.promise, 'a').use(() => undefined);
    lazyModule(() => b.promise, 'b').use(() => undefined);
    await vi.advanceTimersByTimeAsync(PANEL_LOADING_HINT_MS);
    a.resolve({});
    await vi.advanceTimersByTimeAsync(0);
    expect(classes.has(PANEL_LOADING_CLASS)).toBe(true);
    b.resolve({});
    await vi.advanceTimersByTimeAsync(0);
    expect(classes.has(PANEL_LOADING_CLASS)).toBe(false);
  });

  it('says so when loading fails, and tries again on the next use', async () => {
    let fail = true;
    const load = vi.fn(() =>
      fail ? Promise.reject(new Error('net')) : Promise.resolve({ ok: 1 }),
    );
    const mod = lazyModule(load, 'x');
    const seen: unknown[] = [];
    mod.use((m) => seen.push(m));
    await flush();
    expect(toast.calls).toEqual(['No se pudo abrir el panel. Inténtalo de nuevo.']);
    expect(seen).toEqual([]);
    fail = false;
    mod.use((m) => seen.push(m));
    await flush();
    expect(seen).toEqual([{ ok: 1 }]);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('lazy log panel', () => {
  it('is closed and ignores close before its code loads', () => {
    expect(isLogPanelOpen()).toBe(false);
    closeLogPanel();
    expect(log.toggles).toBe(0);
  });

  it('two quick toggles before load open and close it, like the panel itself', async () => {
    toggleLogPanel();
    toggleLogPanel();
    await flush();
    expect(log.toggles).toBe(2);
    expect(isLogPanelOpen()).toBe(false);
    toggleLogPanel(); // loaded: straight through, synchronously
    expect(isLogPanelOpen()).toBe(true);
  });

  it('stands in the activity registry and refreshes the log for the task panel', async () => {
    const before = log.refreshes;
    await activityPanels.log!.refresh();
    expect(log.refreshes).toBe(before + 1);
  });
});
